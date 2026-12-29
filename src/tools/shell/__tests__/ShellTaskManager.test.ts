import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

const mockSpawn = vi.fn();
const mockSpawnSync = vi.fn(() => ({ status: 0 }));

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return {
        ...actual,
        spawn: (...args: unknown[]) => mockSpawn(...args),
        spawnSync: (...args: unknown[]) => mockSpawnSync(...args),
    };
});

import {
    ShellTaskManager,
    BACKGROUND_DETACH_DELAY_MS,
    FOREGROUND_TIMEOUT_MS,
    readLogFileBounded,
    taskManager,
} from '../ShellTaskManager.js';
import { runShellTool } from '../run-shell.js';

interface MockProcess extends ChildProcess {
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
}

function createMockProcess(pid = 12345, withPipes = true): MockProcess {
    const proc = new EventEmitter() as MockProcess;
    const stdout = withPipes
        ? Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
        : null;
    const stderr = withPipes
        ? Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
        : null;
    const stdin = withPipes
        ? Object.assign(new EventEmitter(), { writable: true, write: vi.fn(() => true) })
        : null;

    Object.assign(proc, {
        pid,
        stdout,
        stderr,
        stdin,
        kill: vi.fn(() => true),
        unref: vi.fn(() => proc),
    });
    return proc;
}

function expectForceKilled(
    pid: number,
    processKillSpy: ReturnType<typeof vi.spyOn>,
): void {
    if (process.platform === 'win32') {
        expect(mockSpawn).toHaveBeenCalledWith(
            'taskkill',
            ['/pid', String(pid), '/t', '/f'],
            { stdio: 'ignore' },
        );
    } else {
        expect(processKillSpy).toHaveBeenCalledWith(-pid, 'SIGKILL');
    }
}

