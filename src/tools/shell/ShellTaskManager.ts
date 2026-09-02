import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { platform } from 'os';

/** Maximum output stored per task (1 MB). Older output is truncated. */
export const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Maximum output returned by checkTask and execute (~100 KB) to avoid flooding LLM context. */
export const MAX_CHECK_OUTPUT = 100 * 1024;

/** Default time before backgrounding a command (5 seconds). */
export const BACKGROUND_TIMEOUT_MS = 5000;

/** Hard timeout for any command (1 hour). */
export const ONE_HOUR_MS = 60 * 60 * 1000;

/** Completed tasks are evicted after 30 minutes. */
export const TASK_TTL_MS = 30 * 60 * 1000;

/** Default maximum concurrent running tasks. */
export const DEFAULT_MAX_CONCURRENT_TASKS = 10;

export interface ShellConfig {
    name: string;
    command: string;
    buildArgs: (cmd: string) => string[];
}

export interface ShellTask {
    id: string;
    command: string;
    shell: string;
    output: string;
    status: 'running' | 'completed' | 'failed' | 'killed' | 'timed_out';
    exitCode?: number | null | undefined;
    startTime?: number | undefined;
    completedAt?: number | undefined;
}

interface InternalTask extends ShellTask {
    process: ChildProcess;
    timeoutTimer?: NodeJS.Timeout | undefined;
    backgroundTimer?: NodeJS.Timeout | undefined;
}

export class ShellTaskManager {
    private tasks: Map<string, InternalTask> = new Map();
    private nextId = 1;
    private shellConfig: ShellConfig | null = null;
    private listeners: Set<() => void> = new Set();
    private maxConcurrentTasks: number;
    private exitHandler = () => this.cleanup();

    constructor(maxConcurrentTasks: number = DEFAULT_MAX_CONCURRENT_TASKS) {
        this.maxConcurrentTasks = maxConcurrentTasks;
        this.registerExitHandlers();
    }

    private registerExitHandlers(): void {
        process.on('exit', this.exitHandler);
        process.on('SIGINT', this.exitHandler);
        process.on('SIGTERM', this.exitHandler);
    }

    public dispose(): void {
        process.off('exit', this.exitHandler);
        process.off('SIGINT', this.exitHandler);
        process.off('SIGTERM', this.exitHandler);
        this.cleanup();
    }

    private generateId(): string {
        return `task-${this.nextId++}`;
    }

    /**
     * Detect available shell on first use. Tries bash first, then
     * platform-appropriate fallbacks. Result is cached for the lifetime
     * of this manager instance.
     */
    private resolveShell(): ShellConfig {
        if (this.shellConfig) return this.shellConfig;

        const isWin = platform() === 'win32';
        const candidates: ShellConfig[] = isWin
            ? [
                { name: 'bash', command: 'bash', buildArgs: (cmd) => ['-c', cmd] },
                { name: 'powershell', command: 'powershell.exe', buildArgs: (cmd) => ['-NoProfile', '-Command', cmd] },
                { name: 'cmd', command: 'cmd.exe', buildArgs: (cmd) => ['/c', cmd] },
            ]
            : [
                { name: 'bash', command: 'bash', buildArgs: (cmd) => ['-c', cmd] },
                { name: 'sh', command: 'sh', buildArgs: (cmd) => ['-c', cmd] },
            ];

        for (const candidate of candidates) {
            const result = spawnSync(candidate.command, candidate.buildArgs('exit 0'), {
                stdio: 'ignore',
                timeout: 5000,
            });
            if (!result.error && result.status === 0) {
                this.shellConfig = candidate;
                return candidate;
            }
        }

        // Absolute fallback — cmd/sh should always exist
        this.shellConfig = isWin
            ? { name: 'cmd', command: 'cmd.exe', buildArgs: (cmd) => ['/c', cmd] }
            : { name: 'sh', command: 'sh', buildArgs: (cmd) => ['-c', cmd] };
        return this.shellConfig;
    }

