import type { ToolDefinition } from "../registry.js";
import { subAgentManager } from "./manager.js";

export async function getSubagentResults(ids: string[]): Promise<string> {
    const results = await Promise.all(ids.map(id => subAgentManager.waitFor(id)));
    return JSON.stringify(results.map(r => ({
        id: r.id, role: r.role, status: r.status,
        result: r.result, error: r.error,
    })), null, 2);
}

export async function getGetSubagentResultsToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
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
        },
    };
}
