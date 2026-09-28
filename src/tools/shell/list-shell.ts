import { taskManager } from './ShellTaskManager.js';
import { defineTool } from "../define.js";
import type { ToolSpec, ToolResult } from "../types.js";

export const listShellTool: ToolSpec = defineTool({
    name: 'list_shell',
    description: 'Lists all background shell tasks and their current status.',
    parameters: {
        type: 'object',
        properties: {},
        required: []
    },
    tags: ["shell", "read"],
    handler: async (args, ctx): Promise<ToolResult> => {
        const callerOwner = ctx?.agentId;
        const ownerFilter = callerOwner && callerOwner !== 'main' ? callerOwner : undefined;
        return {
            content: taskManager.listTasks(ownerFilter),
            status: "success",
        };
    }
});
