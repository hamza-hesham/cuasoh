import { defineTool, alwaysConfirm } from "./define.js";
import type { ToolSpec, ToolResult } from "./types.js";
import { isAgentMode, getModeSwitchResult, AGENT_MODES, type AgentMode } from "../agents/modes.js";
import { sessionStore } from "../state/SessionProvider.js";

export function switchAgentMode(mode: string): string {
    if (!isAgentMode(mode)) {
        return `Error: There's no agent mode named ${mode}. Valid modes: ${AGENT_MODES.join(", ")}`;
    }
    sessionStore.updateSession(prev => (prev ? { ...prev, agentMode: mode as AgentMode } : prev!));
    return getModeSwitchResult(mode);
}

export const switchAgentModeTool: ToolSpec = defineTool({
    name: "switch_agent_mode",
    description: "Switches the agent mode between plan and build. Use plan to investigate and write a plan before changing anything; use build to implement it. You may switch whenever it helps organize the work. Returns the new mode's instructions.",
    parameters: {
        type: "object",
        properties: {
            mode: { type: "string", enum: [...AGENT_MODES], description: 'The mode to switch to. Can be "plan" or "build".' },
        },
        required: ["mode"],
    },
    tags: ["agent-management"],
    guard: alwaysConfirm("Switching agent mode"),
    handler: async ({ mode }): Promise<ToolResult> => {
        const res = switchAgentMode(mode);
        const isError = res.startsWith("Error:");
        return {
            content: res,
            status: isError ? "error" : "success",
        };
    },
});

export const allAgentTools: ToolSpec[] = [switchAgentModeTool];