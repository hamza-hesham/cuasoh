import React, { useEffect, useState, useRef } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import TextInput from './TextInput.js';
import { AddProviderWizard } from './AddProviderWizard.js';
import { ModelSelector } from './ModelSelector.js';
import { useProviderManager, type ManagedProvider } from '../hooks/useProviderManager.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import type { ModelInfo } from '../providers/types.js';
import { BRAND } from '../constants/theme.js';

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
    fetchFailed?: boolean;
}

interface ActivationErrorState {
    provider: ManagedProvider;
    message: string;
}

const providerSearchTerms = (p: ManagedProvider): readonly (string | undefined)[] => [
    p.displayName,
    p.name,
    p.config.baseUrl,
];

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

    const termHeight = terminalHeight;
    const termWidth = terminalWidth;
    const scrollRef = useRef<ScrollViewRef>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const [activation, setActivation] = useState<ActivationState | null>(null);
    const [activationLoading, setActivationLoading] = useState<string | null>(null);
    const [activationError, setActivationError] = useState<ActivationErrorState | null>(null);

    const providerSearch = useListSearch<ManagedProvider>(providers, providerSearchTerms, { exitOnReturn: true });
    const filteredProviders = providerSearch.filteredItems;

    // The selection always points at an entry of the filtered list.
    const selectedProvider = filteredProviders[selectedIndex];

    // Re-measure on terminal resize
    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [terminalHeight, terminalWidth]);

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
    }, [selectedIndex, filteredProviders.length]);

    // Keep the selection valid when the provider filter changes.
    useEffect(() => {
        setSelectedIndex((prev) => Math.min(prev, Math.max(0, filteredProviders.length - 1)));
    }, [filteredProviders.length, setSelectedIndex]);

    // Handle keyboard input
    useInput((input, key) => {
        if (editingProvider || showAddProvider || activation) return; // Sub-views handle their own input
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
        if (activationLoading) {
            // Fetch in progress — swallow keys until the picker opens
            return;
        }
        // The search field swallows its own keys so hotkeys stay inert while typing.
        const outcome = providerSearch.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            setSelectedIndex(0);
            return;
        }
        if (outcome === 'handled') {
            return;
        }
        if (input === 'n') {
            setShowAddProvider(true);
            return;
        }

        if (key.upArrow && selectedIndex > 0) {
            setSelectedIndex(selectedIndex - 1);
        }
        if (key.downArrow && selectedIndex < filteredProviders.length - 1) {
            setSelectedIndex(selectedIndex + 1);
        }
        if (key.return && selectedProvider) {
            setEditingProvider(selectedProvider.name);
        }
        if (key.escape) {
            onClose();
        }
        // Hotkeys - use input for character keys
        if (input === 't' && selectedProvider) {
            testProvider(selectedProvider.name);
        }
        if (input === 'a' && selectedProvider) {
            void startActivation(selectedProvider);
        }
        if (input === 'd' && selectedProvider && !selectedProvider.isBuiltIn) {
            setDeleteConfirm(selectedProvider.name);
        }
        if (input === 'e' && selectedProvider) {
            setEditingProvider(selectedProvider.name);
        }
    }, { isActive: !editingProvider && !showAddProvider && !activation });

    const startActivation = async (provider: ManagedProvider) => {
        setActivationLoading(provider.name);
        setActivationError(null);
        try {
            let models: ModelInfo[] = [];
            let fetchError: string | null = null;
            try {
                const { getProvider } = await import('../providers/registry.js');
                models = await getProvider(provider.name).listModels(provider.config, { purpose: 'chat' });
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
            if (models.length === 0) {
                const { getRegistryProviderModels } = await import('../helpers/providerRegistry.js');
                const regModels = getRegistryProviderModels(provider.name, 'chat');
                if (regModels.length > 0) {
                    models = regModels.map(name => ({ name }));
                }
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
            setActivation({ provider, models, fetchFailed: !!fetchError });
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
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={2} paddingY={1}>
                <Text bold color={BRAND.gold}>Activate: {activationLoading}</Text>
                <Text color={BRAND.butter}>Fetching models…</Text>
            </Box>
        );
    }

    // Render activation fetch failure — explicit, with opt-in activation
    if (activationError) {
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.danger} paddingX={2} paddingY={1}>
                <Text bold color={BRAND.danger}>Failed to fetch models from "{activationError.provider.displayName}"</Text>
                <Text color="gray">{activationError.message}</Text>
                <Text> </Text>
                <Text color="gray"><Text bold color={BRAND.baked}>Enter</Text> activate anyway (model unchanged) · <Text bold color={BRAND.danger}>Esc</Text> cancel</Text>
            </Box>
        );
    }

    // Render activation model picker
    if (activation) {
        return (
            <ModelSelector
                models={activation.models}
                terminalHeight={termHeight}
                terminalWidth={termWidth}
                title={`Select a model for ${activation.provider.displayName}:`}
                titleColor={BRAND.gold}
                actionVerb="activate"
                subtitle={activation.fetchFailed ? (
                    <Text color={BRAND.butter}>Endpoint unreachable — showing configured models.</Text>
                ) : undefined}
                borderStyle="single"
                borderLeft={false}
                borderRight={false}
                borderColor={BRAND.amber}
                paddingX={2}
                paddingY={1}
                onSelect={(m) => {
                    const name = activation.provider.name;
                    setActivation(null);
                    void setActiveProvider(name, m.name);
                }}
                onCancel={() => setActivation(null)}
            />
        );
    }

    // Render test result modal
    if (testResult) {
        return (
            <Box flexDirection="column" width={termWidth - 4} height={termHeight - 4} paddingX={2} paddingY={2} borderStyle="single" borderLeft={false} borderRight={false} borderColor={testResult.success ? BRAND.baked : BRAND.danger}>
                <Text bold color={testResult.success ? BRAND.baked : BRAND.danger}>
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
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={BRAND.gold}>Provider Manager ({providers.length})</Text>
                <Box>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                </Box>
            </Box>

            <SearchField
                query={providerSearch.query}
                isSearching={providerSearch.isSearching}
                placeholder="search providers"
                matchCount={filteredProviders.length}
                totalCount={providers.length}
            />

            <Box flexDirection="column" overflow="hidden" height={Math.max(5, termHeight - 12)}>
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={(h) => setContentHeight(h)}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {providers.length === 0 ? (
                        <Text color={BRAND.butter}>No providers found.</Text>
                    ) : filteredProviders.length === 0 ? (
                        <Text color={BRAND.butter}>No providers match "{providerSearch.query}".</Text>
                    ) : (
                        filteredProviders.map((p, idx) => {
                            const isSelected = idx === selectedIndex;
                            const testing = testingProvider === p.name;
                            const editing = editingProvider === p.name;

                            const nameColWidth = Math.min(28, Math.max(12, termWidth - 26));
                            const maxDetailWidth = Math.max(20, termWidth - 8);
                            const clip = (s: string) => s.length > maxDetailWidth ? s.slice(0, maxDetailWidth - 3) + '...' : s;

                            return (
                                <Box key={p.name} flexDirection="column">
                                    <Box flexDirection="row">
                                        <Text color={isSelected ? BRAND.gold : 'gray'}>{isSelected ? '› ' : '  '}</Text>
                                        <Box width={nameColWidth}>
                                            <Text bold={isSelected || p.isActive} {...(isSelected ? { color: BRAND.gold } : p.isActive ? { color: BRAND.baked } : {})}>
                                                {p.displayName.length > nameColWidth ? p.displayName.slice(0, nameColWidth - 1) + '…' : p.displayName}
                                            </Text>
                                        </Box>
                                        <Text bold={p.isActive} color={testing ? BRAND.gold : editing ? BRAND.butter : p.isActive ? BRAND.baked : 'gray'}>
                                            {testing ? 'testing…' : editing ? 'editing' : p.isActive ? '● active' : p.isConfigured ? 'configured' : 'not configured'}
                                        </Text>
                                        {testing && <Text color={BRAND.gold}> ⋯</Text>}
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
                <Box flexDirection="column" borderStyle="round" borderColor={BRAND.danger} paddingX={1}>
                    <Text bold color={BRAND.danger}>Delete provider "{deleteConfirm}"?</Text>
                    <Text color="gray">This will remove it from config and registry. Built-in providers cannot be deleted.</Text>
                    <Box flexDirection="row">
                        <Text color={BRAND.baked}>[y] Yes</Text>
                        <Text color={BRAND.danger}>  [n] No</Text>
                    </Box>
                </Box>
            )}

            <Box flexDirection="row">
                <Text color="gray" wrap="truncate-end">↑↓ navigate · <Text bold color={BRAND.baked}>Enter</Text> edit · <Text bold color={BRAND.gold}>t</Text> test · <Text bold color={BRAND.baked}>a</Text> activate · <Text bold color={BRAND.gold}>n</Text> add · <Text bold color={BRAND.danger}>d</Text> delete · <Text bold color={BRAND.gold}>/</Text> search · <Text bold color={BRAND.danger}>Esc</Text> close</Text>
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

export function ProviderConfigView({ provider, onDone, onClose, terminalHeight }: ProviderConfigViewProps) {
    const [apiKey, setApiKey] = useState(provider.config.apiKey || '');
    const [baseUrl, setBaseUrl] = useState(provider.config.baseUrl || '');
    const [customModels, setCustomModels] = useState(provider.config.customModels || '');
    const [field, setField] = useState(0); // 0=apiKey, 1=baseUrl, 2=customModels
    const fields = ['apiKey', 'baseUrl', 'customModels'] as const;
    const labels = ['API Key', 'Base URL', 'Custom Models (comma-separated)'];
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const values = [apiKey, baseUrl, customModels];
    const setters = [setApiKey, setBaseUrl, setCustomModels];
    const placeholders = [
        provider.builtInConfig?.apiKey ? 'Using env var (type to override)' : '[empty]',
        provider.builtInConfig?.baseUrl || '[empty]',
        provider.builtInConfig?.customModels || '[empty]',
    ];

    const handleSave = (submittedField?: number, submittedValue?: string) => {
        if (saving) return;
        const nextApiKey = submittedField === 0 && submittedValue !== undefined ? submittedValue : apiKey;
        const nextBaseUrl = submittedField === 1 && submittedValue !== undefined ? submittedValue : baseUrl;
        const nextCustomModels = submittedField === 2 && submittedValue !== undefined ? submittedValue : customModels;
        const cfg: { apiKey?: string; baseUrl?: string; customModels?: string } = {
            apiKey: nextApiKey.trim(),
            baseUrl: nextBaseUrl.trim(),
            customModels: nextCustomModels.trim(),
        };
        setSaving(true);
        setSaveError(null);
        onDone(cfg).catch(err => {
            setSaving(false);
            setSaveError(err.message || String(err));
        });
    };

    useInput((_input, key) => {
        if (saving) return;
        if (key.escape) { onClose(); return; }
        if ((key.tab && key.shift) || key.upArrow) {
            setField((prev) => (prev + 2) % 3);
            return;
        }
        if (key.tab || key.downArrow) {
            setField((prev) => (prev + 1) % 3);
            return;
        }
    });

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} width="100%" height={Math.max(10, terminalHeight - 4)} paddingX={1} paddingY={1}>
            <Text bold color={BRAND.gold}>Edit: {provider.displayName} ({provider.name})</Text>
            <Text color={saveError ? BRAND.danger : 'gray'} wrap="truncate-end">
                {saveError || (saving ? 'Saving…' : 'Tab/↑↓ switch fields · Enter save · Esc cancel')}
            </Text>
            {fields.map((f, i) => (
                <Box key={f} flexDirection="column" marginTop={i === 0 ? 1 : 0}>
                    <Text color={i === field ? BRAND.gold : 'gray'} bold={i === field}>
                        {i === field ? '› ' : '  '}{labels[i]}:
                    </Text>
                    <Box paddingLeft={2} flexDirection="row">
                        <TextInput
                            value={values[i]!}
                            onChange={(next) => {
                                setters[i]!(next);
                                setSaveError(null);
                            }}
                            onSubmit={(val) => handleSave(i, val)}
                            placeholder={placeholders[i]!}
                            focus={i === field && !saving}
                            showCursor={i === field && !saving}
                        />
                    </Box>
                </Box>
            ))}
        </Box>
    );
}