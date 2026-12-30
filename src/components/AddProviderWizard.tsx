import React, { useState, useCallback, useMemo, useRef } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import { listProviders } from '../providers/registry.js';
import { OpenAIProvider } from '../providers/openai.js';
import type { AppConfig } from '../config.js';
import type { ProviderConnectionConfig } from '../providers/types.js';
import {
    defaultBaseUrlFor,
    detectEnvForProvider,
    maskKey,
    getAvailablePresets,
    type ProviderPreset,
} from '../helpers/providerSetup.js';
import { getRegistryProvider, getRegistryProviderModels } from '../helpers/providerRegistry.js';
import { filterBySearch } from '../helpers/search.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { handleListNavKey, handleSearchEditKey, useListCursor } from '../hooks/useListCursor.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';
import { COLORS } from '../constants/theme.js';

export interface AddProviderResult {
    providerName: string;
    displayName: string;
    baseUrl: string;
    apiKey?: string;
    modelName?: string;
}

interface AddProviderWizardProps {
    existingConfig: AppConfig;
    onComplete: (newConfig: AppConfig, result: AddProviderResult) => void;
    onCancel: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

type Step = 'provider' | 'name' | 'baseUrl' | 'apiKey' | 'test' | 'customModels' | 'done';

const RESERVED_NAMES = new Set(['ollama', 'openai', 'gemini', 'anthropic', 'system', 'command']);

const STEP_LABELS: Record<Exclude<Step, 'done'>, string> = {
    provider: 'Preset',
    name: 'Name',
    baseUrl: 'Base URL',
    apiKey: 'API Key',
    test: 'Testing',
    customModels: 'Models',
};

const presetSearchTerms = (p: ProviderPreset): readonly (string | undefined)[] => [
    p.name,
    p.displayName,
    p.description,
    p.name === 'custom' ? 'add custom provider openAI' : undefined,
];

function PresetRow({
    preset,
    isSelected,
    highlightTokens,
    innerWidth,
}: {
    preset: ProviderPreset;
    isSelected: boolean;
    highlightTokens: readonly string[];
    innerWidth: number;
}) {
    const env = detectEnvForProvider(preset.name);
    const envBadge = env?.envKeyValue ? `(key in ${env.envKeyName})` : '';
    const desc = preset.description ?? '';

    const maxNameLen = Math.max(10, Math.min(preset.displayName.length, Math.floor(innerWidth * 0.5)));
    const clippedName = clipText(preset.displayName, maxNameLen);
    const remainingForRight = innerWidth - (2 + clippedName.length) - 2;

    let rightText = '';
    if (remainingForRight >= 8) {
        if (desc && envBadge) {
            if (desc.length + 1 + envBadge.length <= remainingForRight) {
                rightText = `${desc} ${envBadge}`;
            } else if (envBadge.length <= remainingForRight) {
                const descBudget = remainingForRight - envBadge.length - 1;
                rightText = descBudget >= 6 ? `${clipText(desc, descBudget)} ${envBadge}` : envBadge;
            } else {
                rightText = clipText(envBadge, remainingForRight);
            }
        } else if (envBadge) {
            rightText = clipText(envBadge, remainingForRight);
        } else if (desc) {
            rightText = clipText(desc, remainingForRight);
        }
    }

    return (
        <Box flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
            <Box flexDirection="row" flexShrink={1}>
                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                    {isSelected ? '› ' : '  '}
                </Text>
                <HighlightedText text={clippedName} tokens={highlightTokens} selected={isSelected} />
            </Box>
            {rightText ? (
                <Box flexDirection="row" flexShrink={0}>
                    <Text color={COLORS.muted}>{rightText}</Text>
                </Box>
            ) : null}
        </Box>
    );
}

export function AddProviderWizard({
    existingConfig,
    onComplete,
    onCancel,
    terminalHeight,
    terminalWidth,
}: AddProviderWizardProps) {
    const [step, setStep] = useState<Step>('provider');
    const [isCustomName, setIsCustomName] = useState(false);
    const [query, setQuery] = useState('');
    const [nameInput, setNameInput] = useState('');
    const [baseUrlInput, setBaseUrlInput] = useState('');
    const [apiKeyInput, setApiKeyInput] = useState('');
    const [customModelsInput, setCustomModelsInput] = useState('');
    const [resolvedName, setResolvedName] = useState('');
    const [resolvedDisplayName, setResolvedDisplayName] = useState('');
    const [resolvedBaseUrl, setResolvedBaseUrl] = useState('');
    const [resolvedApiKey, setResolvedApiKey] = useState('');
    const [models, setModels] = useState<Model[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const probeSeqRef = useRef(0);

    const knownProviderNames = useMemo(() => new Set(listProviders().map((p) => p.name.toLowerCase())), []);

    // Filter out built-in providers that already exist in ProviderManager
    const presets = useMemo(() => {
        return getAvailablePresets().filter((p) => {
            const lower = p.name.toLowerCase();
            if (RESERVED_NAMES.has(lower)) return false;
            if (knownProviderNames.has(lower)) return false;
            return true;
        });
    }, [knownProviderNames]);

    const highlightTokens = useMemo(
        () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
        [query],
    );
    const hasQuery = highlightTokens.length > 0;
    const filteredProviders = useMemo(
        () => filterBySearch(presets, query, presetSearchTerms),
        [presets, query],
    );

    const cursor = useListCursor({
        items: filteredProviders,
        getKey: (p) => p.name,
    });

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSubtitle: true,
        hasSearch: step === 'provider',
        hasFooter: true,
    });

