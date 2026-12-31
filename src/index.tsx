#!/usr/bin/env node
import React, { useSyncExternalStore } from 'react';
import { render, Box, Text, useInput } from 'ink';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { isConfigured, loadConfig, saveConfig, validateToolOutputLimit } from './config.js';
import { migrateLayout } from './state/paths.js';
import { APP_NAME, APP_VERSION } from './constants/defaults.js';
import { SetupWizard } from './components/SetupWizard.js';
import { App } from './components/App.js';
import { SessionProvider } from "./state/SessionProvider.js";
import { UIProvider, exitHintStore } from "./state/UIProvider.js";
import { OpenAIProvider } from './providers/openai.js';
import { listProviders, registerProvider, getProvider } from './providers/registry.js';
import { initializeModelCache, syncModelsInBackground } from './helpers/modelsSync.js';
import { captureStartupEnv } from './helpers/startupEnv.js';
import { setupTools } from './tools/setup.js';
import { toolRegistry } from './tools/registry.js';
import { taskManager } from './tools/shell/ShellTaskManager.js';
import { flushUsage, flushUsageSync } from './state/usageStore.js';
import {
    COLORS,
    setThemePreference,
    themeStore,
} from './constants/theme.js';

export const ENTER_ALT_SCREEN = '\x1b[?1049h';
export const LEAVE_ALT_SCREEN = '\x1b[?1049l';

export function formatCliUsage(): string {
    return [
        `${APP_NAME} v${APP_VERSION}`,
        '',
        'Usage:',
        '  cuasoh [options]',
        '  cuasoh --headless [options] <prompt>',
        '',
        'Interactive Options:',
        '  --session <id>       Resume a specific session by ID',
        '  --setup, --wizard    Run the initial setup wizard',
        '',
        'Headless Options:',
        '  --headless           Run in non-interactive headless mode',
        '  -p, --prompt <text>  Run a single headless prompt (implies --headless)',
        '  --headless --help    Show all headless mode options',
        '',
        'General Options:',
        '  -v, --version        Show version number',
        '  -h, --help           Show this help message',
    ].join('\n');
}

export function hasHeadlessFlag(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '--') {
            return false;
        }
        if (arg === '--session') {
            i++;
            continue;
        }
        if (
            arg === '--headless' ||
            arg === '--print' ||
            arg === '-p' ||
            arg === '--prompt' ||
            arg.startsWith('--prompt=')
        ) {
            return true;
        }
    }
    return false;
}

function hasTopLevelFlag(args: string[], targets: readonly string[]): boolean {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '--') {
            return false;
        }
        if (arg === '--session') {
            i++;
            continue;
        }
        if (targets.includes(arg)) {
            return true;
        }
    }
    return false;
}

export function hasHelpFlag(args: string[]): boolean {
    return hasTopLevelFlag(args, ['--help', '-h']);
}

export function hasVersionFlag(args: string[]): boolean {
    return hasTopLevelFlag(args, ['--version', '-v']);
}

export interface TuiShutdownDeps {
    stdout?: { write: (chunk: string) => unknown } | undefined;
    stderr?: { write: (chunk: string) => unknown } | undefined;
    cleanupShellTasks?: (() => void) | undefined;
    flushUsage?: (() => Promise<void>) | undefined;
    flushUsageSync?: (() => void) | undefined;
    unmount?: (() => void) | undefined;
    exit?: ((code: number) => void) | undefined;
    flushTimeoutMs?: number | undefined;
}

export interface TuiShutdownController {
    leaveAltScreen: () => void;
    cleanupSync: () => void;
    shutdown: (exitCode: number, error?: unknown) => Promise<void>;
    setUnmount: (fn: () => void) => void;
}

/**
 * Coordinates idempotent TUI teardown across normal exit, `/exit`, double Ctrl+C,
 * `SIGTERM`, `uncaughtException`, and `unhandledRejection`.
 * Guarantees the alternate screen buffer is restored at most once and before
 * printing any crash diagnostics to stderr.
 */
