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