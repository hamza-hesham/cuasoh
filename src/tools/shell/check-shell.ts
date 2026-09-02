import { taskManager } from './ShellTaskManager.js';
import type { ToolDefinition } from '../registry.js';

export const checkShellHandler = async ({ task_id }: Record<string, any>) => {
    if (!task_id) {
        return "Task ID is required to check a shell task.";
    }

    return taskManager.checkTask(task_id);
};

export function getCheckShellDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: 'check_shell',
            description: 'Checks the status and output of a running or completed shell command.',
            parameters: {
                type: 'object',
                properties: {
                    task_id: { type: 'string', description: 'The ID of the shell task to check' }
                },
                required: ['task_id']
            }
        }
    };
}
