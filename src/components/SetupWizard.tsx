import React, { useState, useCallback, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import { getProvider, registerProvider } from '../providers/registry.js';
import { OpenAIProvider } from '../providers/openai.js';
import type { AppConfig } from '../config.js';
import {
    defaultBaseUrlFor,
    withProviderEntry,
    detectEnvForProvider,
    maskKey,
    WIZARD_PRESETS,
    getAvailablePresets,
    type ProviderPreset,
    type DetectedEnvInfo,
} from '../helpers/providerSetup.js';
import { getRegistryProviderModels } from '../helpers/providerRegistry.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import { ModelSelector } from './ModelSelector.js';
import { CroissantStatus } from './ui/CroissantStatus.js';
import { BRAND } from '../constants/theme.js';

interface SetupWizardProps {
    existingConfig?: AppConfig | null;
    onComplete: (config: AppConfig) => void;
    onCancel?: () => void;
}

type Step =
    | 'provider'
    | 'envKeyConfirm'
    | 'providerName'
    | 'baseUrl'
    | 'apiKey'
    | 'testing'
    | 'testFailed'
    | 'customModels'
    | 'model'
    | 'done';

type SetupModel = { name: string; displayName?: string };

const presetSearchTerms = (p: ProviderPreset): readonly (string | undefined)[] => [
    p.name,
    p.displayName,
    p.description,
    p.name === 'custom' ? 'add custom provider openAI' : undefined,
];

export function SetupWizard({ existingConfig, onComplete, onCancel }: SetupWizardProps) {
    const [step, setStep] = useState<Step>('provider');
    const [selectedPreset, setSelectedPreset] = useState<ProviderPreset | null>(null);
    const [selectedProvider, setSelectedProvider] = useState('');
    const [providerDisplayName, setProviderDisplayName] = useState('');
    const [providerNameInput, setProviderNameInput] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [baseUrl, setBaseUrl] = useState('');
    const [customModelsInput, setCustomModelsInput] = useState('');
    const [detectedEnv, setDetectedEnv] = useState<DetectedEnvInfo | null>(null);
    const [models, setModels] = useState<SetupModel[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [providerIndex, setProviderIndex] = useState(0);
    const [failedOptionIndex, setFailedOptionIndex] = useState(0);

    const { columns: termWidth, rows: termHeight } = useTerminalSize();

    const presets = React.useMemo(() => getAvailablePresets(), []);
    const providerSearch = useListSearch(presets, presetSearchTerms);
    const filteredProviders = providerSearch.filteredItems;

    // Keep the selection valid when the filter changes.
    useEffect(() => {
        setProviderIndex((prev) => Math.min(prev, Math.max(0, filteredProviders.length - 1)));
    }, [filteredProviders.length]);

    const fetchModels = useCallback(async (providerName: string, key?: string, base?: string) => {
        setLoading(true);
        setStep('testing');
        setError('');
        try {
            const provider = getProvider(providerName);
            let providerConfig: any;
            if (key || base) {
                providerConfig = {};
                if (key) providerConfig.apiKey = key;
                if (base) providerConfig.baseUrl = base;
            }
            // Timeout after 8s so connection attempts never hang
            const modelList = await Promise.race([
                provider.listModels(providerConfig, { purpose: 'chat' }),
                new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Connection timed out after 8s')), 8000)
                ),
            ]);
            if (!modelList || modelList.length === 0) {
                setError('No models found. Please check your configuration or enter custom models.');
                setStep('testFailed');
                return;
            }
            setModels(modelList);
            setStep('model');
        } catch (err: any) {
            let msg = err?.message || 'Failed to connect to provider';
            if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
                msg = `Could not connect to ${base || defaultBaseUrlFor(providerName)} (${msg})`;
            }
            setError(msg);
            setStep('testFailed');
        } finally {
            setLoading(false);
        }
    }, []);

    const handleProviderSelect = useCallback((preset: ProviderPreset) => {
        setError('');
        setSelectedPreset(preset);
        setSelectedProvider(preset.name);
        setProviderDisplayName(preset.displayName);

        if (preset.isCustom && preset.name !== 'custom') {
            const newProvider = new OpenAIProvider();
            newProvider.name = preset.name;
            newProvider.displayName = preset.displayName;
            registerProvider(preset.name, newProvider);
        }

        if (preset.name === 'custom') {
            setStep('providerName');
            return;
        }

        const detected = detectEnvForProvider(preset.name);
        if (detected?.envKeyValue) {
            setDetectedEnv(detected);
            if (detected.baseUrl) setBaseUrl(detected.baseUrl);
            else if (preset.defaultBaseUrl) setBaseUrl(preset.defaultBaseUrl);
            setStep('envKeyConfirm');
            return;
        }

        if (preset.name === 'ollama') {
            const url = detected?.baseUrl || preset.defaultBaseUrl || defaultBaseUrlFor('ollama');
            setBaseUrl(url);
            fetchModels('ollama', undefined, url);
            return;
        }

        if (preset.defaultBaseUrl) {
            setBaseUrl(preset.defaultBaseUrl);
        } else {
            setBaseUrl(defaultBaseUrlFor(preset.name));
        }

        setStep('apiKey');
    }, [fetchModels]);

    const handleUseDetectedKey = useCallback(() => {
        if (!detectedEnv) return;
        setApiKey(detectedEnv.envKeyValue);
        const url = detectedEnv.baseUrl || baseUrl || (selectedPreset?.defaultBaseUrl) || undefined;
        fetchModels(selectedProvider, detectedEnv.envKeyValue, url);
    }, [detectedEnv, baseUrl, selectedPreset, selectedProvider, fetchModels]);

    const handleProviderNameSubmit = useCallback((value: string) => {
        const customName = value.trim();
        if (!customName) {
            setError('Please enter a provider name.');
            return;
        }
        const slug = customName.toLowerCase().replace(/\s+/g, '-');
        setSelectedProvider(slug);
        setProviderDisplayName(customName);

        const newProvider = new OpenAIProvider();
        newProvider.name = slug;
        newProvider.displayName = customName;
        registerProvider(slug, newProvider);

        setError('');
        setStep('baseUrl');
    }, []);

    const handleApiKeySubmit = useCallback((value: string) => {
        const trimmed = value.trim();
        if (!trimmed) {
            setError('API key cannot be empty.');
            return;
        }
        setApiKey(trimmed);
        setError('');
        fetchModels(selectedProvider, trimmed, baseUrl.trim() || undefined);
    }, [baseUrl, selectedProvider, fetchModels]);

    const handleBaseUrlSubmit = useCallback((value: string) => {
        const defaultUrl = defaultBaseUrlFor(selectedProvider);
        const finalUrl = value.trim() || baseUrl || defaultUrl;
        setBaseUrl(finalUrl);
        setError('');
        if (selectedProvider === 'ollama') {
            fetchModels(selectedProvider, undefined, finalUrl);
        } else if (apiKey.trim()) {
            fetchModels(selectedProvider, apiKey.trim(), finalUrl);
        } else {
            setStep('apiKey');
        }
    }, [apiKey, baseUrl, selectedProvider, fetchModels]);

    const handleCustomModelsSubmit = useCallback((value: string) => {
        const trimmed = value.trim();
        if (!trimmed) {
            setError('Please enter at least one model name.');
            return;
        }
        const parsedModels = trimmed
            .split(',')
            .map((m) => m.trim())
            .filter(Boolean)
            .map((m) => ({ name: m, displayName: m }));
        if (parsedModels.length === 0) {
            setError('Please enter at least one valid model name.');
            return;
        }
        setModels(parsedModels);
        setError('');
        setStep('model');
    }, []);

    const handleRetry = useCallback(() => {
        fetchModels(selectedProvider, apiKey || undefined, baseUrl || undefined);
    }, [selectedProvider, apiKey, baseUrl, fetchModels]);

    useInput((input, key) => {
        if (step === 'model') return;

        // Escape: universal back navigation
        if (key.escape) {
            if (step === 'provider') {
                if (providerSearch.query) {
                    providerSearch.clearSearch();
                } else {
                    onCancel?.();
                }
                return;
            }
            if (step === 'envKeyConfirm' || step === 'apiKey' || step === 'providerName') {
                setStep('provider');
                setError('');
                return;
            }
            if (step === 'baseUrl') {
                if (selectedPreset?.name === 'custom') {
                    setStep('providerName');
                } else {
                    setStep('provider');
                }
                setError('');
                return;
            }
            if (step === 'testing') {
                setStep('provider');
                setLoading(false);
                setError('');
                return;
            }
            if (step === 'testFailed' || step === 'customModels') {
                setStep('provider');
                setError('');
                return;
            }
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

        if (step === 'envKeyConfirm') {
            if (key.return || input === '1') {
                handleUseDetectedKey();
            } else if (input === '2' || key.downArrow) {
                setStep('apiKey');
            }
        }

        if (step === 'testFailed') {
            const hasRegModels = getRegistryProviderModels(selectedProvider).length > 0;
            if (hasRegModels) {
                if (input === '1') handleRetry();
                else if (input === '2') setStep('baseUrl');
                else if (input === '3') {
                    const regModels = getRegistryProviderModels(selectedProvider);
                    setModels(regModels.map((m) => ({ name: m, displayName: m })));
                    setError('');
                    setStep('model');
                }
                else if (input === '4') setStep('customModels');
                else if (input === '5') setStep('provider');

                const maxIndex = 4;
                if (key.upArrow && failedOptionIndex > 0) {
                    setFailedOptionIndex(failedOptionIndex - 1);
                }
                if (key.downArrow && failedOptionIndex < maxIndex) {
                    setFailedOptionIndex(failedOptionIndex + 1);
                }
                if (key.return) {
                    if (failedOptionIndex === 0) handleRetry();
                    else if (failedOptionIndex === 1) setStep('baseUrl');
                    else if (failedOptionIndex === 2) {
                        const regModels = getRegistryProviderModels(selectedProvider);
                        setModels(regModels.map((m) => ({ name: m, displayName: m })));
                        setError('');
                        setStep('model');
                    }
                    else if (failedOptionIndex === 3) setStep('customModels');
                    else if (failedOptionIndex === 4) setStep('provider');
                }
            } else {
                if (input === '1') handleRetry();
                else if (input === '2') setStep('baseUrl');
                else if (input === '3') setStep('customModels');
                else if (input === '4') setStep('provider');

                const maxIndex = 3;
                if (key.upArrow && failedOptionIndex > 0) {
                    setFailedOptionIndex(failedOptionIndex - 1);
                }
                if (key.downArrow && failedOptionIndex < maxIndex) {
                    setFailedOptionIndex(failedOptionIndex + 1);
                }
                if (key.return) {
                    if (failedOptionIndex === 0) handleRetry();
                    else if (failedOptionIndex === 1) setStep('baseUrl');
                    else if (failedOptionIndex === 2) setStep('customModels');
                    else if (failedOptionIndex === 3) setStep('provider');
                }
            }
        }
    });

    const innerPadY = (termHeight || 24) < 28 ? 0 : 1;
    const headerMargin = (termHeight || 24) < 24 ? 0 : 1;
    const footerMargin = (termHeight || 24) < 26 ? 0 : 1;

    // Keep width within terminal bounds (avoiding line wrapping that multiplies vertical height)
    const availableWidth = (termWidth || 80) - 2;
    const width = Math.min(76, Math.max(36, availableWidth));
    const isNarrow = width < 60;

    const getStepNumber = () => {
        if (step === 'provider') return 1;
        if (step === 'model' || step === 'done') return 3;
        return 2;
    };

    return (
        <Box flexDirection="column" width={width} paddingX={1}>
            <Box
                flexDirection="column"
                borderStyle="round"
                borderColor={BRAND.amber}
                paddingX={isNarrow ? 1 : 2}
                paddingY={innerPadY}
            >
                {/* Stepper Header */}
                <Box flexDirection="column" marginBottom={headerMargin}>
                    <Box flexDirection="row" justifyContent="space-between">
                        <Text bold color={BRAND.gold}>Cuasoh Code setup</Text>
                        <Text color="gray">Step {getStepNumber()} of 3</Text>
                    </Box>
                    <Box flexDirection="row" gap={1} marginTop={0}>
                        <Text color={getStepNumber() === 1 ? BRAND.gold : BRAND.baked} bold={getStepNumber() === 1}>
                            {getStepNumber() > 1 ? '✔' : '●'} 1. Provider
                        </Text>
                        <Text color="gray">──</Text>
                        <Text
                            color={getStepNumber() === 2 ? BRAND.gold : getStepNumber() > 2 ? BRAND.baked : 'gray'}
                            bold={getStepNumber() === 2}
                        >
                            {getStepNumber() > 2 ? '✔' : getStepNumber() === 2 ? '●' : '○'} {isNarrow ? '2. Configure' : '2. Configure & Auth'}
                        </Text>
                        <Text color="gray">──</Text>
                        <Text color={getStepNumber() === 3 ? BRAND.gold : 'gray'} bold={getStepNumber() === 3}>
                            {getStepNumber() === 3 ? '●' : '○'} 3. Model
                        </Text>
                    </Box>
                </Box>

                {/* Step 1: Provider Selection */}
                {step === 'provider' && (() => {
                    const itemHeight = 2;
                    // Overhead breakdown:
                    // - Inner Box border: 2 lines (top + bottom)
                    // - Inner Box paddingY: innerPadY * 2
                    // - Stepper Header: 2 lines + headerMargin
                    // - "Select your AI provider:" title: 1 line
                    // - SearchField: 1 line
                    // - Scroll indicators (up and/or down): 2 lines reserved
                    // - Navigation footer: 1 line + footerMargin
                    const providerOverhead = 2 + (innerPadY * 2) + (2 + headerMargin) + 1 + 1 + 2 + (1 + footerMargin);
                    // Reserve 1 line buffer so total rendered lines stays strictly within terminal rows
                    const availableLines = Math.max(itemHeight * 2, (termHeight || 24) - providerOverhead - 1);
                    const visibleCount = Math.max(2, Math.floor(availableLines / itemHeight));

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
                        <Box flexDirection="column">
                            <Text bold color={BRAND.gold}>Select your AI provider:</Text>
                            <SearchField
                                query={providerSearch.query}
                                isSearching={providerSearch.isSearching}
                                placeholder="search providers"
                                matchCount={filteredProviders.length}
                                totalCount={presets.length}
                            />
                            {filteredProviders.length === 0 ? (
                                <Text color={BRAND.butter}>No providers match "{providerSearch.query}".</Text>
                            ) : (
                                <Box flexDirection="column">
                                    {startIndex > 0 && (
                                        <Text color="gray" dimColor>  ↑ {startIndex} more above...</Text>
                                    )}
                                    {visibleProviders.map((p, i) => {
                                        const realIndex = startIndex + i;
                                        const env = detectEnvForProvider(p.name);
                                        const isSelected = realIndex === providerIndex;
                                        return (
                                            <Box key={p.name} flexDirection="column" marginY={0}>
                                                <Box flexDirection="row">
                                                    <Text {...(isSelected ? { color: BRAND.gold } : {})} bold={isSelected} wrap="truncate-end">
                                                        {isSelected ? '› ' : '  '}{p.displayName}
                                                    </Text>
                                                    {env?.envKeyValue && (
                                                        <Text color={BRAND.berry} wrap="truncate-end"> (key in {env.envKeyName})</Text>
                                                    )}
                                                    {p.name === 'ollama' && !env?.envKeyValue && (
                                                        <Text color="gray" wrap="truncate-end"> (local default)</Text>
                                                    )}
                                                </Box>
                                                {p.description && (
                                                    <Box paddingLeft={4}>
                                                        <Text color="gray" dimColor wrap="truncate-end">{p.description}</Text>
                                                    </Box>
                                                )}
                                            </Box>
                                        );
                                    })}
                                    {startIndex + visibleCount < filteredProviders.length && (
                                        <Text color="gray" dimColor>  ↓ {filteredProviders.length - (startIndex + visibleCount)} more below...</Text>
                                    )}
                                </Box>
                            )}
                            <Box marginTop={footerMargin}>
                                <Text color="gray" wrap="truncate-end">
                                    {isNarrow
                                        ? '↑/↓ Move · Enter Select · / Search · Esc Back'
                                        : '↑/↓ Navigate · Enter Select · / Search · Esc Back/Clear'}
                                </Text>
                            </Box>
                        </Box>
                    );
                })()}

                {/* Step 2a: Environment Key Confirmation */}
                {step === 'envKeyConfirm' && detectedEnv && (
                    <Box flexDirection="column">
                        <Text bold color={BRAND.baked}>API Key detected in environment</Text>
                        <Box marginY={headerMargin} flexDirection="column" paddingX={1} borderStyle="single" borderColor="gray">
                            <Text wrap="truncate-end">
                                Variable: <Text color={BRAND.gold} bold>{detectedEnv.envKeyName}</Text>
                            </Text>
                            <Text wrap="truncate-end">
                                Key:      <Text color="gray">{maskKey(detectedEnv.envKeyValue)}</Text>
                            </Text>
                        </Box>
                        <Text color={BRAND.gold} bold>[1] Use detected key (Press Enter)</Text>
                        <Text>[2] Enter a different API key</Text>
                        <Box marginTop={footerMargin}>
                            <Text color="gray" wrap="truncate-end">Press Enter or 1 to use · 2 to enter manually · Esc back</Text>
                        </Box>
                    </Box>
                )}

                {/* Step 2b: Provider Name (for custom) */}
                {step === 'providerName' && (
                    <Box flexDirection="column">
                        <Text bold color={BRAND.gold}>Custom Provider Name:</Text>
                        <Text color="gray">Enter a name for this custom provider (e.g. LocalAI, LM Studio, vLLM)</Text>
                        <Box marginY={1}>
                            <Text color={BRAND.gold} bold>{'› '}</Text>
                            <TextInput
                                key="providerName"
                                placeholder="LocalAI"
                                onChange={(value) => setProviderNameInput(value)}
                                onSubmit={handleProviderNameSubmit}
                            />
                        </Box>
                        <Text color="gray">Enter to confirm · Esc back</Text>
                    </Box>
                )}

                {/* Step 2c: Base URL */}
                {step === 'baseUrl' && (
                    <Box flexDirection="column">
                        <Text bold color={BRAND.gold}>API Base URL (optional):</Text>
                        <Text color="gray">
                            {selectedProvider === 'ollama'
                                ? 'For custom Ollama host (default: http://localhost:11434)'
                                : `Endpoint URL (default: ${defaultBaseUrlFor(selectedProvider)})`}
                        </Text>
                        <Box marginY={1}>
                            <Text color={BRAND.gold} bold>{'› '}</Text>
                            <TextInput
                                key="baseUrl"
                                placeholder={baseUrl || defaultBaseUrlFor(selectedProvider)}
                                onChange={(value) => setBaseUrl(value)}
                                onSubmit={handleBaseUrlSubmit}
                            />
                        </Box>
                        <Text color="gray">Enter to submit (blank uses default) · Esc back</Text>
                    </Box>
                )}

                {/* Step 2d: API Key (Masked PasswordInput) */}
                {step === 'apiKey' && (
                    <Box flexDirection="column">
                        <Text bold color={BRAND.gold}>API Key for {providerDisplayName || selectedProvider}:</Text>
                        <Text color="gray">Enter your API key (input is masked for security):</Text>
                        <Box marginY={1}>
                            <Text color={BRAND.gold} bold>{'› '}</Text>
                            <TextInput
                                key="apiKey"
                                mask="*"
                                placeholder="sk-..."
                                onSubmit={handleApiKeySubmit}
                            />
                        </Box>
                        <Text color="gray">Enter to submit · Esc back</Text>
                    </Box>
                )}

                {/* Step 2e: Testing Connection */}
                {step === 'testing' && (
                    <Box flexDirection="column" paddingY={1}>
                        <Box flexDirection="row" gap={1} alignItems="center">
                            <CroissantStatus mode="proofing" animated />
                            <Text color={BRAND.gold} bold>Warming up connection to {providerDisplayName || selectedProvider}…</Text>
                        </Box>
                        <Text color="gray" dimColor>Fetching available models from endpoint</Text>
                    </Box>
                )}

                {/* Step 2f: Connection Failed Diagnostic */}
                {step === 'testFailed' && (() => {
                    const regModels = getRegistryProviderModels(selectedProvider);
                    const options = regModels.length > 0
                        ? [
                            'Retry connection',
                            `Change Base URL (current: ${baseUrl || defaultBaseUrlFor(selectedProvider)})`,
                            `Use models from public registry (${regModels.length} models)`,
                            'Enter model names manually',
                            'Choose a different provider',
                        ]
                        : [
                            'Retry connection',
                            `Change Base URL (current: ${baseUrl || defaultBaseUrlFor(selectedProvider)})`,
                            'Enter model names manually',
                            'Choose a different provider',
                        ];

                    return (
                        <Box flexDirection="column">
                            <Text color={BRAND.danger} bold>✖ Connection failed</Text>
                            {error && (
                                <Box marginY={headerMargin} paddingX={1} borderStyle="single" borderColor={BRAND.danger}>
                                    <Text color={BRAND.butter} wrap="truncate-end">{error}</Text>
                                </Box>
                            )}
                            <Text bold>Troubleshooting options:</Text>
                            {options.map((opt, i) => (
                                <Text key={i} color={failedOptionIndex === i ? BRAND.gold : 'gray'} bold={failedOptionIndex === i} wrap="truncate-end">
                                    {failedOptionIndex === i ? '› ' : '  '}[{i + 1}] {opt}
                                </Text>
                            ))}
                            <Box marginTop={footerMargin}>
                                <Text color="gray" wrap="truncate-end">Press 1-{options.length} or ↑/↓ and Enter · Esc to return to provider list</Text>
                            </Box>
                        </Box>
                    );
                })()}

                {/* Step 2g: Custom Models Fallback */}
                {step === 'customModels' && (
                    <Box flexDirection="column">
                        <Text bold color={BRAND.butter}>Enter Model Names:</Text>
                        <Text color="gray">Comma-separated list (e.g. gpt-4o, gpt-4o-mini, deepseek-chat)</Text>
                        <Box marginY={1}>
                            <Text color={BRAND.gold} bold>{'› '}</Text>
                            <TextInput
                                placeholder="gpt-4o, gpt-4o-mini"
                                onChange={(value) => setCustomModelsInput(value)}
                                onSubmit={handleCustomModelsSubmit}
                            />
                        </Box>
                        <Text color="gray">Enter to confirm · Esc back</Text>
                    </Box>
                )}

                {/* Step 3: Model Selection */}
                {step === 'model' && (() => {
                    const modelOverhead = 2 + (innerPadY * 2) + (2 + headerMargin) + 3;
                    const maxModelCount = Math.max(3, (termHeight || 24) - modelOverhead - 1);
                    return (
                        <ModelSelector
                            models={models}
                            terminalHeight={termHeight}
                            terminalWidth={width - (isNarrow ? 4 : 6)}
                            maxVisibleCount={maxModelCount}
                            listPaddingY={0}
                            title={`Select a model for ${providerDisplayName || selectedProvider}:`}
                            borderStyle="none"
                            paddingX={0}
                            paddingY={0}
                            onSelect={(model) => {
                                setStep('done');
                                const config = withProviderEntry(existingConfig, selectedProvider);
                                config.activeProvider = selectedProvider;
                                config.model = model.name;
                                config.providers[selectedProvider] = {
                                    ...config.providers[selectedProvider],
                                    ...(apiKey ? { apiKey } : {}),
                                    ...(baseUrl ? { baseUrl } : {}),
                                    ...(customModelsInput ? { customModels: customModelsInput } : {}),
                                };
                                onComplete(config);
                            }}
                            onCancel={() => setStep('provider')}
                        />
                    );
                })()}
            </Box>
        </Box>
    );
}
