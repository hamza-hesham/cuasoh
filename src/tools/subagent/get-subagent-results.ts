import { defineTool } from "../define.js";
import type { ToolSpec, ToolResult } from "../types.js";
import { subAgentManager } from "./manager.js";

export async function getSubagentResults(ids: string[]): Promise<string> {
    const results = await Promise.all(ids.map(id => subAgentManager.waitFor(id)));
    return JSON.stringify(results.map(r => ({
        id: r.id, role: r.role, status: r.status,
        result: r.result, error: r.error,
    })), null, 2);
}

export const getSubagentResultsTool: ToolSpec = defineTool({
    name: "get_subagent_results",
    description: "Waits for the specified subagents to complete and returns their results. Blocks until all listed subagents reach a terminal state (done, error, or aborted).",
    parameters: {
        type: "object",
        properties: {
            ids: {
                type: "array",
                items: { type: "string" },
                description: "Array of subagent IDs to wait for",
            },
        },
        required: ["ids"],
    },
    tags: ["subagent"],
    handler: async ({ ids }): Promise<ToolResult> => {
        try {
            const idList = (typeof ids === "string" ? JSON.parse(ids) : ids) as string[];
            const json = await getSubagentResults(idList);
            return {
                content: json,
                status: "success",
            };
        } catch (error: any) {
            return {
                content: `Error getting subagent results: ${error?.message || error}`,
                status: "error",
            };
        }
    },
});
