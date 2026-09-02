import { taskManager } from './ShellTaskManager.js';
import type { ToolDefinition } from '../registry.js';

export const killShellHandler = async ({ task_id }: Record<string, any>) => {
    if (!task_id) {
        return "Task ID is required to kill a shell task.";
    }
    return taskManager.killTask(task_id);
};

export function getKillShellDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: 'kill_shell',
            description: 'Forcefully terminates a background shell command.',
            parameters: {
                type: 'object',
                properties: {
                    task_id: { type: 'string', description: 'The ID of the shell task to kill' }
                },
                required: ['task_id']
            }
        }
    };
}
