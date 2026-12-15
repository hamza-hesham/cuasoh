import { DEFAULT_AGENT_MODE, type AgentMode } from "../../core/modes.js";

const MODE_COLORS: Record<AgentMode, string> = {
    plan: "yellow",
    build: "cyan",
};

export function getModeColor(mode: AgentMode | undefined): string {
    return MODE_COLORS[mode ?? DEFAULT_AGENT_MODE];
}
