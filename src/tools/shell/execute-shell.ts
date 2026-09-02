import { taskManager, BACKGROUND_TIMEOUT_MS } from './ShellTaskManager.js';
import type { ToolDefinition } from '../registry.js';

export const executeShellHandler = async ({ command }: Record<string, any>) => {
    if (!command) {
        return "Command is required to execute a shell task.";
    }

    return taskManager.execute(command, BACKGROUND_TIMEOUT_MS);
};

export function getExecuteShellDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: 'execute_shell',
            description: 'Executes a shell command. Uses bash if available; falls back to powershell or cmd on Windows, or sh on Unix. If it takes longer than 5 seconds, it returns a task ID to check on later. Commands that run longer than 1 hour are automatically killed. Do NOT use interactive commands or anything that requires user input.',
            parameters: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: 'The shell command to run' }
                },
                required: ['command']
            }
        }
    };
}