    /** Returns the name of the resolved shell (e.g. 'bash', 'powershell', 'cmd'). */
    public getShellName(): string {
        return this.resolveShell().name;
    }

    /** Append output, truncating from the front if it exceeds MAX_OUTPUT_BYTES. */
    private appendOutput(task: InternalTask, chunk: string): void {
        task.output += chunk;
        if (Buffer.byteLength(task.output, 'utf8') > MAX_OUTPUT_BYTES) {
            task.output = '[...truncated...]\n' + task.output.slice(-MAX_OUTPUT_BYTES);
        }
    }

    /** Truncate output for returning to LLM / caller to prevent flooding context. */
    private truncateForReturn(output: string): string {
        if (output.length > MAX_CHECK_OUTPUT) {
            return '[...earlier output truncated...]\n' + output.slice(-MAX_CHECK_OUTPUT);
        }
        return output;
    }

    /** Remove completed/failed/killed/timed_out tasks older than TASK_TTL_MS. */
    private evictStale(): void {
        const now = Date.now();
        for (const [id, task] of this.tasks.entries()) {
            if (
                task.status !== 'running' &&
                task.completedAt &&
                now - task.completedAt > TASK_TTL_MS
            ) {
                this.tasks.delete(id);
            }
        }
    }

    /** Kill a process and its children. Uses taskkill on Windows and process group kill on Unix. */
    private killProcess(proc: ChildProcess, force: boolean = false): void {
        try {
            if (platform() === 'win32') {
                if (proc.pid) {
                    try {
                        spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore' });
                    } catch {
                        proc.kill('SIGKILL');
                    }
                } else {
                    proc.kill('SIGKILL');
                }
            } else {
                if (proc.pid) {
                    if (force) {
                        process.kill(-proc.pid, 'SIGKILL');
                    } else {
                        process.kill(-proc.pid, 'SIGTERM');
                        const timer = setTimeout(() => {
                            try {
                                if (proc.pid) process.kill(-proc.pid, 'SIGKILL');
                            } catch {
                                // Ignore — process may have already exited
                            }
                        }, 500);
                        timer.unref?.();
                    }
                } else {
                    proc.kill('SIGKILL');
                }
            }
        } catch {
            // Ignore — process may have already exited
        }
    }

    /** Terminate all running tasks immediately. */
    public cleanup(): void {
        for (const task of this.tasks.values()) {
            if (task.status === 'running') {
                if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
                if (task.backgroundTimer) clearTimeout(task.backgroundTimer);
                this.killProcess(task.process, true);
                task.status = 'killed';
                task.exitCode = null;
                task.completedAt = Date.now();
            }
        }
    }

