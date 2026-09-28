import { createDispatchSubagentTool } from "./dispatch-subagent.js";
import { getSubagentResultsTool } from "./get-subagent-results.js";
import { abortSubagentTool } from "./abort-subagent.js";
import type { ToolSpec, ToolDefinition } from "../types.js";

export { subAgentManager } from "./manager.js";
export { executeSubAgent } from "./runner.js";

export function getAllSubagentTools(
    getTools: () => Promise<ToolDefinition[]>
): ToolSpec[] {
    return [
        createDispatchSubagentTool(getTools),
        getSubagentResultsTool,
        abortSubagentTool,
    ];
}
