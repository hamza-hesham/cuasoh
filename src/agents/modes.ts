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
Plan mode: think, investigate, and organize before acting. Do not change the project.

Allowed:
- Read, search, and list files; read-only shell commands (e.g. git status/log/diff, ls, cat).
- Write plans and notes under <session_data> (plans/, intermediate_results/, search_results/).
- Create and update tasks.
- Ask the developer a focused question when the answer changes the plan.

Not allowed:
- Creating, editing, or deleting anything in project_root_path.
- Shell commands that modify files, install dependencies, or write to git or the network.
- Writing implementation code into the conversation as a substitute for editing files.

Workflow:
1. Explore only what the task needs. Note the exact files, functions, and patterns involved.
2. Resolve unknowns by reading the code first; ask only what the code cannot answer.
3. Write the plan to <session_data>/plans/<descriptive-name>.md: goal, files to change, ordered steps, how each step is verified, and risks or open questions.
4. Create tasks that mirror the plan's steps.
5. Switch to Build with switch_agent_mode once the plan is written and the work needs changes.

Stay in Plan mode when the request is a question, review, or analysis. Answer it directly and don't switch.
A single obviously safe, single-file change doesn't need a written plan; switch to Build right away.
`.trim();

const BUILD_INSTRUCTIONS = `
Build mode: implement the plan with the smallest durable change, and verify it.

Allowed:
- Create, edit, and delete files inside project_root_path.
- Run shell commands, tests, builds, and linters.
- Update tasks as work progresses.

Workflow:
1. Follow the written plan (<session_data>/plans/). If it exists, don't redo the exploration.
2. Mark a task in-progress, read each file before editing it, and make a focused patch.
3. Verify after each logical change with the narrowest relevant check first (a focused test, then type-check/lint, then a broader build). Fix failures before moving on.
4. Mark a task completed only after its verification has passed.
5. If the evidence contradicts the plan, or a fix fails twice, stop and switch back to Plan with switch_agent_mode to revise it, or report the blocker to the developer.

Switch back to Plan when the next piece of work is multi-file or unclear and has no written plan yet.
Don't pursue work outside the request, and don't touch unrelated code.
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

/**
 * Builds the mode context for a message about to be sent.
 * The full instructions are included for the first message and whenever the mode
 * differs from the one the previous user message carried.
 */
export function buildModeContext(mode: AgentMode, history: ChatMessage[]): ModeContext {
    let previous: AgentMode | undefined;
    for (let i = history.length - 1; i >= 0; i--) {
        const m = history[i]!;
        if (m.role === "user" && m.metadata?.modeContext) {
            previous = m.metadata.modeContext.mode;
            break;
        }
    }
    return { mode, full: previous !== mode };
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