    public execute(command: string, timeoutMs: number = BACKGROUND_TIMEOUT_MS, maxTimeoutMs: number = ONE_HOUR_MS): Promise<string> {
        this.evictStale();

        const runningCount = Array.from(this.tasks.values()).filter(t => t.status === 'running').length;
        if (runningCount >= this.maxConcurrentTasks) {
            return Promise.resolve(`Error: Maximum concurrent tasks (${this.maxConcurrentTasks}) reached. Please wait for running tasks to complete or kill them.`);
        }

        const shell = this.resolveShell();

        return new Promise((resolve) => {
            const id = this.generateId();

            let proc: ChildProcess;
            try {
                proc = spawn(shell.command, shell.buildArgs(command), {
                    detached: platform() !== 'win32',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            } catch (err: any) {
                resolve(`Error: Failed to start ${shell.name} process: ${err.message}`);
                return;
            }

            const task: InternalTask = {
                id,
                command,
                shell: shell.name,
                process: proc,
                output: '',
                status: 'running',
                startTime: Date.now(),
            };

            this.tasks.set(id, task);
            this.notify();

            proc.stdout?.on('data', (data) => { this.appendOutput(task, data.toString()); this.notify(); });
            proc.stderr?.on('data', (data) => { this.appendOutput(task, data.toString()); this.notify(); });

            let isResolved = false;

            // Hard timeout
            const timeoutTimer = setTimeout(() => {
                if (task.status === 'running') {
                    task.status = 'timed_out';
                    task.exitCode = null;
                    task.completedAt = Date.now();
                    this.appendOutput(task, `\nCommand timed out after ${maxTimeoutMs}ms.`);
                    this.killProcess(proc, true);
                    this.notify();
                    if (!isResolved) {
                        isResolved = true;
                        resolve(`Command timed out after ${maxTimeoutMs}ms.\nTask ID: ${id}\nOutput so far:\n${this.truncateForReturn(task.output)}`);
                    }
                }
            }, maxTimeoutMs);

            task.timeoutTimer = timeoutTimer;

            // Backgrounding timeout
            const backgroundTimer = setTimeout(() => {
                if (!isResolved && task.status === 'running') {
                    isResolved = true;
                    resolve(`Command is taking longer than ${timeoutMs}ms and was sent to the background.\nTask ID: ${id}\nOutput so far:\n${this.truncateForReturn(task.output)}`);
                }
            }, timeoutMs);

            task.backgroundTimer = backgroundTimer;

            proc.on('close', (code) => {
                clearTimeout(backgroundTimer);
                clearTimeout(timeoutTimer);

                if (task.status !== 'killed' && task.status !== 'timed_out') {
                    task.status = code === 0 ? 'completed' : 'failed';
                    task.exitCode = code;
                    task.completedAt = Date.now();
                }

                this.notify();

                if (!isResolved) {
                    isResolved = true;
                    resolve(`Exit Code: ${code}\nOutput:\n${this.truncateForReturn(task.output) || '(No output)'}`);
                }
            });

            proc.on('error', (err) => {
                clearTimeout(backgroundTimer);
                clearTimeout(timeoutTimer);

                if (task.status !== 'killed' && task.status !== 'timed_out') {
                    task.status = 'failed';
                    task.completedAt = Date.now();
                }
                this.appendOutput(task, `\nProcess error: ${err.message}`);
                this.notify();
                if (!isResolved) {
                    isResolved = true;
                    resolve(`Error: ${err.message}\nOutput:\n${this.truncateForReturn(task.output)}`);
                }
            });
        });
    }

    public checkTask(id: string): string {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) {
            return `Error: No task found with ID '${id}'.`;
        }
        return `Status: ${task.status}\nShell: ${task.shell}\nExit Code: ${task.exitCode ?? 'N/A'}\nOutput:\n${this.truncateForReturn(task.output)}`;
    }

    public killTask(id: string): string {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) {
            return `Error: No task found with ID '${id}'.`;
        }
        if (task.status !== 'running') {
            return `Task '${id}' is already ${task.status}.`;
        }

        if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
        if (task.backgroundTimer) clearTimeout(task.backgroundTimer);
        this.killProcess(task.process);
        task.status = 'killed';
        task.exitCode = null;
        task.completedAt = Date.now();
        this.notify();
        return `Successfully killed task '${id}'.`;
    }

    public listTasks(): string {
        this.evictStale();
        if (this.tasks.size === 0) {
            return "No shell tasks have been created.";
        }

        let result = "Current Shell Tasks:\n";
        for (const [id, task] of this.tasks.entries()) {
            result += `- ID: ${id} | Command: '${task.command}' | Shell: ${task.shell} | Status: ${task.status}\n`;
        }
        return result;
    }

    public getAllTasks(): ShellTask[] {
        this.evictStale();
        return Array.from(this.tasks.values()).map(task => {
            const stripped: ShellTask = {
                id: task.id,
                command: task.command,
                shell: task.shell,
                output: task.output,
                status: task.status,
            };
            if (task.exitCode !== undefined) {
                stripped.exitCode = task.exitCode;
            }
            if (task.startTime !== undefined) {
                stripped.startTime = task.startTime;
            }
            if (task.completedAt !== undefined) {
                stripped.completedAt = task.completedAt;
            }
            return stripped;
        });
    }

    public subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    private notify(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

export const taskManager = new ShellTaskManager();
