import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import { AddProviderWizard } from './AddProviderWizard.js';
import { ModelSelector } from './ModelSelector.js';
import { useProviderManager, type ManagedProvider } from '../hooks/useProviderManager.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';
import type { ModelInfo } from '../providers/types.js';
import { COLORS } from '../constants/theme.js';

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

interface PrioritizedHint {
    hint: FooterHint;
    /** Lower values are dropped first when horizontal footer space is tight. */
    priority: number;
}

const providerSearchTerms = (p: ManagedProvider): readonly (string | undefined)[] => [
    p.displayName,
    p.name,
    p.config.baseUrl,
];

function hintsDisplayWidth(items: readonly FooterHint[]): number {
    return items.reduce((sum, item, idx) => sum + (idx > 0 ? 3 : 0) + item.key.length + 1 + item.label.length, 0);
}

/**
 * Drops lowest-priority middle hints first when `maxWidth` is tight so primary
 * actions and the trailing `Esc` hint remain visible on narrow terminals.
 */
function selectFooterHints(items: readonly PrioritizedHint[], maxWidth: number): FooterHint[] {
    const remaining = [...items];
    while (remaining.length > 1 && hintsDisplayWidth(remaining.map((entry) => entry.hint)) > maxWidth) {
        let lowestIdx = -1;
        let lowestPriority = Number.POSITIVE_INFINITY;
        for (let i = 0; i < remaining.length; i++) {
            const p = remaining[i]!.priority;
            if (p < lowestPriority) {
                lowestPriority = p;
                lowestIdx = i;
            }
        }
        if (lowestIdx < 0) break;
        remaining.splice(lowestIdx, 1);
    }
    return remaining.map((entry) => entry.hint);
}

function ProviderRow({
    provider,
    isSelected,
    isTesting,
    isEditing,
    highlightTokens,
    innerWidth,
}: {
    provider: ManagedProvider;
    isSelected: boolean;
    isTesting: boolean;
    isEditing: boolean;
    highlightTokens: readonly string[];
    innerWidth: number;
}) {
    const statusText = isTesting
        ? 'testing…'
        : isEditing
            ? 'editing'
            : provider.isActive
                ? 'active'
                : provider.isConfigured
                    ? 'configured'
                    : 'not configured';
    const statusColor = isTesting ? COLORS.focus : provider.isActive ? COLORS.plan : COLORS.muted;
    const activeBadge = provider.isActive ? ' ●' : '';
    const maxNameLen = Math.max(8, innerWidth - (2 + activeBadge.length) - (statusText.length + 1));
    const clippedName = clipText(provider.displayName, maxNameLen);

    return (
        <Box flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
            <Box flexDirection="row" flexShrink={1}>
                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                    {isSelected ? '› ' : '  '}
                </Text>
                <HighlightedText text={clippedName} tokens={highlightTokens} selected={isSelected} />
                {activeBadge ? <Text color={COLORS.plan}>{activeBadge}</Text> : null}
            </Box>
            <Box flexDirection="row" flexShrink={0}>
                <Text bold={provider.isActive} color={statusColor}>
                    {statusText}
                </Text>
            </Box>
        </Box>
    );
}

