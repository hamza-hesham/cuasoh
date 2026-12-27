import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'child_process';
import { randomUUID } from 'crypto';
import { platform } from 'os';
import path from 'path';
import { existsSync, statSync } from 'fs';

/** Maximum output stored per task (1 MB). Older output is truncated. */
export const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Default hard timeout for foreground commands (5 minutes). */
export const FOREGROUND_TIMEOUT_MS = 5 * 60 * 1000;

/** Brief wait before detaching an explicit background command to capture immediate output or startup errors. */
export const BACKGROUND_DETACH_DELAY_MS = 500;

/** Hard timeout for background commands (1 hour). */
export const ONE_HOUR_MS = 60 * 60 * 1000;

/** Completed tasks are evicted after 30 minutes. */
export const TASK_TTL_MS = 30 * 60 * 1000;

/** Default maximum concurrent running tasks. */
export const DEFAULT_MAX_CONCURRENT_TASKS = 10;

/** UI update notification throttle interval for background streaming (200ms). */
export const NOTIFY_THROTTLE_MS = 200;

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
    flushTimer?: NodeJS.Timeout | undefined;
    outputBuffer?: HeadTailBuffer | undefined;
}

interface ActiveExecution {
    process: ChildProcess;
    owner?: string | undefined;
    timeoutTimer?: NodeJS.Timeout | undefined;
    backgroundTimer?: NodeJS.Timeout | undefined;
    flushTimer?: NodeJS.Timeout | undefined;
}

function takePrefixBytes(str: string, maxBytes: number): { head: string; rest: string; bytes: number } {
    if (maxBytes <= 0) return { head: '', rest: str, bytes: 0 };
    const total = Buffer.byteLength(str, 'utf8');
    if (total <= maxBytes) return { head: str, rest: '', bytes: total };

    const buf = Buffer.from(str, 'utf8');
    let end = maxBytes;
    let i = end;
    while (i > 0) {
        const b = buf[i - 1];
        if (b === undefined || (b & 0xC0) !== 0x80) break;
        i--;
    }
    if (i > 0) {
        const lead = buf[i - 1];
        if (lead !== undefined) {
            let needed = 1;
            if ((lead & 0xE0) === 0xC0) needed = 2;
            else if ((lead & 0xF0) === 0xE0) needed = 3;
            else if ((lead & 0xF8) === 0xF0) needed = 4;

            if ((end - (i - 1)) < needed) {
                end = i - 1;
            }
        }
    }
    const headBuf = buf.subarray(0, end);
    const restBuf = buf.subarray(end);
    return {
        head: headBuf.toString('utf8'),
        rest: restBuf.toString('utf8'),
        bytes: headBuf.byteLength,
    };
}

function takeSuffixBytes(str: string, maxBytes: number): { tail: string; bytes: number } {
    if (maxBytes <= 0) return { tail: '', bytes: 0 };
    const total = Buffer.byteLength(str, 'utf8');
    if (total <= maxBytes) return { tail: str, bytes: total };

    const buf = Buffer.from(str, 'utf8');
    let start = buf.byteLength - maxBytes;
    while (start < buf.byteLength) {
        const b = buf[start];
        if (b === undefined || (b & 0xC0) !== 0x80) break;
        start++;
    }
    const tailBuf = buf.subarray(start);
    return {
        tail: tailBuf.toString('utf8'),
        bytes: tailBuf.byteLength,
    };
}

interface TailChunk {
    text: string;
    bytes: number;
}

/**
 * Streaming buffer that keeps the head and tail of output in O(limit) memory,
 * regardless of how large the total output grows.
 */
export class HeadTailBuffer {
    private head: string = '';
    private headBytes = 0;
    private headFull = false;

    private tailChunks: TailChunk[] = [];
    private tailHeadIndex = 0;
    private tailBytes = 0;

    private _totalBytes = 0;
    private readonly headBudget: number;
    private readonly tailBudget: number;
    private cachedString: string | null = null;

    constructor(maxBytes: number, headRatio = 0.25) {
        const safeMax = Math.max(0, maxBytes);
        this.headBudget = Math.floor(safeMax * headRatio);
        this.tailBudget = safeMax - this.headBudget;
        if (this.headBudget <= 0) {
            this.headFull = true;
        }
    }

