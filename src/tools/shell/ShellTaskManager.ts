import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'child_process';
import { platform } from 'os';
import path from 'path';
import { existsSync, statSync } from 'fs';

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
    cwd?: string | undefined;
    owner?: string | undefined;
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

interface ActiveExecution {
    process: ChildProcess;
    owner?: string | undefined;
    timeoutTimer?: NodeJS.Timeout | undefined;
    backgroundTimer?: NodeJS.Timeout | undefined;
}

export class ShellTaskManager {
    private tasks: Map<string, InternalTask> = new Map();
    private activeExecutions: Set<ActiveExecution> = new Set();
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

    /** Terminate all running tasks and executions immediately. */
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
        for (const exec of this.activeExecutions) {
            if (exec.timeoutTimer) clearTimeout(exec.timeoutTimer);
            if (exec.backgroundTimer) clearTimeout(exec.backgroundTimer);
            this.killProcess(exec.process, true);
        }
        this.activeExecutions.clear();
    }

    public execute(
        command: string,
        timeoutMs: number = BACKGROUND_TIMEOUT_MS,
        maxTimeoutMs: number = ONE_HOUR_MS,
        background?: boolean,
        cwd?: string,
        owner: string = 'main'
    ): Promise<string> {
        this.evictStale();

        if (this.activeExecutions.size >= this.maxConcurrentTasks) {
            return Promise.resolve(`Error: Maximum concurrent tasks (${this.maxConcurrentTasks}) reached. Please wait for running tasks to complete or kill them.`);
        }

        const resolvedCwd = cwd ? (path.isAbsolute(cwd) ? cwd : path.resolve(process.cwd(), cwd)) : undefined;

        if (resolvedCwd) {
            try {
                if (!existsSync(resolvedCwd) || !statSync(resolvedCwd).isDirectory()) {
                    return Promise.resolve(`Error: Working directory '${cwd}' does not exist or is not a directory.`);
                }
            } catch (err: any) {
                return Promise.resolve(`Error: Cannot access working directory '${cwd}': ${err.message}`);
            }
        }

        const shell = this.resolveShell();

        return new Promise((resolve) => {
            let proc: ChildProcess;
            try {
                const spawnOptions: SpawnOptions = {
                    detached: platform() !== 'win32',
                    stdio: ['pipe', 'pipe', 'pipe'],
                };
                if (resolvedCwd) {
                    spawnOptions.cwd = resolvedCwd;
                }
                proc = spawn(shell.command, shell.buildArgs(command), spawnOptions);
                proc.stdin?.on('error', () => {});
            } catch (err: any) {
                resolve(`Error: Failed to start ${shell.name} process: ${err.message}`);
                return;
            }

            const startTime = Date.now();
            let output = '';
            let isResolved = false;
            let backgroundTask: InternalTask | null = null;

            const execution: ActiveExecution = {
                process: proc,
                owner,
                timeoutTimer: undefined,
                backgroundTimer: undefined,
            };
            this.activeExecutions.add(execution);

            const appendChunk = (chunk: string) => {
                output += chunk;
                if (Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) {
                    output = '[...truncated...]\n' + output.slice(-MAX_OUTPUT_BYTES);
                }
                if (backgroundTask) {
                    backgroundTask.output = output;
                    this.notify();
                }
            };

            proc.stdout?.on('data', (data) => appendChunk(data.toString()));
            proc.stderr?.on('data', (data) => appendChunk(data.toString()));

            // Hard timeout
            const timeoutTimer = setTimeout(() => {
                if (!isResolved) {
                    isResolved = true;
                    this.activeExecutions.delete(execution);

                    const id = this.generateId();
                    output += `\nCommand timed out after ${maxTimeoutMs}ms.`;
                    const task: InternalTask = {
                        id,
                        command,
                        shell: shell.name,
                        cwd: resolvedCwd,
                        owner,
                        process: proc,
                        output,
                        status: 'timed_out',
                        exitCode: null,
                        startTime,
                        completedAt: Date.now(),
                    };
                    this.tasks.set(id, task);
                    this.killProcess(proc, true);
                    this.notify();
                    resolve(`Command timed out after ${maxTimeoutMs}ms.\nTask ID: ${id}\nOutput so far:\n${this.truncateForReturn(output)}`);
                } else if (backgroundTask && backgroundTask.status === 'running') {
                    backgroundTask.status = 'timed_out';
                    backgroundTask.exitCode = null;
                    backgroundTask.completedAt = Date.now();
                    this.appendOutput(backgroundTask, `\nCommand timed out after ${maxTimeoutMs}ms.`);
                    this.killProcess(proc, true);
                    this.notify();
                }
            }, maxTimeoutMs);

            execution.timeoutTimer = timeoutTimer;

            // Backgrounding timeout
            const shouldAutoBackground = background === true || (background === undefined && timeoutMs > 0);
            const effectiveBgTimeout = background === true
                ? (timeoutMs > 0 && timeoutMs !== BACKGROUND_TIMEOUT_MS ? timeoutMs : 500)
                : timeoutMs;

            let backgroundTimer: NodeJS.Timeout | undefined;
            if (shouldAutoBackground) {
                backgroundTimer = setTimeout(() => {
                    if (!isResolved) {
                        isResolved = true;
                        const id = this.generateId();
                        backgroundTask = {
                            id,
                            command,
                            shell: shell.name,
                            cwd: resolvedCwd,
                            owner,
                            process: proc,
                            output,
                            status: 'running',
                            startTime,
                            timeoutTimer,
                        };
                        this.tasks.set(id, backgroundTask);
                        this.notify();
                        const msg = background === true
                            ? `Command running in background.\nTask ID: ${id}\nOutput so far:\n${this.truncateForReturn(output)}`
                            : `Command is taking longer than ${timeoutMs}ms and was sent to the background.\nTask ID: ${id}\nOutput so far:\n${this.truncateForReturn(output)}`;
                        resolve(msg);
                    }
                }, effectiveBgTimeout);

                execution.backgroundTimer = backgroundTimer;
            }

            proc.on('close', (code) => {
                if (backgroundTimer) clearTimeout(backgroundTimer);
                clearTimeout(timeoutTimer);
                this.activeExecutions.delete(execution);

                if (!isResolved) {
                    isResolved = true;
                    resolve(`Exit Code: ${code}\nOutput:\n${this.truncateForReturn(output) || '(No output)'}`);
                } else if (backgroundTask) {
                    if (backgroundTask.status !== 'killed' && backgroundTask.status !== 'timed_out') {
                        backgroundTask.status = code === 0 ? 'completed' : 'failed';
                        backgroundTask.exitCode = code;
                        backgroundTask.completedAt = Date.now();
                    }
                    this.notify();
                }
            });

            proc.on('error', (err) => {
                if (backgroundTimer) clearTimeout(backgroundTimer);
                clearTimeout(timeoutTimer);
                this.activeExecutions.delete(execution);

                if (!isResolved) {
                    isResolved = true;
                    resolve(`Error: ${err.message}\nOutput:\n${this.truncateForReturn(output)}`);
                } else if (backgroundTask) {
                    if (backgroundTask.status !== 'killed' && backgroundTask.status !== 'timed_out') {
                        backgroundTask.status = 'failed';
                        backgroundTask.completedAt = Date.now();
                    }
                    this.appendOutput(backgroundTask, `\nProcess error: ${err.message}`);
                    this.notify();
                }
            });
        });
    }

    public checkTask(id: string, callerOwner?: string): string {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) {
            return `Error: No task found with ID '${id}'.`;
        }
        if (callerOwner && callerOwner !== 'main' && task.owner && task.owner !== callerOwner) {
            return `Error: Permission denied: Task '${id}' belongs to '${task.owner}', not '${callerOwner}'.`;
        }
        let result = `Status: ${task.status}\nShell: ${task.shell}\n`;
        if (task.owner) {
            result += `Owner: ${task.owner}\n`;
        }
        if (task.cwd) {
            result += `Cwd: ${task.cwd}\n`;
        }
        result += `Exit Code: ${task.exitCode ?? 'N/A'}\nOutput:\n${this.truncateForReturn(task.output)}`;
        return result;
    }

    public killTask(id: string, callerOwner?: string): string {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) {
            return `Error: No task found with ID '${id}'.`;
        }
        if (callerOwner && callerOwner !== 'main' && task.owner && task.owner !== callerOwner) {
            return `Error: Permission denied: Cannot kill task '${id}' belonging to '${task.owner}'.`;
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

    public sendInput(id: string, input: string, callerOwner?: string): string {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) {
            return `Error: No task found with ID '${id}'.`;
        }
        if (callerOwner && callerOwner !== 'main' && task.owner && task.owner !== callerOwner) {
            return `Error: Permission denied: Cannot send input to task '${id}' belonging to '${task.owner}'.`;
        }
        if (task.status !== 'running') {
            return `Task '${id}' is not running (current status: ${task.status}). Cannot send input.`;
        }
        if (!task.process.stdin || !task.process.stdin.writable) {
            return `Error: Stdin is not available or not writable for task '${id}'.`;
        }

        try {
            const text = input.endsWith('\n') ? input : `${input}\n`;
            task.process.stdin.write(text);
            return `Successfully sent input to task '${id}'.`;
        } catch (err: any) {
            return `Error sending input to task '${id}': ${err.message}`;
        }
    }

    public listTasks(ownerFilter?: string): string {
        this.evictStale();
        const tasksToList = ownerFilter
            ? Array.from(this.tasks.values()).filter(t => (t.owner || 'main') === ownerFilter)
            : Array.from(this.tasks.values());

        if (tasksToList.length === 0) {
            return ownerFilter
                ? `No shell tasks found for owner '${ownerFilter}'.`
                : "No shell tasks have been created.";
        }

        let result = ownerFilter
            ? `Current Shell Tasks for '${ownerFilter}':\n`
            : "Current Shell Tasks:\n";
        for (const task of tasksToList) {
            const ownerInfo = ` | Owner: ${task.owner || 'main'}`;
            const cwdInfo = task.cwd ? ` | Cwd: ${task.cwd}` : '';
            result += `- ID: ${task.id} | Command: '${task.command}' | Shell: ${task.shell}${ownerInfo}${cwdInfo} | Status: ${task.status}\n`;
        }
        return result;
    }

    public getAllTasks(ownerFilter?: string): ShellTask[] {
        this.evictStale();
        const tasks = ownerFilter
            ? Array.from(this.tasks.values()).filter(t => (t.owner || 'main') === ownerFilter)
            : Array.from(this.tasks.values());

        return tasks.map(task => {
            const stripped: ShellTask = {
                id: task.id,
                command: task.command,
                shell: task.shell,
                owner: task.owner || 'main',
                output: task.output,
                status: task.status,
            };
            if (task.cwd !== undefined) {
                stripped.cwd = task.cwd;
            }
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

    public killTasksByOwner(owner: string): number {
        this.evictStale();
        let killedCount = 0;
        for (const task of this.tasks.values()) {
            if ((task.owner || 'main') === owner && task.status === 'running') {
                if (task.timeoutTimer) clearTimeout(task.timeoutTimer);
                if (task.backgroundTimer) clearTimeout(task.backgroundTimer);
                this.killProcess(task.process, true);
                task.status = 'killed';
                task.exitCode = null;
                task.completedAt = Date.now();
                killedCount++;
            }
        }
        for (const exec of this.activeExecutions) {
            if ((exec.owner || 'main') === owner) {
                if (exec.timeoutTimer) clearTimeout(exec.timeoutTimer);
                if (exec.backgroundTimer) clearTimeout(exec.backgroundTimer);
                this.killProcess(exec.process, true);
            }
        }
        if (killedCount > 0) {
            this.notify();
        }
        return killedCount;
    }

    public getTasksByOwner(owner: string): ShellTask[] {
        return this.getAllTasks(owner);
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
