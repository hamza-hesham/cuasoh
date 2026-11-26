import { defineTool, alwaysConfirm } from "../define.js";
import type { ToolSpec, ToolDefinition, ToolResult, ToolRuntimeOverrides } from "../types.js";
import type { SubAgentPermissions } from "./types.js";
import { subAgentManager } from "./manager.js";
import { executeSubAgent } from "./runner.js";

export async function dispatchSubagent(
    role: string,
    prompt: string,
    permissions: SubAgentPermissions,
    allTools: ToolDefinition[],
    runtimeOverrides?: ToolRuntimeOverrides
): Promise<string> {
    const id = subAgentManager.generateId();
    subAgentManager.register({
        id, role, prompt, permissions,
        status: 'running', startTime: Date.now(),
    });
    executeSubAgent(id, role, prompt, permissions, allTools, runtimeOverrides).catch(err => {
        subAgentManager.update(id, { status: 'error', error: err.message, endTime: Date.now() });
    });
    return `Subagent dispatched with ID: ${id}. Use get_subagent_results to retrieve results when done.`;
}

export function createDispatchSubagentTool(
    getTools: () => Promise<ToolDefinition[]>
): ToolSpec {
    return defineTool({
        name: "dispatch_subagent",
        description: `Dispatches a subagent to work on a task in the background. Returns immediately with a subagent ID. Multiple subagents can run in parallel. Use get_subagent_results to retrieve results when done.

The "role" is a free-form description of what the subagent should focus on (e.g., "codebase researcher", "test writer", "bug investigator").
Permissions control tool access: "read_only" gives grep/read/list only, "full" gives all tools except subagent spawning.`,
        parameters: {
            type: "object",
            properties: {
                role: {
                    type: "string",
                    description: 'A brief description of the subagent role (e.g., "codebase researcher", "test writer")',
                },
                prompt: {
                    type: "string",
                    description: "The task description for the subagent",
                },
                permissions: {
                    type: "string",
                    enum: ["read_only", "full"],
                    description: "Tool access level. Defaults to read_only.",
                },
            },
            required: ["role", "prompt"],
        },
        tags: ["subagent", "agent-management"],
        guard: alwaysConfirm("Dispatching subagent"),
        handler: async ({ role, prompt, permissions }, ctx): Promise<ToolResult> => {
            const allTools = await getTools();
            const perm = (permissions ?? "read_only") as SubAgentPermissions;
            const res = await dispatchSubagent(role!, prompt!, perm, allTools, ctx?.runtimeOverrides);
            return {
                content: res,
                status: "success",
            };
        },
    });
}
