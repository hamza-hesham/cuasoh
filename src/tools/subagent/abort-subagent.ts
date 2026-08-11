import type { ToolDefinition } from "../registry.js";
import { subAgentManager } from "./manager.js";

export async function abortSubagent(id: string): Promise<string> {
    return subAgentManager.abort(id)
        ? `Subagent ${id} aborted.`
        : `Subagent ${id} not found or already finished.`;
}

export async function getAbortSubagentToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
            name: "abort_subagent",
            description: "Aborts a running subagent by ID.",
            parameters: {
                type: "object",
                properties: {
                    id: {
                        type: "string",
                        description: "The ID of the subagent to abort",
                    },
                },
                required: ["id"],
            },
        },
    };
}
