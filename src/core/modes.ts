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
Plan mode: read-only inside the project root (only <session_data> is writable; no project edits, mutating shell commands, or pasting implementation code in chat as a substitute for building it).
- Questions, reviews, and analysis: inspect only the directly relevant files, answer directly, and stay in Plan.
- Small or localized changes (1–3 files, clear fix or tweak): inspect only the target file(s) and relevant conventions, then immediately switch to Build with switch_agent_mode (mode: "build") — do not audit unrelated files, write a plan file, or create tasks.
- Brief or ambiguous requests: once you locate the target, do not spend turns debating minor edge cases — pick the simplest option matching codebase conventions and switch to Build, or ask one concise clarifying question and end your turn.
- Complex or multi-component work: trace only the core code paths needed to choose an approach, write a concise plan to <session_data>/plans/<descriptive-name>.md (goal, approach, files, steps, verification), create tasks if multi-step tracking helps, then switch to Build with switch_agent_mode (mode: "build").
`.trim();

const BUILD_INSTRUCTIONS = `
Build mode: full write and execute access inside the project root.
- Questions, reviews, and opinions: inspect only the directly relevant files and answer directly — do not edit files or run test/build suites unless asked.
- Implementation: if a plan exists in <session_data>/plans/, follow it without redoing exploration; otherwise inspect only the files needed and start implementing promptly.
- Implement end to end (call sites, types, tests), verify with focused checks then the broader suite/typecheck, and close concisely.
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
    if (mode === "build") {
        return `Switched to build mode. Proceed directly to applying edits to the files already inspected — do not re-read unchanged files or redo exploration.\n\n${MODES[mode].instructions}`;
    }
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
