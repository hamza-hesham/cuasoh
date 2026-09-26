import { taskManager } from './ShellTaskManager.js';
import type { ToolDefinition, ToolContext } from '../registry.js';

export const manageShellHandler = async (
    { action, task_id, input }: Record<string, any>,
    ctx?: ToolContext
) => {
    if (!task_id) {
        return "Task ID is required to manage a shell task.";
    }

    if (!action) {
        return "Action is required to manage a shell task. Supported actions: 'status', 'kill', 'send_input'.";
    }

    const callerOwner = ctx?.agentId;

    switch (action) {
        case 'status':
        case 'check':
            return taskManager.checkTask(task_id, callerOwner);
        case 'kill':
            return taskManager.killTask(task_id, callerOwner);
        case 'send_input':
        case 'sendinput':
            if (typeof input !== 'string') {
                return "Input string is required when action is 'send_input'.";
            }
            return taskManager.sendInput(task_id, input, callerOwner);
        default:
            return `Invalid action '${action}'. Supported actions: 'status', 'kill', 'send_input'.`;
    }
};

export function getManageShellDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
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
            }
        }
    };
}
