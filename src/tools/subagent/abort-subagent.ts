import { defineTool } from "../define.js";
import type { ToolSpec, ToolResult } from "../types.js";
import { subAgentManager } from "./manager.js";

export async function abortSubagent(id: string): Promise<string> {
    return subAgentManager.abort(id)
        ? `Subagent ${id} aborted.`
        : `Subagent ${id} not found or already finished.`;
}

export const abortSubagentTool: ToolSpec = defineTool({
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
    tags: ["subagent", "agent-management"],
    handler: async ({ id }): Promise<ToolResult> => {
        const msg = await abortSubagent(id as string);
        const isError = msg.includes("not found");
        return {
            content: msg,
            status: isError ? "error" : "success",
        };
    },
});
