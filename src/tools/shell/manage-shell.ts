import { taskManager } from './ShellTaskManager.js';
import { defineTool } from "../define.js";
import { manageShellSafetyGuard } from "../guards/shell-classifier.js";
import type { ToolSpec, ToolResult } from "../types.js";

export const manageShellTool: ToolSpec = defineTool({
    name: 'manage_shell',
    description: 'Manages a background shell task. Supports actions: "status" (check status and output), "kill" (terminate running task), and "send_input" (send text input to running task\'s stdin).',
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: ['status', 'kill', 'send_input'],
                description: "The action to perform: 'status' (check status/output), 'kill' (terminate execution), or 'send_input' (send input to stdin)"
            },
            task_id: {
                type: 'string',
                description: 'The ID of the shell task to manage'
            },
            input: {
                type: 'string',
                description: "The text input to send to the task's standard input. Required when action is 'send_input'."
            }
        },
        required: ['action', 'task_id']
    },
    guard: manageShellSafetyGuard,
    tags: ["shell"],
    handler: async (args, ctx): Promise<ToolResult> => {
        const { action, task_id, input } = args;
        if (!task_id) {
            return {
                content: "Task ID is required to manage a shell task.",
                status: "error",
            };
        }

        if (!action) {
            return {
                content: "Action is required to manage a shell task. Supported actions: 'status', 'kill', 'send_input'.",
                status: "error",
            };
        }

        const callerOwner = ctx?.agentId;

        let res: string;
        switch (action) {
            case 'status':
            case 'check':
                res = taskManager.checkTask(task_id, callerOwner);
                break;
            case 'kill':
                res = taskManager.killTask(task_id, callerOwner);
                break;
            case 'send_input':
            case 'sendinput':
                if (typeof input !== 'string') {
                    return {
                        content: "Input string is required when action is 'send_input'.",
                        status: "error",
                    };
                }
                res = taskManager.sendInput(task_id, input, callerOwner);
                break;
            default:
                return {
                    content: `Invalid action '${action}'. Supported actions: 'status', 'kill', 'send_input'.`,
                    status: "error",
                };
        }

        const isError = res.startsWith("Error:") || res.startsWith("Task not found");
        return {
            content: res,
            status: isError ? "error" : "success",
        };
    }
});
