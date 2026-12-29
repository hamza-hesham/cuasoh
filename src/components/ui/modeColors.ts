import { DEFAULT_AGENT_MODE, type AgentMode } from "../../core/modes.js";
import { COLORS } from "../../constants/theme.js";

export function getModeColor(mode: AgentMode | undefined): string {
    const resolved: AgentMode = mode ?? DEFAULT_AGENT_MODE;
    return resolved === "plan" ? COLORS.plan : COLORS.build;
}
