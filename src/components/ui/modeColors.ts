import { DEFAULT_AGENT_MODE, type AgentMode } from "../../core/modes.js";
import { BRAND } from "../../constants/theme.js";

export function getModeColor(mode: AgentMode | undefined): string {
    const resolved: AgentMode = mode ?? DEFAULT_AGENT_MODE;
    return resolved === "plan" ? BRAND.butter : BRAND.buildAmber;
}