export function createTuiShutdownController(deps: TuiShutdownDeps = {}): TuiShutdownController {
    const stdout = deps.stdout ?? process.stdout;
    const stderr = deps.stderr ?? process.stderr;
    const cleanupShellTasks = deps.cleanupShellTasks ?? (() => taskManager.cleanup());
    const flushAsync = deps.flushUsage ?? flushUsage;
    const flushSync = deps.flushUsageSync ?? flushUsageSync;
    const exit = deps.exit ?? ((code: number) => process.exit(code));
    const flushTimeoutMs = deps.flushTimeoutMs ?? 1000;

    let unmountFn = deps.unmount;
    let altScreenLeft = false;
    let shuttingDown = false;

    const leaveAltScreen = () => {
        if (altScreenLeft) return;
        altScreenLeft = true;
        try {
            stdout.write(LEAVE_ALT_SCREEN);
        } catch {
            // Best-effort during exit
        }
    };

    const cleanupSync = () => {
        leaveAltScreen();
        try {
            cleanupShellTasks();
        } catch {
            // Best-effort during exit
        }
        try {
            flushSync();
        } catch {
            // Best-effort during exit
        }
    };

    const shutdown = async (exitCode: number, error?: unknown): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;

        try {
            unmountFn?.();
        } catch {
            // Ignore unmount errors during crash teardown
        }

        // Restore the main screen buffer before printing error output so crash details remain visible.
        leaveAltScreen();

        if (error !== undefined) {
            const text = error instanceof Error ? (error.stack || error.message) : String(error);
            try {
                stderr.write(`${text}\n`);
            } catch {
                // Best-effort
            }
        }

        try {
            cleanupShellTasks();
        } catch {
            // Best-effort
        }

        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                flushAsync().catch(() => {}),
                new Promise<void>((resolve) => {
                    timeoutId = setTimeout(resolve, flushTimeoutMs);
                    timeoutId.unref?.();
                }),
            ]);
        } finally {
            if (timeoutId !== undefined) clearTimeout(timeoutId);
        }

        try {
            flushSync();
        } catch {
            // Best-effort
        }

        exit(exitCode);
    };

    return {
        leaveAltScreen,
        cleanupSync,
        shutdown,
        setUnmount: (fn: () => void) => {
            unmountFn = fn;
        },
    };
}

interface RootProps {
    onExit?: (() => void) | undefined;
}

