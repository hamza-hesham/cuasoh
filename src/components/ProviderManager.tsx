import React, { useEffect, useState, useRef } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { AddProviderWizard } from './AddProviderWizard.js';
import { useProviderManager, type ManagedProvider } from '../hooks/useProviderManager.js';
import type { ModelInfo } from '../providers/types.js';

interface ProviderManagerProps {
    activeProvider: string;
    activeModel: string;
    initialConfig: any;
    onConfigChange: (config: any) => void;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

interface ActivationState {
    provider: ManagedProvider;
    models: ModelInfo[];
    index: number;
    fetchFailed?: boolean;
}

interface ActivationErrorState {
    provider: ManagedProvider;
    message: string;
}

export function ProviderManager({
    activeProvider,
    activeModel,
    initialConfig,
    onConfigChange,
    onClose,
    terminalHeight,
    terminalWidth,
}: ProviderManagerProps) {
    const {
        providers,
        selectedIndex,
        setSelectedIndex,
        editingProvider,
        setEditingProvider,
        testingProvider,
        testResult,
        clearTestResult,
        deleteConfirm,
        setDeleteConfirm,
        showAddProvider,
        setShowAddProvider,
        updateProviderConfig,
        deleteProvider,
        setActiveProvider,
        testProvider,
        addCustomProvider,
    } = useProviderManager({
        activeProvider,
        activeModel,
        initialConfig,
        onConfigChange,
    });

    const { stdout } = useStdout();
    const termHeight = stdout.rows ?? terminalHeight;
    const termWidth = stdout.columns ?? terminalWidth;
    const scrollRef = useRef<ScrollViewRef>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const [activation, setActivation] = useState<ActivationState | null>(null);
    const [activationLoading, setActivationLoading] = useState<string | null>(null);
    const [activationError, setActivationError] = useState<ActivationErrorState | null>(null);

    // Re-measure on terminal resize (Ink doesn't propagate resize to ScrollView automatically)
    useEffect(() => {
        const onResize = () => scrollRef.current?.remeasure();
        process.stdout.on('resize', onResize);
        return () => { process.stdout.off('resize', onResize); };
    }, []);

    // Keep the selected provider in view when selection changes
    useEffect(() => {
        const ref = scrollRef.current;
        if (!ref) return;
        const pos = ref.getItemPosition(selectedIndex);
        if (!pos) return;
        const vh = ref.getViewportHeight();
        const current = ref.getScrollOffset();
        if (pos.top < current) {
            ref.scrollTo(pos.top);
        } else if (pos.top + pos.height > current + vh) {
            ref.scrollTo(pos.top + pos.height - vh);
        }
    }, [selectedIndex, providers.length]);

    // Handle keyboard input
    useInput((input, key) => {
        if (editingProvider || showAddProvider) return; // Sub-views handle their own input
        if (deleteConfirm) {
            if (input === 'y' || input === 'Y') {
                deleteProvider(deleteConfirm);
            } else if (input === 'n' || input === 'N' || key.escape) {
                setDeleteConfirm(null);
            }
            return;
        }
        if (testResult) {
            // Any key dismisses test result
            clearTestResult();
            return;
        }
        if (activationError) {
            if (key.return) {
                const name = activationError.provider.name;
                setActivationError(null);
                void setActiveProvider(name);
            } else if (key.escape) {
                setActivationError(null);
            }
            return;
        }
        if (activation) {
            if (key.upArrow && activation.index > 0) {
                setActivation({ ...activation, index: activation.index - 1 });
            } else if (key.downArrow && activation.index < activation.models.length - 1) {
                setActivation({ ...activation, index: activation.index + 1 });
            } else if (key.return) {
                const m = activation.models[activation.index];
                if (m) {
                    const name = activation.provider.name;
                    setActivation(null);
                    void setActiveProvider(name, m.name);
                }
            } else if (key.escape) {
                setActivation(null);
            }
            return;
        }
        if (activationLoading) {
            // Fetch in progress — swallow keys until the picker opens
            return;
        }
        if (input === 'n') {
            setShowAddProvider(true);
            return;
        }

        if (key.upArrow && selectedIndex > 0) {
            setSelectedIndex(selectedIndex - 1);
        }
        if (key.downArrow && selectedIndex < providers.length - 1) {
            setSelectedIndex(selectedIndex + 1);
        }
        if (key.return && providers[selectedIndex]) {
            setEditingProvider(providers[selectedIndex].name);
        }
        if (key.escape) {
            onClose();
        }
        // Hotkeys - use input for character keys
        if (input === 't' && providers[selectedIndex]) {
            testProvider(providers[selectedIndex].name);
        }
        if (input === 'a' && providers[selectedIndex]) {
            void startActivation(providers[selectedIndex]);
        }
        if (input === 'd' && providers[selectedIndex] && !providers[selectedIndex].isBuiltIn) {
            setDeleteConfirm(providers[selectedIndex].name);
        }
        if (input === 'e' && providers[selectedIndex]) {
            setEditingProvider(providers[selectedIndex].name);
        }
    });

    const startActivation = async (provider: ManagedProvider) => {
        setActivationLoading(provider.name);
        setActivationError(null);
        try {
            let models: ModelInfo[] = [];
            let fetchError: string | null = null;
            try {
                const { getProvider } = await import('../providers/registry.js');
                models = await getProvider(provider.name).listModels(provider.config);
            } catch (err: any) {
                fetchError = err?.message || String(err);
            }
            if (models.length === 0 && provider.config.customModels) {
                models = provider.config.customModels
                    .split(',')
                    .map(m => m.trim())
                    .filter(Boolean)
                    .map(name => ({ name }));
            }
            // Duplicate ids break React keys and make rows vanish
            const seen = new Set<string>();
            models = models.filter(m => m.name && !seen.has(m.name) && seen.add(m.name));
            if (models.length === 0) {
                // Surface the failure instead of silently activating
                setActivationError({
                    provider,
                    message: fetchError ?? 'The endpoint returned no models and no custom models are configured.',
                });
                return;
            }
            setActivation({ provider, models, index: 0, fetchFailed: !!fetchError });
        } finally {
            setActivationLoading(null);
        }
    };

    // Render add-provider wizard as a separate full-viewport view
    if (showAddProvider) {
        return (
            <AddProviderWizard
                existingConfig={initialConfig}
                terminalHeight={termHeight}
                terminalWidth={termWidth}
                onComplete={async (_newConfig, result) => {
                    setShowAddProvider(false);
                    await addCustomProvider({
                        name: result.providerName,
                        displayName: result.displayName,
                        baseUrl: result.baseUrl,
                        ...(result.apiKey ? { apiKey: result.apiKey } : {}),
                        ...(result.modelName ? { modelName: result.modelName } : {}),
                    });
                }}
                onCancel={() => setShowAddProvider(false)}
            />
        );
    }

    // Render provider edit as a separate full-viewport view
    if (editingProvider) {
        const editingP = providers.find(p => p.name === editingProvider);
        if (!editingP) return null;
        return (
            <ProviderConfigView
                provider={editingP}
                onDone={async (cfg) => {
                    await updateProviderConfig(editingProvider, cfg);
                    setEditingProvider(null);
                }}
                onClose={() => setEditingProvider(null)}
                terminalHeight={termHeight}
                terminalWidth={termWidth}
            />
        );
    }

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    // Render activation fetch state — manager sub-view style, but fluid height
    if (activationLoading) {
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor="cyan" paddingX={2} paddingY={1}>
                <Text bold color="cyan">Activate: {activationLoading}</Text>
                <Text color="yellow">Fetching models...</Text>
            </Box>
        );
    }