function formatInspectorLines(provider: ManagedProvider): { line1: string; line2: string } {
    const kind = provider.isBuiltIn ? 'built-in' : 'custom';
    const baseUrl = provider.config.baseUrl || provider.builtInConfig?.baseUrl;
    const line1 = [kind, provider.name, baseUrl].filter(Boolean).join(' · ');

    const effectiveKey = provider.config.apiKey || provider.builtInConfig?.apiKey;
    const effectiveModels = provider.config.customModels || provider.builtInConfig?.customModels;
    const line2Parts: string[] = [];
    if (effectiveKey) line2Parts.push(`key ••••${effectiveKey.slice(-4)}`);
    if (effectiveModels) line2Parts.push(`models: ${effectiveModels}`);
    const line2 = line2Parts.length > 0 ? line2Parts.join(' · ') : ' ';

    return { line1, line2 };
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
    const [activation, setActivation] = useState<ActivationState | null>(null);
    const [activationLoading, setActivationLoading] = useState<string | null>(null);
    const [activationError, setActivationError] = useState<ActivationErrorState | null>(null);

    const providerSearch = useListSearch<ManagedProvider>(providers, providerSearchTerms, { exitOnReturn: true });
    const filteredProviders = providerSearch.filteredItems;
    const hasQuery = providerSearch.query.trim().length > 0;
    const highlightTokens = useMemo(
        () => providerSearch.query.trim().toLowerCase().split(/\s+/).filter(Boolean),
        [providerSearch.query],
    );

    const cursor = useListCursor({
        items: filteredProviders,
        getKey: (p) => p.name,
        isActive: (p) => p.isActive,
        followActive: !hasQuery,
    });
    const selectedProvider = cursor.item;

    const hasInspectorTray = Boolean(selectedProvider);
    const mainLayout = computeViewLayout({
        terminalWidth: termWidth,
        terminalHeight: termHeight,
        hasSearch: true,
        hasFooter: true,
        extraChromeRows: hasInspectorTray ? 3 : 0,
    });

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
                    .map((m) => m.trim())
                    .filter(Boolean)
                    .map((name) => ({ name }));
            }
            if (models.length === 0) {
                const { getRegistryProviderModels } = await import('../helpers/providerRegistry.js');
                const regModels = getRegistryProviderModels(provider.name, 'chat');
                if (regModels.length > 0) {
                    models = regModels.map((name) => ({ name }));
                }
            }
            // Duplicate ids break React keys and make rows vanish
            const seen = new Set<string>();
            models = models.filter((m) => m.name && !seen.has(m.name) && seen.add(m.name));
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

    // Handle keyboard input
    useInput((input, key) => {
        if (editingProvider || showAddProvider || activation) return; // Sub-views handle their own input
        if (deleteConfirm) {
            if (input === 'y' || input === 'Y') {
                void deleteProvider(deleteConfirm);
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

        const outcome = providerSearch.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            cursor.reset();
            return;
        }
        if (outcome === 'handled') {
            return;
        }

        if (handleListNavKey(input, key, cursor, Math.max(1, mainLayout.bodyMaxRows - 2))) {
            return;
        }

        // Keep hotkeys inert while typing a search query.
        if (providerSearch.isSearching) {
            return;
        }

        if (key.escape) {
            onClose();
            return;
        }
        if (key.return && selectedProvider) {
            setEditingProvider(selectedProvider.name);
            return;
        }
        if (key.ctrl || key.meta) {
            return;
        }

        if (input === 'n') {
            setShowAddProvider(true);
            return;
        }
        if (input === 't' && selectedProvider) {
            void testProvider(selectedProvider.name);
            return;
        }
        if (input === 'a' && selectedProvider) {
            void startActivation(selectedProvider);
            return;
        }
        if (input === 'd' && selectedProvider && !selectedProvider.isBuiltIn) {
            setDeleteConfirm(selectedProvider.name);
            return;
        }
        if (input === 'e' && selectedProvider) {
            setEditingProvider(selectedProvider.name);
        }
    }, { isActive: !editingProvider && !showAddProvider && !activation });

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
        const editingP = providers.find((p) => p.name === editingProvider);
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

    // Render activation fetch state
    if (activationLoading) {
        return (
            <ViewFrame
                title={`Activate ${activationLoading}`}
                maxWidth={72}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
            >
                <Text color={COLORS.focus}>Fetching models…</Text>
            </ViewFrame>
        );
    }

    // Render activation fetch failure — explicit, with opt-in activation
    if (activationError) {
        return (
            <ViewFrame
                title={`Activation failed: ${activationError.provider.displayName}`}
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={76}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                footerHints={[
                    { key: 'Enter', label: 'activate anyway' },
                    { key: 'Esc', label: 'cancel' },
                ]}
            >
                <Text color={COLORS.muted} wrap="wrap">{activationError.message}</Text>
            </ViewFrame>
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
                titleColor={COLORS.focus}
                actionVerb="activate"
                subtitle={activation.fetchFailed ? (
                    <Text color={COLORS.focus}>Endpoint unreachable — showing configured models.</Text>
                ) : undefined}
                onSelect={(m) => {
                    const name = activation.provider.name;
                    setActivation(null);
                    void setActiveProvider(name, m.name);
                }}
                onCancel={() => setActivation(null)}
            />
        );
    }

    // Render delete confirmation card
    if (deleteConfirm) {
        const target = providers.find((p) => p.name === deleteConfirm);
        const label = target && target.displayName !== deleteConfirm
            ? `${target.displayName} (${deleteConfirm})`
            : deleteConfirm;
        return (
            <ViewFrame
                title="Delete provider"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={72}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                footerHints={[
                    { key: 'y', label: 'delete' },
                    { key: 'n', label: 'cancel' },
                    { key: 'Esc', label: 'cancel' },
                ]}
            >
                <Text wrap="wrap">Delete provider "{label}"?</Text>
                <Text color={COLORS.muted} wrap="wrap">
                    This removes it from config and registry. Built-in providers cannot be deleted.
                </Text>
            </ViewFrame>
        );
    }

    // Render test result modal
    if (testResult) {
        const borderAndTitleColor = testResult.success ? COLORS.plan : COLORS.danger;
        return (
            <ViewFrame
                title={testResult.success ? 'Connection Successful' : 'Connection Failed'}
                titleColor={borderAndTitleColor}
                borderColor={borderAndTitleColor}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                footerHints={[{ key: 'any key', label: 'dismiss' }]}
            >
                {(layout) => {
                    const models = testResult.models ?? [];
                    if (models.length === 0) {
                        return <Text wrap="wrap">{testResult.message}</Text>;
                    }
                    const modelListBudget = Math.max(1, layout.bodyMaxRows - 2);
                    const hasOverflow = models.length > modelListBudget;
                    const shownCount = hasOverflow ? Math.max(1, modelListBudget - 1) : models.length;
                    const overflowCount = models.length - shownCount;
                    return (
                        <Box flexDirection="column">
                            <Text wrap="truncate-end">{clipText(testResult.message, layout.innerWidth)}</Text>
                            <Text bold color={COLORS.muted}>Models:</Text>
                            {models.slice(0, shownCount).map((m, idx) => (
                                <Text key={`${idx}-${m.name}`} color={COLORS.muted} wrap="truncate-end">
                                    {clipText(`  - ${m.displayName || m.name}`, layout.innerWidth)}
                                </Text>
                            ))}
                            {overflowCount > 0 ? (
                                <Text color={COLORS.muted} wrap="truncate-end">
                                    {clipText(`  … and ${overflowCount} more`, layout.innerWidth)}
                                </Text>
                            ) : null}
                        </Box>
                    );
                }}
            </ViewFrame>
        );
    }

    const { startRow, endRow } = computeVisibleRowWindow(
        filteredProviders,
        cursor.index,
        mainLayout.bodyMaxRows,
    );
    const visibleProviders = filteredProviders.slice(startRow, endRow);
    const footerRight = formatScrollPosition(
        cursor.index,
        filteredProviders.length,
        startRow > 0,
        endRow < filteredProviders.length,
    );
    const footerBudget = Math.max(10, mainLayout.innerWidth - (footerRight ? footerRight.length + 2 : 0));

    const prioritizedHints: PrioritizedHint[] = providerSearch.isSearching
        ? [
            ...(filteredProviders.length > 0 ? [{ hint: { key: '↑↓', label: 'move' }, priority: 5 }] : []),
            { hint: { key: 'Enter', label: 'done' }, priority: 6 },
            { hint: { key: 'Esc', label: 'clear' }, priority: 10 },
        ]
        : filteredProviders.length > 0
            ? [
                { hint: { key: '↑↓', label: 'move' }, priority: 5 },
                { hint: { key: 'Enter', label: 'edit' }, priority: 6 },
                { hint: { key: 't', label: 'test' }, priority: 3 },
                { hint: { key: 'a', label: 'activate' }, priority: 4 },
                { hint: { key: 'n', label: 'add' }, priority: 2 },
                { hint: { key: 'd', label: 'delete' }, priority: 1 },
                { hint: { key: '/', label: 'filter' }, priority: 1 },
                { hint: { key: 'Esc', label: hasQuery ? 'clear' : 'close' }, priority: 10 },
            ]
            : [
                { hint: { key: 'n', label: 'add' }, priority: 4 },
                { hint: { key: 'Esc', label: hasQuery ? 'clear' : 'close' }, priority: 10 },
            ];
    const footerHints = selectFooterHints(prioritizedHints, footerBudget);

    const inspector = selectedProvider ? formatInspectorLines(selectedProvider) : null;

    return (
        <ViewFrame
            title="Provider Manager"
            search={{
                query: providerSearch.query,
                active: providerSearch.isSearching,
                placeholder: 'press / to filter providers…',
                countText: hasQuery ? `${filteredProviders.length}/${providers.length}` : `${providers.length}`,
            }}
            footerHints={footerHints}
            footerRight={footerRight}
            terminalWidth={termWidth}
            terminalHeight={termHeight}
            extraChromeRows={hasInspectorTray ? 3 : 0}
        >
            {(layout) => (
                <>
                    {providers.length === 0 ? (
                        <Text color={COLORS.muted}>No providers found.</Text>
                    ) : filteredProviders.length === 0 ? (
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText(`No providers match "${providerSearch.query.trim()}".`, layout.innerWidth)}
                        </Text>
                    ) : (
                        visibleProviders.map((p) => (
                            <ProviderRow
                                key={p.name}
                                provider={p}
                                isSelected={p.name === selectedProvider?.name}
                                isTesting={testingProvider === p.name}
                                isEditing={editingProvider === p.name}
                                highlightTokens={highlightTokens}
                                innerWidth={layout.innerWidth}
                            />
                        ))
                    )}
                    {inspector ? (
                        <Box flexDirection="column" flexShrink={0}>
                            <Text color={COLORS.border} dimColor wrap="truncate-end">
                                {'─'.repeat(layout.innerWidth)}
                            </Text>
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(inspector.line1, layout.innerWidth)}
                            </Text>
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(inspector.line2, layout.innerWidth)}
                            </Text>
                        </Box>
                    ) : null}
                </>
            )}
        </ViewFrame>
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

export function ProviderConfigView({
    provider,
    onDone,
    onClose,
    terminalHeight,
    terminalWidth,
}: ProviderConfigViewProps) {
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
        onDone(cfg).catch((err) => {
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

    const subtitle = saveError ? (
        <Text color={COLORS.danger} wrap="truncate-end">{saveError}</Text>
    ) : saving ? (
        <Text color={COLORS.muted}>Saving…</Text>
    ) : undefined;

    return (
        <ViewFrame
            title={`Edit: ${provider.displayName} (${provider.name})`}
            subtitle={subtitle}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            footerHints={[
                { key: 'Tab/↑↓', label: 'switch' },
                { key: 'Enter', label: 'save' },
                { key: 'Esc', label: 'cancel' },
            ]}
        >
            {fields.map((f, i) => {
                const focused = i === field;
                return (
                    <Box key={f} flexDirection="column" marginTop={i === 0 ? 0 : 1}>
                        <Text color={focused ? COLORS.focus : COLORS.muted} bold={focused}>
                            {focused ? '› ' : '  '}{labels[i]}:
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
                                focus={focused && !saving}
                                showCursor={focused && !saving}
                            />
                        </Box>
                    </Box>
                );
            })}
        </ViewFrame>
    );
}
