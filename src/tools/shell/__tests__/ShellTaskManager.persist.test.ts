import { describe, it, expect } from 'vitest';
import { execFile } from 'child_process';
import { createRequire } from 'module';
import { promisify } from 'util';
import { existsSync, readFileSync, unlinkSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ShellTaskManager } from '../ShellTaskManager.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const tsxCli = path.join(path.dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');

function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function forceKillProcessTree(pid: number): void {
    try {
        if (process.platform === 'win32') {
            process.kill(pid, 'SIGKILL');
        } else {
            process.kill(-pid, 'SIGKILL');
        }
    } catch {
        try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000, intervalMs = 50): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return true;
        await new Promise((r) => setTimeout(r, intervalMs));
    }
    return predicate();
}

describe('ShellTaskManager persist: true real process integration', () => {
    it('keeps a real persist: true daemon alive across killTasksByOwner and cleanup, while killing non-persistent tasks', async () => {
        const manager = new ShellTaskManager();
        let persistPid: number | undefined;
        let persistLogFile: string | undefined;

        try {
            const daemonCmd = `node -e "console.log('DAEMON_READY'); setInterval(() => console.log('TICK'), 150);"`;
            const persistOut = await manager.execute(daemonCmd, undefined, true, undefined, 'main', true);
            const persistId = persistOut.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;
            persistPid = Number(persistOut.match(/PID: (\d+)/)![1]!);
            persistLogFile = persistOut.match(/Log file: (.+)/)![1]!;

            const bgOut = await manager.execute(`node -e "setInterval(() => {}, 1000);"`, undefined, true, undefined, 'main', false);
            const bgId = bgOut.match(/Task ID: (task-[0-9a-f]{8})/)![1]!;

            expect(await waitUntil(() => manager.checkTask(persistId).includes('DAEMON_READY'))).toBe(true);
            expect(isProcessAlive(persistPid)).toBe(true);

            // Simulate HeadlessRunner.dispose(): abort owner tasks + cleanup
            expect(manager.killTasksByOwner('main')).toBe(1);
            manager.cleanup();

            expect(manager.getTask(bgId)?.status).toBe('killed');
            expect(manager.getTask(persistId)?.status).toBe('running');
            expect(isProcessAlive(persistPid)).toBe(true);

            // Confirm daemon keeps writing to its log file (no SIGPIPE)
            const beforeLen = readFileSync(persistLogFile, 'utf8').length;
            expect(await waitUntil(() => readFileSync(persistLogFile!, 'utf8').length > beforeLen, 2000)).toBe(true);

            // Explicit killTask still stops the persistent daemon
            expect(manager.killTask(persistId)).toBe(`Successfully killed task '${persistId}'.`);
            expect(await waitUntil(() => !isProcessAlive(persistPid!), 3000)).toBe(true);
        } finally {
            manager.dispose();
            if (persistPid !== undefined && isProcessAlive(persistPid)) {
                forceKillProcessTree(persistPid);
            }
            if (persistLogFile && existsSync(persistLogFile)) {
                try { unlinkSync(persistLogFile); } catch { /* ignore */ }
            }
        }
    }, 15_000);

    it('lets the parent Node process exit cleanly while the persist: true daemon keeps running and logging', async () => {
        const managerUrl = path.join(repoRoot, 'src', 'tools', 'shell', 'ShellTaskManager.ts');
        const launcherScript = `
            import { ShellTaskManager } from ${JSON.stringify(managerUrl)};
            (async () => {
                const mgr = new ShellTaskManager();
                const out = await mgr.execute(
                    'node -e "console.log(\\'BOOTED\\'); setInterval(() => console.log(\\'ALIVE\\'), 120);"',
                    undefined,
                    true,
                    undefined,
                    'main',
                    true
                );
                const pid = Number(out.match(/PID: (\\d+)/)[1]);
                const logFile = out.match(/Log file: (.+)/)[1];
                mgr.killTasksByOwner('main');
                mgr.dispose();
                console.log(JSON.stringify({ pid, logFile }));
            })();
        `;

        let daemonPid: number | undefined;
        let logFile: string | undefined;

        try {
            // Note: NO process.exit() in launcherScript — proves the event loop drains cleanly.
            const { stdout } = await execFileAsync(process.execPath, [tsxCli, '-e', launcherScript], {
                cwd: repoRoot,
                timeout: 10_000,
            });
            const parsed = JSON.parse(stdout.trim().split('\n').pop()!) as { pid: number; logFile: string };
            daemonPid = parsed.pid;
            logFile = parsed.logFile;

            // Parent launcher has completely exited; daemon must still be alive and writing without SIGPIPE
            expect(isProcessAlive(daemonPid)).toBe(true);
            const lenAfterExit = existsSync(logFile) ? readFileSync(logFile, 'utf8').length : 0;
            expect(await waitUntil(() => {
                if (!existsSync(logFile!)) return false;
                const text = readFileSync(logFile!, 'utf8');
                return text.includes('ALIVE') && text.length > lenAfterExit;
            }, 3000)).toBe(true);
            expect(isProcessAlive(daemonPid)).toBe(true);
        } finally {
            if (daemonPid !== undefined && isProcessAlive(daemonPid)) {
                forceKillProcessTree(daemonPid);
            }
            if (logFile && existsSync(logFile)) {
                try { unlinkSync(logFile); } catch { /* ignore */ }
            }
        }
    }, 20_000);
});
