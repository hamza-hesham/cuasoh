import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { TextInput } from '@inkjs/ui';
import { listProviders, isProviderConfigured, getProvider, registerProvider } from '../providers/registry.js';
import { OpenAIProvider } from '../providers/openai.js';
import type { AppConfig } from '../config.js';
import { defaultBaseUrlFor, withProviderEntry } from '../helpers/providerSetup.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';

interface SetupWizardProps {
    existingConfig?: AppConfig | null;
    onComplete: (config: AppConfig) => void;
}

type Step = 'provider' | 'providerName' | 'apiKey' | 'baseUrl' | 'customModels' | 'model' | 'done';

export function SetupWizard({ existingConfig, onComplete }: SetupWizardProps) {
    const [step, setStep] = useState<Step>('provider');
    const [selectedProvider, setSelectedProvider] = useState('');
    const [providerNameInput, setProviderNameInput] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [baseUrl, setBaseUrl] = useState('');
    const [customModelsInput, setCustomModelsInput] = useState('');
    const [providers] = useState(listProviders());
    const [models, setModels] = useState<{ name: string; displayName?: string }[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [providerIndex, setProviderIndex] = useState(0);
    const [modelIndex, setModelIndex] = useState(0);

    const { columns: termWidth, rows: termHeight } = useTerminalSize();

    useInput((_input, key) => {
        if (step === 'provider') {
            if (key.upArrow && providerIndex > 0) {
                setProviderIndex(providerIndex - 1);
            }
            if (key.downArrow && providerIndex < providers.length - 1) {
                setProviderIndex(providerIndex + 1);
            }
            if (key.return) {
                const provider = providers[providerIndex];
                if (!provider) return;
                setSelectedProvider(provider.name);
                const configured = isProviderConfigured(provider.name);
                if (configured) {
                    fetchModels(provider.name, undefined, undefined);
                } else if (provider.name === 'ollama') {
                    setStep('baseUrl');
                } else if (provider.name === 'openai') {
                    setStep('providerName');
                } else {
                    setStep('apiKey');
                }
            }
        }

        if (step === 'model') {
            if (key.upArrow && modelIndex > 0) {
                setModelIndex(modelIndex - 1);
            }
            if (key.downArrow && modelIndex < models.length - 1) {
                setModelIndex(modelIndex + 1);
            }
            if (key.return) {
                const model = models[modelIndex];
                if (!model) return;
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
            }
        }
    });

    const fetchModels = useCallback(async (providerName: string, key?: string, base?: string) => {
        setLoading(true);
        setError('');
        try {
            const provider = getProvider(providerName);
            let providerConfig: any;
            if (key || base) {
                providerConfig = {};
                if (key) providerConfig.apiKey = key;
                if (base) providerConfig.baseUrl = base;
            }
            const modelList = await provider.listModels(providerConfig);
            if (modelList.length === 0) {
                setError('No models found. Please check your configuration.');
                setLoading(false);
                return;
            }
            setModels(modelList);
            setStep('model');
        } catch (err: any) {
            try {
                const provider = getProvider(providerName);
                if (providerName === 'openai' || provider instanceof OpenAIProvider) {
                    setStep('customModels');
                    setLoading(false);
                    return;
                }
            } catch {}
            setError(`Failed to fetch models: ${err.message}`);
        }
        setLoading(false);
    }, []);

    const handleProviderNameSubmit = useCallback(() => {
        const customName = providerNameInput.trim().toLowerCase();
        if (!customName) {
            setError('Please enter a provider name.');
            return;
        }
        setSelectedProvider(customName);
        const newProvider = new OpenAIProvider();
        newProvider.name = customName;
        newProvider.displayName = providerNameInput.trim();
        registerProvider(customName, newProvider);

        setError('');
        setStep('baseUrl');
    }, [providerNameInput]);

    const handleApiKeySubmit = useCallback(() => {
        if (!apiKey.trim()) return;
        fetchModels(selectedProvider, apiKey.trim(), baseUrl.trim() || undefined);
    }, [apiKey, baseUrl, selectedProvider, fetchModels]);

    const handleCustomModelsSubmit = useCallback(() => {
        if (!customModelsInput.trim()) {
            setError('Please enter at least one model name.');
            return;
        }
        const parsedModels = customModelsInput.split(',').map(m => m.trim()).filter(Boolean).map(m => ({ name: m, displayName: m }));
        if (parsedModels.length === 0) {
            setError('Please enter at least one valid model name.');
            return;
        }
        setModels(parsedModels);
        setError('');
        setStep('model');
    }, [customModelsInput]);

    const handleBaseUrlSubmit = useCallback(() => {
        const defaultUrl = defaultBaseUrlFor(selectedProvider);
        setBaseUrl(baseUrl.trim() || defaultUrl);
        if (selectedProvider === 'ollama') {
            fetchModels(selectedProvider, undefined, baseUrl.trim() || defaultUrl);
        } else if (apiKey.trim()) {
            fetchModels(selectedProvider, apiKey.trim(), baseUrl.trim() || defaultUrl);
        } else {
            setStep('apiKey');
        }
    }, [apiKey, baseUrl, selectedProvider, fetchModels]);

    const width = 60;

    return (
        <Box flexDirection="column" width={width} paddingX={1}>
            <Box flexDirection="column" borderStyle="single" borderColor="cyan" paddingX={1} paddingY={1}>
                <Text bold color="cyan">Welcome to lite-code</Text>
                <Text color="gray">Let's set up your AI provider.</Text>
                <Text> </Text>

                {step === 'provider' && (
                    <Box flexDirection="column">
                        <Text bold color="green">Select a provider:</Text>
                        {providers.map((p, i) => (
                            <Text key={p.name} color={i === providerIndex ? 'green' : 'gray'} bold={i === providerIndex}>
                                {i === providerIndex ? '> ' : '  '}{p.displayName}
                            </Text>
                        ))}
                        <Text color="gray">Use up/down arrows and Enter to select</Text>
                    </Box>
                )}

                {step === 'providerName' && (
                    <Box flexDirection="column">
                        <Text bold color="green">Provider Name:</Text>
                        <Text color="gray">Enter a name for this custom provider (e.g. Groq)</Text>
                        <Box>
                            <Text color="green" bold>{'> '}</Text>
                            <TextInput
                                placeholder="Groq"
                                onChange={(value) => setProviderNameInput(value)}
                                onSubmit={handleProviderNameSubmit}
                            />
                        </Box>
                    </Box>
                )}

                {step === 'baseUrl' && (
                    <Box flexDirection="column">
                        <Text bold color="green">API Base URL (optional):</Text>
                        <Text color="gray">{selectedProvider === 'ollama' ? 'For custom Ollama host (e.g., http://localhost:11434)' : 'For OpenAI compatible APIs (e.g., http://localhost:11434/v1)'}</Text>
                        <Box>
                            <Text color="green" bold>{'> '}</Text>
                            <TextInput
                                placeholder={defaultBaseUrlFor(selectedProvider)}
                                onChange={(value) => setBaseUrl(value)}
                                onSubmit={handleBaseUrlSubmit}
                            />
                        </Box>
                    </Box>
                )}

                {step === 'apiKey' && (
                    <Box flexDirection="column">
                        <Text bold color="green">API Key:</Text>
                        <Text color="gray">Enter your {selectedProvider} API key</Text>
                        <Box>
                            <Text color="green" bold>{'> '}</Text>
                            <TextInput
                                placeholder="sk-..."
                                onChange={(value) => setApiKey(value)}
                                onSubmit={handleApiKeySubmit}
                            />
                        </Box>
                    </Box>
                )}

                {step === 'customModels' && (
                    <Box flexDirection="column">
                        <Text bold color="yellow">Failed to fetch models. Enter custom models:</Text>
                        <Text color="gray">Comma-separated list (e.g. gpt-4, gpt-3.5-turbo)</Text>
                        <Box>
                            <Text color="green" bold>{'> '}</Text>
                            <TextInput
                                placeholder="gpt-4, gpt-3.5-turbo"
                                onChange={(value) => setCustomModelsInput(value)}
                                onSubmit={handleCustomModelsSubmit}
                            />
                        </Box>
                    </Box>
                )}

                {step === 'model' && loading && (
                    <Text color="yellow">Loading models...</Text>
                )}

                {step === 'model' && !loading && (
                    <Box flexDirection="column" paddingY={1}>
                        <Text bold color="green">Select a model:</Text>
                        <Box flexDirection="column" paddingY={1}>
                            {models.length > 0 && (() => {
                                const visibleCount = Math.max(5, termHeight - 12);
                                const maxModelWidth = Math.max(16, termWidth - 14);
                                const modelLabel = (m: { name: string; displayName?: string }) => {
                                    const s = m.displayName || m.name;
                                    return s.length > maxModelWidth ? s.slice(0, maxModelWidth - 1) + '…' : s;
                                };
                                let startIndex = 0;
                                if (models.length > visibleCount) {
                                    startIndex = modelIndex - Math.floor(visibleCount / 2);
                                    if (startIndex < 0) startIndex = 0;
                                    if (startIndex > models.length - visibleCount) startIndex = models.length - visibleCount;
                                }
                                const visibleModels = models.slice(startIndex, startIndex + visibleCount);
                                return visibleModels.map((m, idx) => {
                                    const actualIndex = startIndex + idx;
                                    return (
                                        <Text key={`${actualIndex}-${m.name}`} color={actualIndex === modelIndex ? 'green' : 'gray'} bold={actualIndex === modelIndex}>
                                            {actualIndex === modelIndex ? '> ' : '  '}{modelLabel(m)}
                                        </Text>
                                    );
                                });
                            })()}
                        </Box>
                        <Text color="gray">Use up/down arrows and Enter to select ({modelIndex + 1}/{models.length})</Text>
                    </Box>
                )}

                {error && (
                    <Box flexDirection="column" marginTop={1}>
                        <Text color="red">{error}</Text>
                        <Text color="gray">Press Escape to exit, or try again</Text>
                    </Box>
                )}
            </Box>
        </Box>
    );
}
