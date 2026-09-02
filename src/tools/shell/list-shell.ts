import { taskManager } from './ShellTaskManager.js';
import type { ToolDefinition } from '../registry.js';

export const listShellHandler = async () => {
    return taskManager.listTasks();
};

export function getListShellDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: 'list_shell',
            description: 'Lists all background shell tasks and their current status.',
            parameters: {
                type: 'object',
                properties: {},
                required: []
            }
        }
    };
}