    const updateQuery = useCallback((next: string | ((prev: string) => string)) => {
        setQuery(next);
        cursor.reset();
    }, [cursor]);

    const finalize = useCallback((modelName?: string) => {
        const result: AddProviderResult = {
            providerName: resolvedName,
            displayName: resolvedDisplayName,
            baseUrl: resolvedBaseUrl,
        };
        if (resolvedApiKey) result.apiKey = resolvedApiKey;
        if (modelName) result.modelName = modelName;
        onComplete(existingConfig, result);
    }, [existingConfig, onComplete, resolvedName, resolvedDisplayName, resolvedBaseUrl, resolvedApiKey]);

    const validateName = useCallback((raw: string): string | null => {
        const trimmed = raw.trim().toLowerCase().replace(/\s+/g, '-');
        if (!trimmed) return 'Provider name is required.';
        if (!/^[a-z0-9_-]+$/.test(trimmed)) return 'Use lowercase letters, numbers, hyphens, or underscores only.';
        if (RESERVED_NAMES.has(trimmed)) return `"${trimmed}" is a reserved name. Pick a different one.`;
        if (knownProviderNames.has(trimmed)) return `A provider named "${trimmed}" already exists. Pick a different name.`;
        return null;
    }, [knownProviderNames]);

    const handleProviderSelect = useCallback((preset: ProviderPreset) => {
        setError('');
        setNameInput('');
        setBaseUrlInput('');
        setApiKeyInput('');
        setCustomModelsInput('');

        if (preset.name === 'custom') {
            setIsCustomName(true);
            setStep('name');
            return;
        }

        setIsCustomName(false);
        setResolvedName(preset.name);
        setResolvedDisplayName(preset.displayName);

        const defaultUrl = preset.defaultBaseUrl || defaultBaseUrlFor(preset.name);
        const detected = detectEnvForProvider(preset.name);
        const finalUrl = detected?.baseUrl || defaultUrl;
        setResolvedBaseUrl(finalUrl);
        setResolvedApiKey(detected?.envKeyValue ?? '');

        setStep('baseUrl');
    }, []);

    const handleNameSubmit = useCallback((value?: string) => {
        const raw = (typeof value === 'string' ? value : nameInput).trim();
        const validationError = validateName(raw);
        if (validationError) {
            setError(validationError);
            return;
        }
        const trimmed = raw.toLowerCase().replace(/\s+/g, '-');
        const reg = getRegistryProvider(trimmed);
        setError('');
        setResolvedName(trimmed);
        setResolvedDisplayName(reg?.name || raw);
        setResolvedBaseUrl(reg?.baseUrl || defaultBaseUrlFor(trimmed));
        setResolvedApiKey('');
        setStep('baseUrl');
    }, [nameInput, validateName]);

    const handleBaseUrlSubmit = useCallback((value?: string) => {
        const raw = (typeof value === 'string' ? value : baseUrlInput).trim();
        const finalUrl = raw || resolvedBaseUrl || defaultBaseUrlFor(resolvedName);
        setResolvedBaseUrl(finalUrl);
        setError('');
        setStep('apiKey');
    }, [baseUrlInput, resolvedBaseUrl, resolvedName]);