    append(chunk: string): void {
        if (!chunk) return;
        const chunkBytes = Buffer.byteLength(chunk, 'utf8');
        this._totalBytes += chunkBytes;
        this.cachedString = null;

        let toTail = chunk;
        let toTailBytes = chunkBytes;

        if (!this.headFull) {
            const headRemaining = this.headBudget - this.headBytes;
            if (chunkBytes <= headRemaining) {
                this.head += chunk;
                this.headBytes += chunkBytes;
                if (this.headBytes >= this.headBudget) {
                    this.headFull = true;
                }
                return;
            } else {
                const { head: take, rest, bytes: takenBytes } = takePrefixBytes(chunk, headRemaining);
                this.head += take;
                this.headBytes += takenBytes;
                this.headFull = true;
                toTail = rest;
                toTailBytes = chunkBytes - takenBytes;
            }
        }

        if (toTailBytes <= 0 || this.tailBudget <= 0) return;

        // If a single chunk is larger than tailBudget and total output exceeds budget, only keep its suffix
        const totalBudget = this.headBudget + this.tailBudget;
        if (this._totalBytes > totalBudget && toTailBytes > this.tailBudget) {
            const { tail: keptTail, bytes: keptBytes } = takeSuffixBytes(toTail, this.tailBudget);
            this.tailChunks = [{ text: keptTail, bytes: keptBytes }];
            this.tailHeadIndex = 0;
            this.tailBytes = keptBytes;
            return;
        }

        this.tailChunks.push({ text: toTail, bytes: toTailBytes });
        this.tailBytes += toTailBytes;

        // Drop older chunks from the front while the remaining tail has at least tailBudget
        while (this.tailHeadIndex < this.tailChunks.length) {
            const oldest = this.tailChunks[this.tailHeadIndex];
            if (!oldest || this.tailBytes - oldest.bytes < this.tailBudget) {
                break;
            }
            this.tailBytes -= oldest.bytes;
            this.tailHeadIndex++;
        }

        // Compact tailChunks array periodically to reclaim memory
        if (this.tailHeadIndex > 1024) {
            this.tailChunks = this.tailChunks.slice(this.tailHeadIndex);
            this.tailHeadIndex = 0;
        }
    }

    toString(): string {
        if (this.cachedString !== null) return this.cachedString;

        if (!this.headFull) {
            this.cachedString = this.head;
            return this.head;
        }
        if (this._totalBytes <= this.headBudget + this.tailBudget) {
            const res = this.head + this.getTailString();
            this.cachedString = res;
            return res;
        }

        const fullTail = this.getTailString();
        const { tail, bytes: actualTailBytes } = takeSuffixBytes(fullTail, this.tailBudget);
        const omitted = this._totalBytes - this.headBytes - actualTailBytes;

        const res = this.head
            + `\n[… ${omitted.toLocaleString()} bytes omitted from middle …]\n`
            + tail;
        this.cachedString = res;
        return res;
    }

    private getTailString(): string {
        if (this.tailHeadIndex >= this.tailChunks.length) {
            return '';
        }
        if (this.tailHeadIndex === 0 && this.tailChunks.length === 1) {
            return this.tailChunks[0]?.text ?? '';
        }
        const parts: string[] = [];
        for (let i = this.tailHeadIndex; i < this.tailChunks.length; i++) {
            const chunk = this.tailChunks[i];
            if (chunk) {
                parts.push(chunk.text);
            }
        }
        return parts.join('');
    }

    get totalBytes(): number { return this._totalBytes; }
}

export class ShellTaskManager {
    private tasks: Map<string, InternalTask> = new Map();
    private activeExecutions: Set<ActiveExecution> = new Set();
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
        let id: string;
        do {
            id = `task-${randomUUID().slice(0, 8)}`;
        } while (this.tasks.has(id));
        return id;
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

