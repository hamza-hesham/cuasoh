import { defineTool, alwaysConfirm } from "./define.js";
import type { ToolSpec, ToolResult } from "./types.js";
import { getPlanAgentPrompt } from "./agents/plan-agent.js";
import { getBuildAgentPrompt } from "./agents/build-agent.js";
import { sessionStore } from "../state/SessionProvider.js";

export function switchAgentMode(mode: "plan" | "build") {
    switch (mode) {
        case "plan":
            const PLAN_AGENT_PROMPT = getPlanAgentPrompt();
            sessionStore.updateSession(prev => ({ ...prev!, agentMode: "plan" }))
            return PLAN_AGENT_PROMPT;
        case "build":
            const BUILD_AGENT_PROMPT = getBuildAgentPrompt();
            sessionStore.updateSession(prev => ({ ...prev!, agentMode: "build" }))
            return BUILD_AGENT_PROMPT;
        default:
            return `Error: There's no Agent with that name ${mode}`;
    }
}

export const switchAgentModeTool: ToolSpec = defineTool({
    name: "switch_agent_mode",
    description: "Switches the agent mode between plan and build mode.",
    parameters: {
        type: "object",
        properties: {
            mode: { type: "string", description: 'The mode to switch to. Can be "plan" or "build".' },
        },
        required: ["mode"],
    },
    tags: ["agent-management"],
    guard: alwaysConfirm("Switching agent mode"),
    handler: async ({ mode }): Promise<ToolResult> => {
        const res = switchAgentMode(mode as "plan" | "build");
        const isError = res.startsWith("Error:");
        return {
            content: res,
            status: isError ? "error" : "success",
        };
    },
});

export const allAgentTools: ToolSpec[] = [switchAgentModeTool];