describe('ShellTaskManager timeout and background/persist lifecycle', () => {
    let manager: ShellTaskManager;
    let processKillSpy: ReturnType<typeof vi.spyOn>;
    let tempRoot: string;
    let savedTmpEnv: { TMPDIR: string | undefined; TEMP: string | undefined; TMP: string | undefined };

    beforeEach(() => {
        savedTmpEnv = {
            TMPDIR: process.env.TMPDIR,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
        };
        tempRoot = mkdtempSync(path.join(os.tmpdir(), 'lite-code-stm-test-'));
        process.env.TMPDIR = tempRoot;
        process.env.TEMP = tempRoot;
        process.env.TMP = tempRoot;

        vi.useFakeTimers();
        mockSpawn.mockReset();
        mockSpawnSync.mockReset();
        mockSpawnSync.mockReturnValue({ status: 0 });
        processKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
        manager = new ShellTaskManager();
    });

    afterEach(() => {
        manager.dispose();
        processKillSpy.mockRestore();
        vi.useRealTimers();
        for (const key of ['TMPDIR', 'TEMP', 'TMP'] as const) {
            if (savedTmpEnv[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = savedTmpEnv[key];
            }
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it('keeps background task running past 1 hour with no default timeout and kills it on cleanup', async () => {
        const proc = createMockProcess(4242);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('sleep 9999', undefined, true);
        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);

        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        expect(result).toMatch(/stopped when this session exits/i);
        expect(result).toContain('persist: true');
        expect(vi.getTimerCount()).toBe(0);

        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
        expect(manager.getTask(taskId)?.status).toBe('running');
        expect(processKillSpy).not.toHaveBeenCalled();

        manager.cleanup();
        expect(manager.getTask(taskId)?.status).toBe('killed');
        expectForceKilled(4242, processKillSpy);
    });

    it('times out and kills a background task when an explicit timeout is provided', async () => {
        const proc = createMockProcess(5353);
        mockSpawn.mockReturnValueOnce(proc);

        const explicitTimeoutMs = 10_000;
        const promise = manager.execute('sleep 9999', explicitTimeoutMs, true);
        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);

        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        expect(manager.getTask(taskId)?.status).toBe('running');

        await vi.advanceTimersByTimeAsync(explicitTimeoutMs - BACKGROUND_DETACH_DELAY_MS - 1);
        expect(manager.getTask(taskId)?.status).toBe('running');
        expect(processKillSpy).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        const task = manager.getTask(taskId);
        expect(task?.status).toBe('timed_out');
        expect(task?.output).toContain(`Command timed out after ${explicitTimeoutMs}ms.`);
        expectForceKilled(5353, processKillSpy);
    });

    it('applies FOREGROUND_TIMEOUT_MS by default when timeout is omitted', async () => {
        const proc = createMockProcess(6464);
        mockSpawn.mockReturnValueOnce(proc);

        let settled = false;
        const promise = manager.execute('sleep 9999').then((res) => {
            settled = true;
            return res;
        });

        await vi.advanceTimersByTimeAsync(FOREGROUND_TIMEOUT_MS - 1);
        expect(settled).toBe(false);
        expect(processKillSpy).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        const result = await promise;
        expect(settled).toBe(true);
        expect(result).toContain(`Command timed out after ${FOREGROUND_TIMEOUT_MS}ms.`);
        expectForceKilled(6464, processKillSpy);
    });

    it('rejects non-finite and non-positive explicit timeouts without spawning', async () => {
        for (const bad of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(await manager.execute('echo hi', bad, true)).toContain('Error: Timeout must be a positive number');
            expect(await manager.execute('echo hi', bad, false)).toContain('Error: Timeout must be a positive number');
        }
        expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('persist: true implies detached background with file-backed stdio, no default timeout, and no stdin', async () => {
        const proc = createMockProcess(7575, false);
        mockSpawn.mockReturnValueOnce(proc);

        // Pass background=false, persist=true to verify persist implies background
        const promise = manager.execute('python3 -m pypiserver run', undefined, false, undefined, 'main', true);

        const spawnOptions = mockSpawn.mock.calls[0]![2] as {
            detached?: boolean;
            windowsHide?: boolean;
            stdio?: unknown[];
        };
        expect(spawnOptions.detached).toBe(true);
        expect(spawnOptions.windowsHide).toBe(true);
        expect(spawnOptions.stdio?.[0]).toBe('ignore');
        expect(typeof spawnOptions.stdio?.[1]).toBe('number');
        expect(spawnOptions.stdio?.[2]).toBe(spawnOptions.stdio?.[1]);
        expect(proc.unref).toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);
        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        expect(vi.getTimerCount()).toBe(0);
        expect(manager.sendInput(taskId, 'hi')).toContain('Stdin is not available for persistent task');
    });

    it('deletes the temp log file when a persist: true command exits before detaching', async () => {
        const proc = createMockProcess(8181, false);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('nonexistent-server', undefined, true, undefined, 'main', true);
        const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        const logDir = path.join(tempRoot, uid !== undefined ? `lite-code-daemons-${uid}` : 'lite-code-daemons');
        const createdLogs = readdirSync(logDir);
        expect(createdLogs).toHaveLength(1);
        const logPath = path.join(logDir, createdLogs[0]!);

        proc.emit('close', 127);

        const result = await promise;
        expect(result).toContain('Exit Code: 127');
        expect(existsSync(logPath)).toBe(false);
        expect(manager.getAllTasks()).toHaveLength(0);
    });

    it('keeps the temp log file when a persist: true command exits 0 but its process group is still alive', async () => {
        if (process.platform === 'win32') return;
        const proc = createMockProcess(8191, false);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('my-daemon &', undefined, true, undefined, 'main', true);
        const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
        const logDir = path.join(tempRoot, uid !== undefined ? `lite-code-daemons-${uid}` : 'lite-code-daemons');
        const createdLogs = readdirSync(logDir);
        expect(createdLogs).toHaveLength(1);
        const logPath = path.join(logDir, createdLogs[0]!);

        // processKillSpy returns true (group alive)
        proc.emit('close', 0);

        const result = await promise;
        expect(result).toContain('Exit Code: 0');
        expect(result).toContain('8191');
        expect(result).toContain(logPath);
        expect(existsSync(logPath)).toBe(true);
    });

    it('resolves execute() and registers the task as running when cleanup(false) fires during the 500ms startup window for persist: true', async () => {
        const proc = createMockProcess(8201, false);
        mockSpawn.mockReturnValueOnce(proc);

        let settled = false;
        const promise = manager.execute('sleep 999', undefined, true, undefined, 'main', true).then((res) => {
            settled = true;
            return res;
        });

        // Cleanup fires before BACKGROUND_DETACH_DELAY_MS elapses
        await vi.advanceTimersByTimeAsync(100);
        expect(settled).toBe(false);

        manager.cleanup(false);
        const result = await promise;
        expect(settled).toBe(true);

        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        expect(manager.getTask(taskId)?.status).toBe('running');
        expect(manager.getTask(taskId)?.persist).toBe(true);
        expect(proc.unref).toHaveBeenCalled();
        expect(processKillSpy).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('avoids disk reads in getTask() and getAllTasks() for persistent tasks while checkTask() reads fresh logs', async () => {
        const proc = createMockProcess(8211, false);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('my-server', undefined, true, undefined, 'main', true);
        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);
        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        const logFile = result.match(/Log file: (.+)/)![1]!;

        // Write new output after detach without calling notify/checkTask
        writeFileSync(logFile, 'fresh-log-line\n', 'utf8');

        expect(manager.getTask(taskId)?.output).not.toContain('fresh-log-line');
        expect(manager.getAllTasks().find(t => t.id === taskId)?.output).not.toContain('fresh-log-line');

        // checkTask() reads fresh output from disk and updates task.output
        expect(manager.checkTask(taskId)).toContain('fresh-log-line');
        expect(manager.getTask(taskId)?.output).toContain('fresh-log-line');
    });

    it('captures graceful-shutdown logs written between SIGTERM and close on killTask() for persist: true tasks', async () => {
        const proc = createMockProcess(8221, false);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('my-server', undefined, true, undefined, 'main', true);
        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);
        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        const logFile = result.match(/Log file: (.+)/)![1]!;

        writeFileSync(logFile, 'started\n', 'utf8');
        expect(manager.killTask(taskId)).toBe(`Successfully killed task '${taskId}'.`);
        expect(manager.getTask(taskId)?.status).toBe('killed');
        expect(manager.getTask(taskId)?.output).toContain('started');

        // Process writes shutdown message after SIGTERM before exiting
        writeFileSync(logFile, 'started\ngraceful shutdown complete\n', 'utf8');
        proc.emit('close', 0);

        expect(manager.getTask(taskId)?.status).toBe('killed');
        expect(manager.getTask(taskId)?.output).toContain('graceful shutdown complete');
    });

    it('honors explicit timeout on persist: true tasks and keeps timeout notice after close', async () => {
        const proc = createMockProcess(8282, false);
        mockSpawn.mockReturnValueOnce(proc);

        const promise = manager.execute('sleep 999', 2000, true, undefined, 'main', true);
        await vi.advanceTimersByTimeAsync(BACKGROUND_DETACH_DELAY_MS);
        const result = await promise;
        const taskId = result.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
        const logFile = result.match(/Log file: (.+)/)![1]!;
        writeFileSync(logFile, 'booting...\n', 'utf8');

        await vi.advanceTimersByTimeAsync(1500);
        expect(manager.getTask(taskId)?.status).toBe('timed_out');
        expect(manager.getTask(taskId)?.output).toContain('booting...');
        expect(manager.getTask(taskId)?.output).toContain('Command timed out after 2000ms.');
        expectForceKilled(8282, processKillSpy);

        // Emitting close afterward must not overwrite the in-memory timeout notice with raw log contents
        proc.emit('close', null);
        expect(manager.getTask(taskId)?.status).toBe('timed_out');
        expect(manager.getTask(taskId)?.output).toContain('Command timed out after 2000ms.');
    });

    it('readLogFileBounded preserves head/tail and UTF-8 integrity for large log files', () => {
        const logPath = path.join(tempRoot, 'daemon.log');
        writeFileSync(logPath, 'small log\n', 'utf8');
        expect(readLogFileBounded(logPath, 100)).toBe('small log\n');

        const emojis = '🚀'.repeat(40); // 160 bytes
        writeFileSync(logPath, `START_${emojis}_END`, 'utf8');
        const bounded = readLogFileBounded(logPath, 50);
        expect(bounded.isWellFormed()).toBe(true);
        expect(bounded).not.toContain('\uFFFD');
        expect(bounded.startsWith('START_')).toBe(true);
        expect(bounded.endsWith('_END')).toBe(true);
        expect(bounded).toContain('bytes omitted from middle');
    });

    it('run_shell forwards background, persist, and timeout flags to taskManager.execute', async () => {
        const bgMsg = 'Command running in background.\nTask ID: task-12345678\n(Note: stopped when this session exits; pass persist: true if it must outlive the session.)\nOutput so far:\n';
        const persistMsg = 'Command running in background.\nTask ID: task-87654321\nPID: 9999 | Persistent: yes (stays running after session exit)\nLog file: /tmp/task-87654321.log\nOutput so far:\n';
        const execSpy = vi.spyOn(taskManager, 'execute')
            .mockResolvedValueOnce(bgMsg)
            .mockResolvedValueOnce(persistMsg)
            .mockResolvedValueOnce(persistMsg)
            .mockResolvedValueOnce('Exit Code: 0\nOutput:\nhi');
        try {
            const bgRes = await runShellTool.handler({ command: 'sleep 10', background: true }, undefined);
            expect(execSpy).toHaveBeenNthCalledWith(1, 'sleep 10', undefined, true, expect.any(String), 'main', false);
            expect(bgRes.status).toBe('success');
            expect(bgRes.metadata).toBeUndefined();

            const persistOnlyRes = await runShellTool.handler({ command: 'pypiserver run', persist: true }, undefined);
            expect(execSpy).toHaveBeenNthCalledWith(2, 'pypiserver run', undefined, true, expect.any(String), 'main', true);
            expect(persistOnlyRes.status).toBe('success');
            expect(persistOnlyRes.metadata).toBeUndefined();

            await runShellTool.handler({ command: 'sleep 10', background: true, persist: true, timeout: 5000 }, undefined);
            expect(execSpy).toHaveBeenNthCalledWith(3, 'sleep 10', 5000, true, expect.any(String), 'main', true);

            await runShellTool.handler({ command: 'echo hi' }, undefined);
            expect(execSpy).toHaveBeenNthCalledWith(4, 'echo hi', FOREGROUND_TIMEOUT_MS, false, expect.any(String), 'main', false);
        } finally {
            execSpy.mockRestore();
        }

        const props = runShellTool.parameters.properties as Record<string, { description: string }>;
        for (const text of [runShellTool.description, props.persist?.description ?? '']) {
            expect(text).toMatch(/do not append\s+`&`,\s+`nohup`,\s+or\s+`setsid`/i);
        }
    });
});