    /** Append output chunk to task, routing through HeadTailBuffer if present. */
    private appendOutput(task: InternalTask, chunk: string): void {
        if (task.outputBuffer) {
            task.outputBuffer.append(chunk);
            task.output = task.outputBuffer.toString();
        } else {
            task.output += chunk;
        }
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
                if (task.flushTimer) {
                    clearTimeout(task.flushTimer);
                    task.flushTimer = undefined;
                }
                this.killProcess(task.process, true);
                task.status = 'killed';
                task.exitCode = null;
                task.completedAt = Date.now();
                if (task.outputBuffer) {
                    task.output = task.outputBuffer.toString();
                }
            }
        }
        for (const exec of this.activeExecutions) {
            if (exec.timeoutTimer) clearTimeout(exec.timeoutTimer);
            if (exec.backgroundTimer) clearTimeout(exec.backgroundTimer);
            if (exec.flushTimer) {
                clearTimeout(exec.flushTimer);
                exec.flushTimer = undefined;
            }
            this.killProcess(exec.process, true);
        }
        this.activeExecutions.clear();
    }

    public execute(
        command: string,
        maxTimeoutMs?: number,
        background: boolean = false,
        cwd?: string,
        owner: string = 'main'
    ): Promise<string> {
        this.evictStale();

        const isBackground = background === true;
        const effectiveMaxTimeoutMs = maxTimeoutMs ?? (isBackground ? ONE_HOUR_MS : FOREGROUND_TIMEOUT_MS);
        if (!Number.isFinite(effectiveMaxTimeoutMs) || effectiveMaxTimeoutMs <= 0) {
            return Promise.resolve('Error: Timeout must be a positive number (in milliseconds).');
        }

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
                    env: {
                        ...process.env,
                        NO_COLOR: '1',
                        GIT_PAGER: 'cat',
                        PAGER: 'cat',
                        GIT_CONFIG_NOSYSTEM: '1',
                        GIT_CONFIG_COUNT: '2',
                        GIT_CONFIG_KEY_0: 'core.fsmonitor',
                        GIT_CONFIG_VALUE_0: 'false',
                        GIT_CONFIG_KEY_1: 'core.pager',
                        GIT_CONFIG_VALUE_1: 'cat',
                    },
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
            const outputBuffer = new HeadTailBuffer(MAX_OUTPUT_BYTES);
            let output = '';
            let isResolved = false;
            let backgroundTask: InternalTask | null = null;

            let lastNotifyTime = 0;
            let flushTimer: NodeJS.Timeout | undefined;

            const execution: ActiveExecution = {
                process: proc,
                owner,
                timeoutTimer: undefined,
                backgroundTimer: undefined,
                flushTimer: undefined,
            };
            this.activeExecutions.add(execution);

            const flushBackgroundOutput = () => {
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = undefined;
                    execution.flushTimer = undefined;
                    if (backgroundTask) backgroundTask.flushTimer = undefined;
                }
                if (backgroundTask) {
                    output = outputBuffer.toString();
                    backgroundTask.output = output;
                    this.notify();
                    lastNotifyTime = Date.now();
                }
            };

            const appendChunk = (chunk: string) => {
                outputBuffer.append(chunk);
                if (backgroundTask) {
                    const now = Date.now();
                    const elapsed = now - lastNotifyTime;
                    if (elapsed >= NOTIFY_THROTTLE_MS) {
                        flushBackgroundOutput();
                    } else if (!flushTimer) {
                        flushTimer = setTimeout(flushBackgroundOutput, NOTIFY_THROTTLE_MS - elapsed);
                        flushTimer.unref?.();
                        execution.flushTimer = flushTimer;
                        backgroundTask.flushTimer = flushTimer;
                    }
                }
            };

            proc.stdout?.setEncoding('utf8');
            proc.stderr?.setEncoding('utf8');
            proc.stdout?.on('data', (data: string) => appendChunk(data));
            proc.stderr?.on('data', (data: string) => appendChunk(data));

            let backgroundTimer: NodeJS.Timeout | undefined;

            // Hard timeout
            const timeoutTimer = setTimeout(() => {
                if (backgroundTimer) {
                    clearTimeout(backgroundTimer);
                    backgroundTimer = undefined;
                    execution.backgroundTimer = undefined;
                }
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = undefined;
                }
                output = outputBuffer.toString();
                if (!isResolved) {
                    isResolved = true;
                    this.activeExecutions.delete(execution);

                    const id = this.generateId();
                    outputBuffer.append(`\nCommand timed out after ${effectiveMaxTimeoutMs}ms.`);
                    output = outputBuffer.toString();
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
                        outputBuffer,
                    };
                    this.tasks.set(id, task);
                    this.killProcess(proc, true);
                    this.notify();
                    resolve(`Command timed out after ${effectiveMaxTimeoutMs}ms.\nTask ID: ${id}\nOutput so far:\n${output}`);
                } else if (backgroundTask && backgroundTask.status === 'running') {
                    backgroundTask.status = 'timed_out';
                    backgroundTask.exitCode = null;
                    backgroundTask.completedAt = Date.now();
                    backgroundTask.output = output;
                    this.appendOutput(backgroundTask, `\nCommand timed out after ${effectiveMaxTimeoutMs}ms.`);
                    this.killProcess(proc, true);
                    this.notify();
                }
            }, effectiveMaxTimeoutMs);

            execution.timeoutTimer = timeoutTimer;

            // Only detach into a background task when background: true is explicitly requested.
            if (isBackground) {
                backgroundTimer = setTimeout(() => {
                    if (!isResolved) {
                        isResolved = true;
                        const id = this.generateId();
                        output = outputBuffer.toString();
                        lastNotifyTime = Date.now();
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
                            flushTimer,
                            outputBuffer,
                        };
                        this.tasks.set(id, backgroundTask);
                        this.notify();
                        resolve(`Command running in background.\nTask ID: ${id}\nOutput so far:\n${output}`);
                    }
                }, BACKGROUND_DETACH_DELAY_MS);

                execution.backgroundTimer = backgroundTimer;
            }

            proc.on('close', (code) => {
                if (backgroundTimer) clearTimeout(backgroundTimer);
                clearTimeout(timeoutTimer);
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = undefined;
                }
                this.activeExecutions.delete(execution);

                output = outputBuffer.toString();
                if (!isResolved) {
                    isResolved = true;
                    resolve(`Exit Code: ${code}\nOutput:\n${output || '(No output)'}`);
                } else if (backgroundTask) {
                    backgroundTask.output = output;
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
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = undefined;
                }
                this.activeExecutions.delete(execution);

                output = outputBuffer.toString();
                if (!isResolved) {
                    isResolved = true;
                    resolve(`Error: ${err.message}\nOutput:\n${output}`);
                } else if (backgroundTask) {
                    backgroundTask.output = output;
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
        if (task.status === 'running' && task.outputBuffer) {
            task.output = task.outputBuffer.toString();
        }
        let result = `Status: ${task.status}\nShell: ${task.shell}\n`;
        if (task.owner) {
            result += `Owner: ${task.owner}\n`;
        }
        if (task.cwd) {
            result += `Cwd: ${task.cwd}\n`;
        }
        result += `Exit Code: ${task.exitCode ?? 'N/A'}\nOutput:\n${task.output || '(No output)'}`;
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
        if (task.flushTimer) {
            clearTimeout(task.flushTimer);
            task.flushTimer = undefined;
        }
        this.killProcess(task.process);
        task.status = 'killed';
        task.exitCode = null;
        task.completedAt = Date.now();
        if (task.outputBuffer) {
            task.output = task.outputBuffer.toString();
        }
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

    public getTask(id: string): ShellTask | undefined {
        this.evictStale();
        const task = this.tasks.get(id);
        if (!task) return undefined;
        return {
            id: task.id,
            command: task.command,
            shell: task.shell,
            owner: task.owner || 'main',
            output: task.output,
            status: task.status,
            ...(task.cwd !== undefined ? { cwd: task.cwd } : {}),
            ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
            ...(task.startTime !== undefined ? { startTime: task.startTime } : {}),
            ...(task.completedAt !== undefined ? { completedAt: task.completedAt } : {}),
        };
    }

    public getAllTasks(ownerFilter?: string): ShellTask[] {
        this.evictStale();
        const tasks = ownerFilter
            ? Array.from(this.tasks.values()).filter(t => (t.owner || 'main') === ownerFilter)
            : Array.from(this.tasks.values());

        return tasks.map(task => {
            if (task.status === 'running' && task.outputBuffer) {
                task.output = task.outputBuffer.toString();
            }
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
                if (task.flushTimer) {
                    clearTimeout(task.flushTimer);
                    task.flushTimer = undefined;
                }
                this.killProcess(task.process, true);
                task.status = 'killed';
                task.exitCode = null;
                task.completedAt = Date.now();
                if (task.outputBuffer) {
                    task.output = task.outputBuffer.toString();
                }
                killedCount++;
            }
        }
        for (const exec of this.activeExecutions) {
            if ((exec.owner || 'main') === owner) {
                if (exec.timeoutTimer) clearTimeout(exec.timeoutTimer);
                if (exec.backgroundTimer) clearTimeout(exec.backgroundTimer);
                if (exec.flushTimer) {
                    clearTimeout(exec.flushTimer);
                    exec.flushTimer = undefined;
                }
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