    const handleApiKeySubmit = useCallback((value?: string) => {
        const detected = detectEnvForProvider(resolvedName);
        const raw = (typeof value === 'string' ? value : apiKeyInput).trim();
        const trimmedKey = raw || (detected ? detected.envKeyValue : resolvedApiKey);
        setResolvedApiKey(trimmedKey);
        setError('');
        setStep('test');
        setLoading(true);

        const probeSeq = ++probeSeqRef.current;
        const probeConfig: ProviderConnectionConfig = {};
        if (trimmedKey) probeConfig.apiKey = trimmedKey;
        if (resolvedBaseUrl) probeConfig.baseUrl = resolvedBaseUrl;

        const probe = new OpenAIProvider();
        probe.listModels(probeConfig, { purpose: 'chat' }).then((modelList) => {
            if (probeSeq !== probeSeqRef.current) return;
            setLoading(false);
            const seen = new Set<string>();
            modelList = modelList.filter((m) => m.name && !seen.has(m.name) && seen.add(m.name));
            if (modelList.length === 0) {
                const regModels = getRegistryProviderModels(resolvedName, 'chat');
                if (regModels.length > 0) {
                    setModels(regModels.map((m) => ({ name: m, displayName: m })));
                    setStep('done');
                    return;
                }
                setError('No models returned. You can still save with custom models.');
                setStep('customModels');
                return;
            }
            setModels(modelList);
            setStep('done');
        }).catch((err: any) => {
            if (probeSeq !== probeSeqRef.current) return;
            setLoading(false);
            const regModels = getRegistryProviderModels(resolvedName, 'chat');
            if (regModels.length > 0) {
                setModels(regModels.map((m) => ({ name: m, displayName: m })));
                setError(`Remote check failed: ${err.message || String(err)}. Using ${regModels.length} models from public registry.`);
                setStep('done');
                return;
            }
            setError(`Test failed: ${err.message || String(err)}. You can save with custom models instead.`);
            setStep('customModels');
        });
    }, [apiKeyInput, resolvedApiKey, resolvedBaseUrl, resolvedName]);

    const handleCustomModelsSubmit = useCallback((value?: string) => {
        const raw = (typeof value === 'string' ? value : customModelsInput).trim();
        const parsed = Array.from(new Set(
            raw.split(',').map((m) => m.trim()).filter(Boolean),
        ));
        if (parsed.length === 0) {
            setError('Enter at least one model name, or press Escape to go back.');
            return;
        }
        setError('');
        setModels(parsed.map((m) => ({ name: m, displayName: m })));
        setStep('done');
    }, [customModelsInput]);

