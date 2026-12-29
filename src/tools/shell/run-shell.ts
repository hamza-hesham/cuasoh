import { taskManager, FOREGROUND_TIMEOUT_MS } from './ShellTaskManager.js';
import { defineTool } from "../define.js";
import { shellSafetyGuard } from "../guards/shell-classifier.js";
import { resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";
import getToolPreview from "../utils/getToolPreview.js";

export const runShellTool: ToolSpec = defineTool({
    name: 'run_shell',
    description: 'Executes a shell command. Uses bash if available; falls back to powershell or cmd on Windows, or sh on Unix. By default (background: false or omitted), runs in the foreground and waits for output and exit code until completion or timeout (default: 5 minutes); foreground commands never auto-background. Specify background: true for long-running session tasks (e.g. dev servers, watchers) to run in the background and return a task ID with no timeout by default (runs until it exits, is killed via manage_shell, or the session exits). Managed background tasks are stopped when the session exits; specify persist: true (implies background: true) when a server or daemon must stay running after this session exits (runs detached with stdin closed and output written to a log file). When using persist: true, run the server command directly and do not append `&`, `nohup`, or `setsid`. Specify cwd to run the command in a specific directory. Specify timeout to override the maximum execution time in milliseconds.\n\nOutput is truncated to ~30K characters (head + tail preserved). For large outputs, the full result is saved to a file — use read_file or grep to examine it. Pipe through `head`, `tail`, or `grep` to get targeted output.',
    parameters: {
        type: 'object',
        properties: {
            command: {
                type: 'string',
                description: 'The shell command to run'
            },
            background: {
                type: 'boolean',
                description: 'Whether to run the command in the background. If true, starts the task in the background and returns a task ID to manage with manage_shell; it has no timeout by default, and is automatically stopped when this session exits unless persist: true is also set. If false or omitted (default), runs in the foreground and waits for output and exit code until completion or timeout.'
            },
            persist: {
                type: 'boolean',
                description: 'If true, runs the command as a detached background daemon (implies background: true) that stays running after this session exits. Stdin is closed and stdout/stderr are written to a log file (readable via manage_shell status). Run the server command directly — do not append `&`, `nohup`, or `setsid`. Leave false or omitted (default) for session-scoped tasks that should stop when the session exits.'
            },
            cwd: {
                type: 'string',
                description: 'Optional working directory in which to execute the command. Can be absolute or relative to the session root. Defaults to the session root.'
            },
            timeout: {
                type: 'number',
                description: 'Optional maximum execution time in milliseconds. The command will be forcefully terminated if it exceeds this duration. Defaults to 300000 (5 minutes) for foreground commands; background and persistent commands have no timeout by default unless timeout is explicitly passed.'
            }
        },
        required: ['command']
    },
    guard: shellSafetyGuard,
    preview: (args) => getToolPreview('run_shell', args),
    tags: ["shell"],
    output: {
        maxChars: 30_000,
        strategy: 'head-tail',
        hint: 'Output was truncated. The full output is saved at {spillPath}. Use read_file or grep to examine it. Re-running the command will produce the same truncated result.',
    },
    handler: async (args, ctx): Promise<ToolResult> => {
        const { command, background, persist, cwd, timeout } = args;
        if (!command) {
            return {
                content: "Command is required to run a shell task.",
                status: "error",
            };
        }

        const isPersist = persist === true;
        const isBg = background === true || isPersist;
        const workingDir = resolveSessionPath(typeof cwd === 'string' && cwd.trim() ? cwd.trim() : '.');
        const owner = ctx?.agentId ?? 'main';

        let maxTimeout: number | undefined = isBg ? undefined : FOREGROUND_TIMEOUT_MS;
        if (timeout !== undefined && timeout !== null) {
            const parsed = typeof timeout === 'number' ? timeout : Number(timeout);
            if (!Number.isFinite(parsed) || parsed <= 0) {
                return {
                    content: "Timeout must be a positive number (in milliseconds).",
                    status: "error",
                };
            }
            maxTimeout = parsed;
        }

        const output = await taskManager.execute(command, maxTimeout, isBg, workingDir, owner, isPersist);
        const exitMatch = output.match(/Exit Code: (-?\d+)/);
        const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
        const isError = output.startsWith("Error:") ||
            output.startsWith("Command timed out") ||
            (exitCode !== undefined && exitCode !== 0);

        return {
            content: output,
            status: isError ? "error" : "success",
            ...(exitCode !== undefined ? { metadata: { exitCode } } : {}),
        };
    }
});
