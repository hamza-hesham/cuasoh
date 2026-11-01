import type { ChatMessage } from "../providers/types.js";

export type AgentMode = "plan" | "build";

export const AGENT_MODES: readonly AgentMode[] = ["plan", "build"];

export const DEFAULT_AGENT_MODE: AgentMode = "plan";

export function isAgentMode(value: unknown): value is AgentMode {
    return value === "plan" || value === "build";
}

export function otherMode(mode: AgentMode): AgentMode {
    return mode === "plan" ? "build" : "plan";
}

export interface ModeDefinition {
    id: AgentMode;
    label: string;
    /** Ink color used by the footer and input border. */
    color: string;
    /** Full instructions, sent when the mode is first established or changes. */
    instructions: string;
}

const PLAN_INSTRUCTIONS = `
Plan mode: investigate and design. The project is read-only.

Allowed:
- Read, search, and list anything; read-only shell commands (git status/log/diff, ls, listing tests, etc.).
- Dispatch read_only subagents to investigate several areas in parallel.
- Write plans and notes under <session_data> (plans/, intermediate_results/, search_results/).
- Create and update tasks.

Not allowed:
- Creating, editing, or deleting anything in the project root.
- Shell commands that modify files, install dependencies, or write to git or the network.
- Pasting implementation code into the conversation as a substitute for building it.

Workflow:
1. Investigate until you are confident in the approach: trace the code paths involved, find existing patterns to reuse, and identify every file that must change (including tests, types, config, and docs).
2. Resolve unknowns from the code first; ask the developer only what the code cannot answer.
3. For complex work, write the plan to <session_data>/plans/<descriptive-name>.md: goal, chosen approach (and alternatives rejected), files to change, ordered steps, how each step is verified, and risks.
4. Create tasks that mirror the plan's steps.
5. Switch to Build with switch_agent_mode and carry it out.

Questions, reviews, and analysis: answer directly and stay in Plan.
Quick changes: switch to Build right away — no plan file needed.
`.trim();

const BUILD_INSTRUCTIONS = `
Build mode: implement the task end to end and verify it.

Allowed:
- Create, edit, and delete files inside the project root.
- Run shell commands, tests, builds, linters, and dev servers.
- Dispatch subagents (read_only or full) for independent pieces of work.
- Update tasks as work progresses.

Workflow:
1. If a plan exists in <session_data>/plans/, follow it without redoing the exploration; otherwise investigate what you need first.
2. For each step: mark its task in-progress, read before editing, and implement it completely (call sites, types, tests, docs).
3. Verify after each logical change, narrowest check first; fix failures before moving on. Run the broader build/test suite before finishing.
4. Mark each task completed once its verification passes.
5. When evidence contradicts the plan, update the plan file and adapt. Switch back to Plan only if you need substantial new investigation first; follow <verification> for repeated failures and escalation.

Finish with the response format from the system prompt.
`.trim();

export const MODES: Record<AgentMode, ModeDefinition> = {
    plan: { id: "plan", label: "plan", color: "yellow", instructions: PLAN_INSTRUCTIONS },
    build: { id: "build", label: "build", color: "cyan", instructions: BUILD_INSTRUCTIONS },
};

export function getModeColor(mode: AgentMode | undefined): string {
    return MODES[mode ?? DEFAULT_AGENT_MODE].color;
}

/** The text returned to the model as the result of a `switch_agent_mode` call. */
export function getModeSwitchResult(mode: AgentMode): string {
    return `Switched to ${mode} mode.\n\n${MODES[mode].instructions}`;
}

/** Stored on a user message at send time. Never changes afterwards, which keeps the prompt cache stable. */
export interface ModeContext {
    mode: AgentMode;
    /** When true the full instructions are included, otherwise only the one-line tag. */
    full: boolean;
}

/** Returns the mode a successful `switch_agent_mode` tool message switched to, if any. */
function modeFromSwitchResult(m: ChatMessage): AgentMode | undefined {
    if (m.role !== "tool" || m.metadata?.tool?.name !== "switch_agent_mode") return undefined;
    if (m.metadata.tool.status !== "success") return undefined;
    const match = /^Switched to (\w+) mode\./.exec(m.content);
    return match && isAgentMode(match[1]) ? match[1] : undefined;
}

/**
 * Builds the mode context for a message about to be sent.
 *
 * `history` must be the messages the model will actually see (i.e. after compaction
 * has been applied), not the raw stored history. The full instructions are included
 * unless the visible history already delivers them for the current mode with no mode
 * change since — either via a user message that carried them, or via a successful
 * `switch_agent_mode` result (which returns the instructions itself).
 */
export function buildModeContext(mode: AgentMode, history: ChatMessage[]): ModeContext {
    for (let i = history.length - 1; i >= 0; i--) {
        const m = history[i]!;

        const switched = modeFromSwitchResult(m);
        if (switched) return { mode, full: switched !== mode };

        const ctx = m.role === "user" ? m.metadata?.modeContext : undefined;
        if (ctx) {
            if (ctx.mode !== mode) return { mode, full: true };
            if (ctx.full) return { mode, full: false };
            // Same mode, tag only: keep looking for where the instructions were delivered.
        }
    }
    // Never delivered, or compacted away.
    return { mode, full: true };
}

export function renderModeBlock(ctx: ModeContext): string {
    const tag = `<agent_mode>${ctx.mode}</agent_mode>`;
    if (!ctx.full) return tag;
    return `${tag}\n<mode_instructions>\n${MODES[ctx.mode].instructions}\n</mode_instructions>`;
}

/** Pre-refactor sessions stored Tab switches as fake tool messages. */
export function isLegacyModeNotice(m: ChatMessage): boolean {
    return m.role === "tool"
        && !m.tool_call_id
        && !m.metadata?.tool
        && m.content.startsWith("Agent mode changed to");
}

/**
 * Returns the messages as they should be sent to the provider: the mode block is
 * appended to the end of each user message that carries a `modeContext`, and legacy
 * mode-change notices are dropped. Pure; the stored messages are never mutated.
 */
export function applyModeContext(messages: ChatMessage[]): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const m of messages) {
        if (isLegacyModeNotice(m)) continue;
        const ctx = m.metadata?.modeContext;
        if (m.role === "user" && ctx) {
            out.push({ ...m, content: `${m.content}\n\n${renderModeBlock(ctx)}` });
        } else {
            out.push(m);
        }
    }
    return out;
}