    useInput((input, key) => {
        if (step === 'done') return;

        if (key.escape) {
            if (step === 'provider') {
                if (query.length > 0) {
                    updateQuery('');
                } else {
                    onCancel();
                }
                return;
            }
            if (step === 'name') {
                setStep('provider');
                setError('');
                return;
            }
            if (step === 'baseUrl') {
                setStep(isCustomName ? 'name' : 'provider');
                setError('');
                return;
            }
            if (step === 'apiKey') {
                setStep('baseUrl');
                setError('');
                return;
            }
            if (step === 'customModels' || step === 'test') {
                probeSeqRef.current += 1;
                setStep('apiKey');
                setLoading(false);
                setError('');
                return;
            }
            onCancel();
            return;
        }

        if (step === 'provider') {
            if (key.return) {
                if (cursor.item) handleProviderSelect(cursor.item);
                return;
            }
            if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
                return;
            }
            handleSearchEditKey(input, key, query, updateQuery);
        }
    }, { isActive: step !== 'done' });

    // Step done: standalone full-viewport model selector
    if (step === 'done') {
        return (
            <ModelSelector
                models={models}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
                title={`Select a default model for ${resolvedDisplayName || resolvedName}:`}
                titleColor={COLORS.focus}
                actionVerb="select"
                onSelect={(m) => finalize(m.name)}
                onCancel={() => {
                    setError('');
                    setStep('apiKey');
                }}
            />
        );
    }

    const { startRow, endRow } = step === 'provider'
        ? computeVisibleRowWindow(filteredProviders, cursor.index, layout.bodyMaxRows)
        : { startRow: 0, endRow: 0 };
    const visibleProviders = step === 'provider' ? filteredProviders.slice(startRow, endRow) : [];

    const subtitleText = step === 'provider'
        ? 'Register an OpenAI-compatible endpoint'
        : step === 'name'
            ? 'Custom OpenAI-compatible provider'
            : resolvedDisplayName || resolvedName;

    const subtitle = error ? (
        <Text color={COLORS.danger} wrap="wrap">{error}</Text>
    ) : (
        <Text color={COLORS.muted} wrap="truncate-end">{clipText(subtitleText, layout.innerWidth)}</Text>
    );

    const footerHints: FooterHint[] = step === 'provider'
        ? [
            ...(filteredProviders.length > 0 ? [{ key: '↑↓', label: 'move' }, { key: 'Enter', label: 'select' }] : []),
            { key: 'Esc', label: query.length > 0 ? 'clear' : 'cancel' },
        ]
        : step === 'apiKey'
            ? [{ key: 'Enter', label: 'test' }, { key: 'Esc', label: 'back' }]
            : step === 'customModels'
                ? [{ key: 'Enter', label: 'confirm' }, { key: 'Esc', label: 'back' }]
                : step === 'test'
                    ? [{ key: 'Esc', label: 'back' }]
                    : [{ key: 'Enter', label: 'continue' }, { key: 'Esc', label: 'back' }];

    const footerRight = step === 'provider'
        ? formatScrollPosition(cursor.index, filteredProviders.length, startRow > 0, endRow < filteredProviders.length)
        : undefined;

    return (
        <ViewFrame
            title="Add Provider"
            headerRight={<Text color={COLORS.muted}>{STEP_LABELS[step]}</Text>}
            subtitle={subtitle}
            search={step === 'provider' ? {
                query,
                placeholder: 'filter providers…',
                countText: hasQuery ? `${filteredProviders.length}/${presets.length}` : `${filteredProviders.length}`,
            } : undefined}
            footerHints={footerHints}
            footerRight={footerRight}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
        >
            {(frameLayout) => {
                if (step === 'provider') {
                    if (filteredProviders.length === 0) {
                        return (
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(`No providers match "${query.trim()}".`, frameLayout.innerWidth)}
                            </Text>
                        );
                    }
                    return visibleProviders.map((p) => (
                        <PresetRow
                            key={p.name}
                            preset={p}
                            isSelected={p.name === cursor.key}
                            highlightTokens={highlightTokens}
                            innerWidth={frameLayout.innerWidth}
                        />
                    ));
                }

                if (step === 'name') {
                    return (
                        <Box flexDirection="column">
                            <Text bold>Provider name</Text>
                            <Text color={COLORS.muted} wrap="wrap">
                                A unique identifier (e.g. lmstudio, localai, vllm)
                            </Text>
                            <Box marginTop={1} flexDirection="row">
                                <Text color={COLORS.focus} bold>{'› '}</Text>
                                <TextInput
                                    key="name"
                                    placeholder="lmstudio"
                                    onChange={(value) => { setNameInput(value); setError(''); }}
                                    onSubmit={handleNameSubmit}
                                />
                            </Box>
                        </Box>
                    );
                }

                if (step === 'baseUrl') {
                    const defaultUrl = resolvedBaseUrl || defaultBaseUrlFor(resolvedName);
                    return (
                        <Box flexDirection="column">
                            <Text bold>Base URL</Text>
                            <Text color={COLORS.muted} wrap="wrap">
                                OpenAI-compatible endpoint. Leave blank for default ({defaultUrl}).
                            </Text>
                            <Box marginTop={1} flexDirection="row">
                                <Text color={COLORS.focus} bold>{'› '}</Text>
                                <TextInput
                                    key="baseUrl"
                                    placeholder={defaultUrl}
                                    onChange={(value) => { setBaseUrlInput(value); setError(''); }}
                                    onSubmit={handleBaseUrlSubmit}
                                />
                            </Box>
                        </Box>
                    );
                }

                if (step === 'apiKey') {
                    const detected = detectEnvForProvider(resolvedName);
                    return (
                        <Box flexDirection="column">
                            <Text bold>API key</Text>
                            {detected?.envKeyValue ? (
                                <Text color={COLORS.muted} wrap="wrap">
                                    Detected in {detected.envKeyName} ({maskKey(detected.envKeyValue)}). Press Enter to use, or enter a new key.
                                </Text>
                            ) : (
                                <Text color={COLORS.muted} wrap="wrap">
                                    Stored in config.json. Leave blank if not required by your local endpoint.
                                </Text>
                            )}
                            <Box marginTop={1} flexDirection="row">
                                <Text color={COLORS.focus} bold>{'› '}</Text>
                                <TextInput
                                    key="apiKey"
                                    placeholder={detected?.envKeyValue ? `[Use ${detected.envKeyName}]` : 'sk-... (optional)'}
                                    onChange={(value) => { setApiKeyInput(value); setError(''); }}
                                    onSubmit={handleApiKeySubmit}
                                />
                            </Box>
                        </Box>
                    );
                }

                if (step === 'test') {
                    return (
                        <Box flexDirection="column">
                            <Text color={COLORS.focus}>
                                {loading
                                    ? `Testing connection to ${resolvedBaseUrl || defaultBaseUrlFor(resolvedName)}…`
                                    : 'Connection check finished.'}
                            </Text>
                            <Text color={COLORS.muted}>Fetching models from endpoint…</Text>
                        </Box>
                    );
                }

                return (
                    <Box flexDirection="column">
                        <Text bold>Enter models manually</Text>
                        <Text color={COLORS.muted} wrap="wrap">
                            Comma-separated list (e.g. llama-3.1-70b, mixtral-8x7b)
                        </Text>
                        <Box marginTop={1} flexDirection="row">
                            <Text color={COLORS.focus} bold>{'› '}</Text>
                            <TextInput
                                key="customModels"
                                placeholder="model-a, model-b"
                                onChange={(value) => { setCustomModelsInput(value); setError(''); }}
                                onSubmit={handleCustomModelsSubmit}
                            />
                        </Box>
                    </Box>
                );
            }}
        </ViewFrame>
    );
}