function Root({ onExit }: RootProps) {
    useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot, themeStore.getSnapshot);
    const [config, setConfig] = React.useState<Awaited<ReturnType<typeof loadConfig>> | null>(null);
    const [configured, setConfigured] = React.useState(false);
    const [loading, setLoading] = React.useState(true);

    React.useEffect(() => {
        let cancelled = false;
        (async () => {
            // 0. Move any pre-restructure data into core/ and sessions/ before checking/loading config.
            await migrateLayout().catch(() => {});

            // Start git/ecosystem capture in parallel with config loading.
            const envPromise = captureStartupEnv();

            const hasConfig = await isConfigured();
            const c = await loadConfig();
            if (c?.providers) {
                const knownProviders = new Set(listProviders().map(p => p.name));
                for (const providerName of Object.keys(c.providers)) {
                    if (!knownProviders.has(providerName)) {
                        const newProvider = new OpenAIProvider();
                        newProvider.name = providerName;
                        newProvider.displayName = providerName;
                        registerProvider(providerName, newProvider);
                    }
                }
            }
            // Self-heal: config pointing at an unknown/deleted provider would
            // crash every consumer of getProvider() at startup.
            if (c?.activeProvider) {
                try {
                    getProvider(c.activeProvider);
                } catch {
                    const candidates = Object.keys(c.providers ?? {}).filter(n => {
                        try { getProvider(n); return true; } catch { return false; }
                    });
                    c.activeProvider = candidates[0] ?? '';
                    c.model = '';
                    if (hasConfig) {
                        await saveConfig(c);
                    }
                }
            } else if (hasConfig && c && !c.activeProvider) {
                const candidates = Object.keys(c.providers ?? {}).filter(n => {
                    try { getProvider(n); return true; } catch { return false; }
                });
                if (candidates[0]) {
                    c.activeProvider = candidates[0];
                    c.model = '';
                    await saveConfig(c);
                }
            }
            // Await the already-started startup env probe before rendering the welcome card.
            await envPromise;
            if (c?.settings?.toolOutputLimit) {
                const validated = validateToolOutputLimit(c.settings.toolOutputLimit);
                if (validated) {
                    toolRegistry.setGlobalPolicy({ maxChars: validated });
                }
            }
            if (cancelled) return;
            if (c?.settings?.theme) {
                setThemePreference(c.settings.theme);
            }
            setConfigured(hasConfig);
            setConfig(c);
            setLoading(false);
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    // Defer parsing the 5MB models-dev.json cache until after the first UI paint.
    React.useEffect(() => {
        if (loading) return;
        const timer = setTimeout(() => {
            initializeModelCache().then(() => syncModelsInBackground()).catch(() => {});
        }, 50);
        return () => clearTimeout(timer);
    }, [loading]);

    const handleSetupComplete = async (newConfig: Awaited<ReturnType<typeof loadConfig>>) => {
        await saveConfig(newConfig);
        if (newConfig?.settings?.toolOutputLimit) {
            const validated = validateToolOutputLimit(newConfig.settings.toolOutputLimit);
            if (validated) {
                toolRegistry.setGlobalPolicy({ maxChars: validated });
            }
        }
        setConfigured(true);
        setConfig(newConfig);
    };

    if (loading) {
        return (
            <Box flexDirection="column" paddingX={1}>
                <Text color={COLORS.focus}>Preheating Cuasoh…</Text>
            </Box>
        );
    }

    const forceSetup = process.argv.includes('--setup') || process.argv.includes('--wizard');

    if (!config || !configured || !config.activeProvider || forceSetup) {
        return (
            <SetupWizard
                existingConfig={config}
                onComplete={handleSetupComplete}
                onCancel={() => {
                    if (onExit) onExit();
                    else process.exit(0);
                }}
            />
        );
    }

    const getSessionIdFromArgs = () => {
        const sessionArg = process.argv.find(arg => arg.startsWith('--session'));
        if (sessionArg) {
            if (sessionArg.includes('=')) {
                return sessionArg.split('=')[1]?.trim();
            }
            const index = process.argv.indexOf('--session');
            if (index !== -1 && index + 1 < process.argv.length) {
                return process.argv[index + 1]?.trim();
            }
        }
        return undefined;
    };

    return (
        <SessionProvider initialSessionId={getSessionIdFromArgs()}>
            <UIProvider>
                <App initialConfig={config} onExit={onExit} />
            </UIProvider>
        </SessionProvider>
    );
}

/**
 * Two Ctrl+C presses within this window quit the app. A single Ctrl+C is
 * swallowed (see `exitOnCtrlC: false` below) and just arms the hint, so an
 * accidental double-tap of the terminal's interrupt key doesn't lose the
 * session — you have to mean it.
 */
const DOUBLE_CTRL_C_WINDOW_MS = 1500;

interface CtrlCExitGuardProps {
    onExit: () => void;
}

/**
 * Rendered as a sibling of Root so the interceptor is mounted across every
 * state (loading, setup wizard, chat). It renders nothing itself — the hint
 * is pushed into the status bar, so nothing here disturbs Root's layout.
 */
function CtrlCExitGuard({ onExit }: CtrlCExitGuardProps) {
    const lastCtrlCRef = React.useRef<number>(0);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    React.useEffect(() => () => clearTimeout(timerRef.current), []);

    useInput((input, key) => {
        if (!key.ctrl || (input !== 'c' && input !== '\u0003')) return;
        if (Date.now() - lastCtrlCRef.current < DOUBLE_CTRL_C_WINDOW_MS) {
            onExit();
            return;
        }
        lastCtrlCRef.current = Date.now();
        exitHintStore.set('Press Ctrl+C again to exit.');
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => exitHintStore.set(null), DOUBLE_CTRL_C_WINDOW_MS);
    });

    return null;
}

function startTui() {
    // Register all built-in tools before anything runs
    setupTools();

    process.stdout.write(ENTER_ALT_SCREEN);

    const controller = createTuiShutdownController();
    process.on('exit', controller.cleanupSync);
    process.on('SIGTERM', () => {
        void controller.shutdown(143);
    });
    process.on('uncaughtException', (err) => {
        void controller.shutdown(1, err);
    });
    process.on('unhandledRejection', (reason) => {
        void controller.shutdown(1, reason);
    });

    const triggerCleanExit = () => {
        void controller.shutdown(0);
    };

    const instance = render(
        <>
            <CtrlCExitGuard onExit={triggerCleanExit} />
            <Root onExit={triggerCleanExit} />
        </>,
        {
            patchConsole: true,
            kittyKeyboard: { mode: 'auto' },
            exitOnCtrlC: false
        }
    );
    controller.setUnmount(() => instance.unmount());
}

function isDirectExecution(): boolean {
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return pathToFileURL(fs.realpathSync(entry)).href === import.meta.url;
    } catch {
        return pathToFileURL(path.resolve(entry)).href === import.meta.url;
    }
}

if (isDirectExecution()) {
    const cliArgs = process.argv.slice(2);

    if (hasHeadlessFlag(cliArgs)) {
        (globalThis as Record<string, unknown>).__CUASOH_VIA_INDEX__ = true;
        import('./headless/cli.js')
            .then(({ runHeadlessCli }) => runHeadlessCli(cliArgs))
            .then((code) => {
                process.exitCode = code;
            })
            .catch((err) => {
                console.error(err);
                process.exitCode = 1;
            });
    } else if (hasHelpFlag(cliArgs)) {
        process.stdout.write(`${formatCliUsage()}\n`);
        process.exitCode = 0;
    } else if (hasVersionFlag(cliArgs)) {
        process.stdout.write(`${APP_VERSION}\n`);
        process.exitCode = 0;
    } else {
        startTui();
    }
}
