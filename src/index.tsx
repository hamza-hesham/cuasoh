#!/usr/bin/env node
import React from 'react';
import { render, Box, Text } from 'ink';
import * as fs from 'fs';
import { loadConfig, saveConfig, validateToolOutputLimit } from './config.js';
import { getConfigFile, migrateLayout } from './state/paths.js';
import { SetupWizard } from './components/SetupWizard.js';
import { App } from './components/App.js';
import { SessionProvider } from "./state/SessionProvider.js"
import { UIProvider } from "./state/UIProvider.js"
import { OpenAIProvider } from './providers/openai.js';
import { listProviders, registerProvider, getProvider } from './providers/registry.js';
import { initializeModelCache, syncModelsInBackground } from './helpers/modelsSync.js';
import { captureStartupEnv } from './helpers/startupEnv.js';
import { setupTools } from './tools/setup.js';
import { toolRegistry } from './tools/registry.js';

// Register all built-in tools before anything runs
setupTools();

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

        // 1. Instant local disk cache load
        initializeModelCache().then(() => {
            // 2. Fire-and-forget background sync (never blocks rendering)
            syncModelsInBackground();
        });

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
            // Capture startup env asynchronously before rendering the app.
            await captureStartupEnv();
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

    if (!config || !isConfiguredSync()) {
        return <SetupWizard existingConfig={config} onComplete={handleSetupComplete} />;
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

const enterAltScreenCommand = '\x1b[?1049h';
const leaveAltScreenCommand = '\x1b[?1049l';
process.stdout.write(enterAltScreenCommand);
process.on('exit', () => {
    process.stdout.write(leaveAltScreenCommand);
});

render(<Root />, {
    patchConsole: true,
    kittyKeyboard: { mode: 'auto' }
});
