import { taskManager } from './ShellTaskManager.js';
import type { ToolDefinition, ToolContext } from '../registry.js';

export const listShellHandler = async (_args: Record<string, any> = {}, ctx?: ToolContext) => {
    const callerOwner = ctx?.agentId;
    const ownerFilter = callerOwner && callerOwner !== 'main' ? callerOwner : undefined;
    return taskManager.listTasks(ownerFilter);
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
