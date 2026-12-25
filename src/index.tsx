#!/usr/bin/env node
import React from 'react';
import { render, Box, Text, useInput } from 'ink';
import * as fs from 'fs';
import { loadConfig, saveConfig, validateToolOutputLimit } from './config.js';
import { getConfigFile, migrateLayout } from './state/paths.js';
import { SetupWizard } from './components/SetupWizard.js';
import { App } from './components/App.js';
import { SessionProvider } from "./state/SessionProvider.js"
import { UIProvider, exitHintStore } from "./state/UIProvider.js"
import { OpenAIProvider } from './providers/openai.js';
import { listProviders, registerProvider, getProvider } from './providers/registry.js';
import { initializeModelCache, syncModelsInBackground } from './helpers/modelsSync.js';
import { captureStartupEnv } from './helpers/startupEnv.js';
import { setupTools } from './tools/setup.js';
import { toolRegistry } from './tools/registry.js';
import { flushUsage } from './state/usageStore.js';

const CONFIG_FILE = getConfigFile();

function isConfiguredSync(): boolean {
    try {
        fs.accessSync(CONFIG_FILE);
        return true;
    } catch {
        return false;
    }
}

function Root() {
    const [config, setConfig] = React.useState<Awaited<ReturnType<typeof loadConfig>> | null>(null);
    const [loading, setLoading] = React.useState(true);

    React.useEffect(() => {
        // 0. Move any pre-restructure data into core/ and sessions/ (idempotent).
        migrateLayout().catch(() => {});

        // Start git/ecosystem capture in parallel with config loading.
        const envPromise = captureStartupEnv();

        loadConfig().then(async (c) => {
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
                    c.activeProvider = candidates[0] ?? 'ollama';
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
            setConfig(c);
            setLoading(false);
        });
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
        setConfig(newConfig);
    };

    if (loading) {
        return (
            <Box flexDirection="column" paddingX={1}>
                <Text color="cyan">Loading...</Text>
            </Box>
        );
    }

    const forceSetup = process.argv.includes('--setup') || process.argv.includes('--wizard');

    if (!config || !isConfiguredSync() || forceSetup) {
        return <SetupWizard existingConfig={config} onComplete={handleSetupComplete} onCancel={() => process.exit(0)} />;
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
                <App initialConfig={config} />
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

/**
 * Rendered as a sibling of Root so the interceptor is mounted across every
 * state (loading, setup wizard, chat). It renders nothing itself — the hint
 * is pushed into the status bar, so nothing here disturbs Root's layout.
 */
function CtrlCExitGuard() {
    const lastCtrlCRef = React.useRef<number>(0);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    React.useEffect(() => () => clearTimeout(timerRef.current), []);

    useInput((input, key) => {
        if (!key.ctrl || (input !== 'c' && input !== '\u0003')) return;
        if (Date.now() - lastCtrlCRef.current < DOUBLE_CTRL_C_WINDOW_MS) {
            void flushUsage().finally(() => process.exit(0));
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

    const enterAltScreenCommand = '\x1b[?1049h';
    const leaveAltScreenCommand = '\x1b[?1049l';
    process.stdout.write(enterAltScreenCommand);
    process.on('exit', () => {
        process.stdout.write(leaveAltScreenCommand);
    });

    render(<><CtrlCExitGuard /><Root /></>, {
        patchConsole: true,
        kittyKeyboard: { mode: 'auto' },
        exitOnCtrlC: false
    });
}

const cliArgs = process.argv.slice(2);

function hasHeadlessFlag(args: string[]): boolean {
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

if (hasHeadlessFlag(cliArgs)) {
    (globalThis as Record<string, unknown>).__LITE_CODE_VIA_INDEX__ = true;
    import('./headless/cli.js')
        .then(({ runHeadlessCli }) => runHeadlessCli(cliArgs))
        .then((code) => {
            process.exitCode = code;
        })
        .catch((err) => {
            console.error(err);
            process.exitCode = 1;
        });
} else {
    startTui();
}