    // Render activation fetch failure — explicit, with opt-in activation
    if (activationError) {
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor="red" paddingX={2} paddingY={1}>
                <Text bold color="red">Failed to fetch models from "{activationError.provider.displayName}"</Text>
                <Text color="gray">{activationError.message}</Text>
                <Text> </Text>
                <Text color="gray"><Text bold color="green">Enter</Text> activate anyway (model unchanged) · <Text bold color="red">Esc</Text> cancel</Text>
            </Box>
        );
    }

    // Render activation model picker
    if (activation) {
        const visibleCount = Math.max(5, termHeight - 10);
        const maxModelWidth = Math.max(16, termWidth - 12);
        const modelLabel = (m: ModelInfo) => {
            const s = m.displayName || m.name;
            return s.length > maxModelWidth ? s.slice(0, maxModelWidth - 1) + '…' : s;
        };
        let startIndex = 0;
        if (activation.models.length > visibleCount) {
            startIndex = activation.index - Math.floor(visibleCount / 2);
            if (startIndex < 0) startIndex = 0;
            if (startIndex > activation.models.length - visibleCount) startIndex = activation.models.length - visibleCount;
        }
        const visible = activation.models.slice(startIndex, startIndex + visibleCount);
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor="cyan" paddingX={2} paddingY={1}>
                <Text bold color="cyan">Select a model for {activation.provider.displayName}:</Text>
                {activation.fetchFailed && (
                    <Text color="yellow">Endpoint unreachable — showing configured models.</Text>
                )}
                <Box flexDirection="column" paddingY={1}>
                    {visible.map((m, idx) => {
                        const actual = startIndex + idx;
                        return (
                            <Text key={`${actual}-${m.name}`} color={actual === activation.index ? 'green' : 'gray'} bold={actual === activation.index}>
                                {actual === activation.index ? '> ' : '  '}{modelLabel(m)}
                            </Text>
                        );
                    })}
                </Box>
                <Text color="gray">Up/down + Enter to activate ({activation.index + 1}/{activation.models.length}). Esc to cancel.</Text>
            </Box>
        );
    }

    // Render test result modal
    if (testResult) {
        return (
            <Box flexDirection="column" width={termWidth - 4} height={termHeight - 4} paddingX={2} paddingY={2} borderStyle="single" borderLeft={false} borderRight={false} borderColor={testResult.success ? 'green' : 'red'}>
                <Text bold color={testResult.success ? 'green' : 'red'}>
                    {testResult.success ? 'Connection Successful' : 'Connection Failed'}
                </Text>
                <Text>{testResult.message}</Text>
                {testResult.models && testResult.models.length > 0 && (
                    <Box flexDirection="column">
                        <Text bold>Models:</Text>
                        {(() => {
                            const maxModelWidth = Math.max(16, termWidth - 16);
                            return testResult.models.slice(0, 10).map((m, idx) => {
                                const s = m.displayName || m.name;
                                const label = s.length > maxModelWidth ? s.slice(0, maxModelWidth - 1) + '…' : s;
                                return (
                                    <Text key={`${idx}-${m.name}`} color="gray">  - {label}</Text>
                                );
                            });
                        })()}
                        {testResult.models.length > 10 && <Text color="gray">  ... and {testResult.models.length - 10} more</Text>}
                    </Box>
                )}
                <Text color="gray">Press any key to dismiss</Text>
            </Box>
        );
    }

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor="cyan" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color="cyan">Provider Manager ({providers.length})</Text>
                <Box>
                    {canScrollUp && <Text color="yellow">↑ </Text>}
                    {canScrollDown && <Text color="yellow">↓ </Text>}
                </Box>
            </Box>

            <Box flexDirection="column" overflow="hidden" height={Math.max(5, termHeight - 12)}>
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={(h) => setContentHeight(h)}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {providers.length === 0 ? (
                        <Text color="yellow">No providers found.</Text>
                    ) : (
                        providers.map((p, idx) => {
                            const isSelected = idx === selectedIndex;
                            const testing = testingProvider === p.name;
                            const editing = editingProvider === p.name;

                            const nameColWidth = Math.min(28, Math.max(12, termWidth - 26));
                            const maxDetailWidth = Math.max(20, termWidth - 8);
                            const clip = (s: string) => s.length > maxDetailWidth ? s.slice(0, maxDetailWidth - 3) + '...' : s;

                            return (
                                <Box key={p.name} flexDirection="column">
                                    <Box flexDirection="row">
                                        <Text color={isSelected ? 'green' : 'gray'}>{isSelected ? '> ' : '  '}</Text>
                                        <Box width={nameColWidth}>
                                            <Text bold={isSelected || p.isActive} color={isSelected || p.isActive ? 'green' : 'white'}>
                                                {p.displayName.length > nameColWidth ? p.displayName.slice(0, nameColWidth - 1) + '…' : p.displayName}
                                            </Text>
                                        </Box>
                                        <Text bold={p.isActive} color={testing ? 'cyan' : editing ? 'yellow' : p.isActive ? 'green' : 'gray'}>
                                            {testing ? 'testing…' : editing ? 'editing' : p.isActive ? '● active' : p.isConfigured ? 'configured' : 'not configured'}
                                        </Text>
                                        {testing && <Text color="cyan"> ⋯</Text>}
                                    </Box>
                                    {isSelected && (
                                        <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
                                            {(!p.isBuiltIn || p.name !== p.displayName) && (
                                                <Text color="gray">{clip(`${p.isBuiltIn ? 'built-in' : 'custom'} · ${p.name}`)}</Text>
                                            )}
                                            {p.config.baseUrl && <Text color="gray">{clip(p.config.baseUrl)}</Text>}
                                            {(p.config.apiKey || p.builtInConfig?.apiKey) && (
                                                <Text color="gray">key ••••{(p.config.apiKey ?? p.builtInConfig?.apiKey ?? '').slice(-4)}</Text>
                                            )}
                                            {p.config.customModels && <Text color="gray">{clip(`models: ${p.config.customModels}`)}</Text>}
                                        </Box>
                                    )}
                                </Box>
                            );
                        })
                    )}
                </ScrollView>
            </Box>

            {/* Delete confirmation */}
            {deleteConfirm && (
                <Box flexDirection="column" borderStyle="round" borderColor="red" paddingX={1}>
                    <Text bold color="red">Delete provider "{deleteConfirm}"?</Text>
                    <Text color="gray">This will remove it from config and registry. Built-in providers cannot be deleted.</Text>
                    <Box flexDirection="row">
                        <Text color="green">[y] Yes</Text>
                        <Text color="red">  [n] No</Text>
                    </Box>
                </Box>
            )}

            <Box flexDirection="row">
                <Text color="gray">↑↓ navigate · </Text>
                <Text bold color="green">Enter</Text><Text color="gray"> edit · </Text>
                <Text bold color="cyan">t</Text><Text color="gray"> test · </Text>
                <Text bold color="green">a</Text><Text color="gray"> activate · </Text>
                <Text bold color="cyan">n</Text><Text color="gray"> add · </Text>
                <Text bold color="red">d</Text><Text color="gray"> delete · </Text>
                <Text bold color="red">Esc</Text><Text color="gray"> close</Text>
            </Box>
        </Box>
    );
}

