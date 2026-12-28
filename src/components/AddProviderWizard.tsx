import React, { useState, useCallback, useEffect, useMemo } from 'react';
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
import { ModelSelector, type Model } from './ModelSelector.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import { BRAND } from '../constants/theme.js';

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

const presetSearchTerms = (p: ProviderPreset): readonly (string | undefined)[] => [
    p.name,
    p.displayName,
    p.description,
    p.name === 'custom' ? 'add custom provider openAI' : undefined,
];

export function AddProviderWizard({ existingConfig, onComplete, onCancel, terminalHeight, terminalWidth }: AddProviderWizardProps) {
    const [step, setStep] = useState<Step>('provider');
    const [isCustomName, setIsCustomName] = useState(false);
    const [providerIndex, setProviderIndex] = useState(0);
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

    const knownProviderNames = useMemo(() => new Set(listProviders().map(p => p.name.toLowerCase())), []);

    // Filter out built-in providers that already exist in ProviderManager
    const presets = useMemo(() => {
        return getAvailablePresets().filter((p) => {
            const lower = p.name.toLowerCase();
            if (RESERVED_NAMES.has(lower)) return false;
            if (knownProviderNames.has(lower)) return false;
            return true;
        });
    }, [knownProviderNames]);

    const providerSearch = useListSearch(presets, presetSearchTerms);
    const filteredProviders = providerSearch.filteredItems;

    useEffect(() => {
        setProviderIndex((prev) => Math.min(prev, Math.max(0, filteredProviders.length - 1)));
    }, [filteredProviders.length]);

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

        if (preset.name === 'custom') {
            setIsCustomName(true);
            setNameInput('');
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
        setBaseUrlInput(finalUrl);

        if (detected?.envKeyValue) {
            setResolvedApiKey(detected.envKeyValue);
        }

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

        const probeConfig: ProviderConnectionConfig = {};
        if (trimmedKey) probeConfig.apiKey = trimmedKey;
        if (resolvedBaseUrl) probeConfig.baseUrl = resolvedBaseUrl;

        const probe = new OpenAIProvider();
        probe.listModels(probeConfig, { purpose: 'chat' }).then((modelList) => {
            setLoading(false);
            const seen = new Set<string>();
            modelList = modelList.filter(m => m.name && !seen.has(m.name) && seen.add(m.name));
            if (modelList.length === 0) {
                const regModels = getRegistryProviderModels(resolvedName, 'chat');
                if (regModels.length > 0) {
                    setModels(regModels.map(m => ({ name: m, displayName: m })));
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
            setLoading(false);
            const regModels = getRegistryProviderModels(resolvedName, 'chat');
            if (regModels.length > 0) {
                setModels(regModels.map(m => ({ name: m, displayName: m })));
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
            raw.split(',').map(m => m.trim()).filter(Boolean)
        ));
        if (parsed.length === 0) {
            setError('Enter at least one model name, or press Escape to cancel.');
            return;
        }
        setError('');
        setModels(parsed.map(m => ({ name: m, displayName: m })));
        setStep('done');
    }, [customModelsInput]);

    useInput((input, key) => {
        if (step === 'done') return;

        if (key.escape) {
            if (step === 'provider') {
                if (providerSearch.query) {
                    providerSearch.clearSearch();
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
                if (isCustomName) {
                    setStep('name');
                } else {
                    setStep('provider');
                }
                setError('');
                return;
            }
            if (step === 'apiKey') {
                setStep('baseUrl');
                setError('');
                return;
            }
            if (step === 'customModels' || step === 'test') {
                setStep('apiKey');
                setLoading(false);
                setError('');
                return;
            }
            onCancel();
            return;
        }

        if (step === 'provider') {
            const outcome = providerSearch.handleSearchKey(input, key);
            if (outcome === 'query_changed') {
                setProviderIndex(0);
                return;
            }
            if (outcome === 'handled') {
                return;
            }
            if (key.upArrow && providerIndex > 0) {
                setProviderIndex(providerIndex - 1);
            }
            if (key.downArrow && providerIndex < filteredProviders.length - 1) {
                setProviderIndex(providerIndex + 1);
            }
            if (key.return) {
                const provider = filteredProviders[providerIndex];
                if (!provider) return;
                handleProviderSelect(provider);
            }
        }
    });

    // Step done: full viewport model selector
    if (step === 'done') {
        return (
            <ModelSelector
                models={models}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
                title={`Select a default model for ${resolvedDisplayName || resolvedName}:`}
                titleColor={BRAND.gold}
                actionVerb="select"
                borderStyle="single"
                borderLeft={false}
                borderRight={false}
                borderColor={BRAND.amber}
                paddingX={1}
                paddingY={1}
                onSelect={(m) => finalize(m.name)}
                onCancel={() => setStep('apiKey')}
            />
        );
    }

    return (
        <Box
            flexDirection="column"
            borderStyle="single"
            borderLeft={false}
            borderRight={false}
            borderColor={BRAND.amber}
            paddingX={1}
            width="100%"
        >
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={BRAND.gold}>Add Provider</Text>
            </Box>
            <Text color="gray">Register an OpenAI-compatible endpoint (Groq, OpenRouter, LM Studio, ...)</Text>

            {step === 'provider' && (() => {
                const visibleCount = Math.max(5, (terminalHeight || 24) - 9);
                let startIndex = 0;
                if (filteredProviders.length > visibleCount) {
                    startIndex = providerIndex - Math.floor(visibleCount / 2);
                    if (startIndex < 0) startIndex = 0;
                    if (startIndex > filteredProviders.length - visibleCount) {
                        startIndex = Math.max(0, filteredProviders.length - visibleCount);
                    }
                }
                const visibleProviders = filteredProviders.slice(startIndex, startIndex + visibleCount);

                return (
                    <Box flexDirection="column" marginTop={0}>
                        <SearchField
                            query={providerSearch.query}
                            isSearching={providerSearch.isSearching}
                            placeholder="search providers"
                            matchCount={filteredProviders.length}
                            totalCount={presets.length}
                        />

                        <Box flexDirection="column" paddingY={0}>
                            {filteredProviders.length === 0 ? (
                                <Text color={BRAND.butter}>No providers match "{providerSearch.query}".</Text>
                            ) : (
                                visibleProviders.map((p, i) => {
                                    const realIndex = startIndex + i;
                                    const isSelected = realIndex === providerIndex;
                                    const nameColWidth = Math.min(28, Math.max(16, (terminalWidth || 80) - 45));
                                    const env = detectEnvForProvider(p.name);
                                    const maxDescWidth = Math.max(15, (terminalWidth || 80) - nameColWidth - 10);
                                    const desc = p.description
                                        ? (p.description.length > maxDescWidth ? p.description.slice(0, maxDescWidth - 1) + '…' : p.description)
                                        : '';

                                    return (
                                        <Box key={p.name} flexDirection="row">
                                            <Text color={isSelected ? BRAND.gold : 'gray'} bold={isSelected}>
                                                {isSelected ? '› ' : '  '}
                                            </Text>
                                            <Box width={nameColWidth}>
                                                <Text {...(isSelected ? { color: BRAND.gold } : {})} bold={isSelected}>
                                                    {p.displayName}
                                                </Text>
                                            </Box>
                                            {desc ? (
                                                <Text color="gray" dimColor>{desc}</Text>
                                            ) : null}
                                            {env?.envKeyValue && (
                                                <Text color={BRAND.berry}> (key in {env.envKeyName})</Text>
                                            )}
                                        </Box>
                                    );
                                })
                            )}
                        </Box>

                        <Box marginTop={0}>
                            <Text color="gray">
                                ↑↓ navigate · <Text bold color={BRAND.baked}>Enter</Text> select · <Text bold color={BRAND.gold}>/</Text> search · <Text bold color={BRAND.danger}>Esc</Text> cancel ({providerIndex + 1}/{filteredProviders.length})
                            </Text>
                        </Box>
                    </Box>
                );
            })()}

            {step === 'name' && (
                <Box flexDirection="column" marginTop={1}>
                    <Text bold color={BRAND.gold}>Provider name:</Text>
                    <Text color="gray">A unique identifier (e.g. lmstudio, localai, vllm)</Text>
                    <Box marginY={1}>
                        <Text color={BRAND.gold} bold>{'› '}</Text>
                        <TextInput
                            key="name"
                            placeholder="lmstudio"
                            onChange={(value) => { setNameInput(value); setError(''); }}
                            onSubmit={handleNameSubmit}
                        />
                    </Box>
                    <Text color="gray">Enter to continue · Esc back</Text>
                </Box>
            )}

            {step === 'baseUrl' && (
                <Box flexDirection="column" marginTop={1}>
                    <Text bold color={BRAND.gold}>Base URL ({resolvedDisplayName || resolvedName}):</Text>
                    <Text color="gray">OpenAI-compatible endpoint. Leave blank for default ({resolvedBaseUrl || defaultBaseUrlFor(resolvedName)}).</Text>
                    <Box marginY={1}>
                        <Text color={BRAND.gold} bold>{'› '}</Text>
                        <TextInput
                            key="baseUrl"
                            placeholder={resolvedBaseUrl || defaultBaseUrlFor(resolvedName)}
                            onChange={(value) => { setBaseUrlInput(value); setError(''); }}
                            onSubmit={handleBaseUrlSubmit}
                        />
                    </Box>
                    <Text color="gray">Enter to continue · Esc back</Text>
                </Box>
            )}

            {step === 'apiKey' && (() => {
                const detected = detectEnvForProvider(resolvedName);
                return (
                    <Box flexDirection="column" marginTop={1}>
                        <Text bold color={BRAND.gold}>API key ({resolvedDisplayName || resolvedName}):</Text>
                        {detected?.envKeyValue ? (
                            <Text color={BRAND.gold}>
                                Detected in {detected.envKeyName} ({maskKey(detected.envKeyValue)}). Press Enter to use, or enter a new key:
                            </Text>
                        ) : (
                            <Text color="gray">Stored in config.json. Leave blank if not required by your local endpoint.</Text>
                        )}
                        <Box marginY={1}>
                            <Text color={BRAND.gold} bold>{'› '}</Text>
                            <TextInput
                                key="apiKey"
                                placeholder={detected?.envKeyValue ? `[Use ${detected.envKeyName}]` : "sk-... (optional)"}
                                onChange={(value) => { setApiKeyInput(value); setError(''); }}
                                onSubmit={handleApiKeySubmit}
                            />
                        </Box>
                        <Text color="gray">Enter to test connection · Esc back</Text>
                    </Box>
                );
            })()}

            {step === 'test' && loading && (
                <Box flexDirection="column" marginY={1}>
                    <Text color={BRAND.butter}>Testing connection to {resolvedBaseUrl || defaultBaseUrlFor(resolvedName)}…</Text>
                    <Text color="gray">Fetching models from endpoint. Esc to cancel.</Text>
                </Box>
            )}

            {step === 'customModels' && (
                <Box flexDirection="column" marginTop={1}>
                    <Text bold color={BRAND.butter}>Failed to auto-detect models. Enter models manually:</Text>
                    <Text color="gray">Comma-separated list (e.g. llama-3.1-70b, mixtral-8x7b)</Text>
                    <Box marginY={1}>
                        <Text color={BRAND.gold} bold>{'› '}</Text>
                        <TextInput
                            key="customModels"
                            placeholder="model-a, model-b"
                            onChange={(value) => { setCustomModelsInput(value); setError(''); }}
                            onSubmit={handleCustomModelsSubmit}
                        />
                    </Box>
                    <Text color="gray">Enter to confirm · Esc back</Text>
                </Box>
            )}

            {error && (
                <Box flexDirection="column" marginTop={1}>
                    <Text color={BRAND.danger}>{error}</Text>
                </Box>
            )}
        </Box>
    );
}