// Full-viewport provider edit view
interface ProviderConfigViewProps {
    provider: ManagedProvider;
    onDone: (config: { apiKey?: string; baseUrl?: string; customModels?: string }) => Promise<void>;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

function ProviderConfigView({ provider, onDone, onClose, terminalHeight, terminalWidth }: ProviderConfigViewProps) {
    const [apiKey, setApiKey] = useState(provider.config.apiKey || '');
    const [baseUrl, setBaseUrl] = useState(provider.config.baseUrl || '');
    const [customModels, setCustomModels] = useState(provider.config.customModels || '');
    const [field, setField] = useState(0); // 0=apiKey, 1=baseUrl, 2=customModels
    const fields = ['apiKey', 'baseUrl', 'customModels'];
    const labels = ['API Key', 'Base URL', 'Custom Models (comma-separated)'];
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const values = [apiKey, baseUrl, customModels];
    const setters = [setApiKey, setBaseUrl, setCustomModels];

    useInput((input, key) => {
        if (saving) return;
        if (key.escape) { onClose(); return; }
        if (key.tab) {
            if (key.shift) {
                setField((field + 2) % 3);
            } else {
                setField((field + 1) % 3);
            }
            return;
        }
        if (key.return) {
            const cfg: { apiKey?: string; baseUrl?: string; customModels?: string } = {};
            if (apiKey) cfg.apiKey = apiKey;
            if (baseUrl) cfg.baseUrl = baseUrl;
            if (customModels) cfg.customModels = customModels;
            setSaving(true);
            setSaveError(null);
            onDone(cfg).catch(err => setSaveError(err.message));
            return;
        }
        const setter = setters[field]!;
        if (key.backspace || key.delete || (key.ctrl && input === 'h')) {
            setter(v => v.slice(0, -1));
            return;
        }
        if (input && input.length === 1 && !key.ctrl && !key.meta) {
            setter(v => v + input);
        }
    });

    const boxWidth = terminalWidth - 6;

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor="yellow" width={boxWidth} height={terminalHeight - 4} paddingX={2} paddingY={1}>
            <Text bold color="yellow">Edit: {provider.displayName} ({provider.name})</Text>
            <Text color={saveError ? 'red' : 'gray'}>
                {saveError || (saving ? 'Saving...' : 'Tab/Shift+Tab to switch fields • Enter to save • Esc to cancel • Backspace to delete')}
            </Text>
            {fields.map((f, i) => (
                <Box key={f} flexDirection="column">
                    <Text color={i === field ? 'green' : 'gray'}>
                        {labels[i]}:
                    </Text>
                    <Box>
                        <Text color={i === field ? 'green' : 'gray'}>
                            {'  '}
                        </Text>
                        <Text>
                            {values[i] || <Text color="gray">[empty]</Text>}
                            {i === field && !saving && <Text color="green">█</Text>}
                        </Text>
                    </Box>
                </Box>
            ))}
        </Box>
    );
}