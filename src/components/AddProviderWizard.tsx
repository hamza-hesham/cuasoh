import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { TextInput } from '@inkjs/ui';
import { listProviders } from '../providers/registry.js';
import { OpenAIProvider } from '../providers/openai.js';
import type { AppConfig } from '../config.js';
import type { ProviderConnectionConfig } from '../providers/types.js';
import { defaultBaseUrlFor } from '../helpers/providerSetup.js';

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

type Step = 'name' | 'baseUrl' | 'apiKey' | 'test' | 'customModels' | 'done';

const RESERVED_NAMES = new Set(['ollama', 'openai', 'gemini', 'anthropic', 'system', 'command']);

export function AddProviderWizard({ existingConfig, onComplete, onCancel, terminalHeight, terminalWidth }: AddProviderWizardProps) {
    const [step, setStep] = useState<Step>('name');
    const [nameInput, setNameInput] = useState('');
    const [baseUrlInput, setBaseUrlInput] = useState('');
    const [apiKeyInput, setApiKeyInput] = useState('');
    const [customModelsInput, setCustomModelsInput] = useState('');
    const [resolvedName, setResolvedName] = useState('');
    const [resolvedDisplayName, setResolvedDisplayName] = useState('');
    const [resolvedBaseUrl, setResolvedBaseUrl] = useState('');
    const [resolvedApiKey, setResolvedApiKey] = useState('');
    const [models, setModels] = useState<{ name: string; displayName?: string }[]>([]);
    const [modelIndex, setModelIndex] = useState(0);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const knownProviderNames = new Set(listProviders().map(p => p.name));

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

    const handleNameSubmit = useCallback(() => {
        const validationError = validateName(nameInput);
        if (validationError) {
            setError(validationError);
            return;
        }
        const trimmed = nameInput.trim().toLowerCase().replace(/\s+/g, '-');
        setError('');
        setResolvedName(trimmed);
        setResolvedDisplayName(nameInput.trim());
        setStep('baseUrl');
    }, [nameInput, validateName]);

    const handleBaseUrlSubmit = useCallback(() => {
        const trimmed = baseUrlInput.trim();
        const finalUrl = trimmed || defaultBaseUrlFor(resolvedName);
        setResolvedBaseUrl(finalUrl);
        setError('');
        setStep('apiKey');
    }, [baseUrlInput, resolvedName]);

    const handleApiKeySubmit = useCallback(() => {
        const trimmedKey = apiKeyInput.trim();
        setResolvedApiKey(trimmedKey);
        setError('');
        setStep('test');
        setLoading(true);

        const probeConfig: ProviderConnectionConfig = {};
        if (trimmedKey) probeConfig.apiKey = trimmedKey;
        if (resolvedBaseUrl) probeConfig.baseUrl = resolvedBaseUrl;

        const probe = new OpenAIProvider();
        probe.listModels(probeConfig).then((modelList) => {
            setLoading(false);
            // Duplicate ids break React keys and make rows vanish
            const seen = new Set<string>();
            modelList = modelList.filter(m => m.name && !seen.has(m.name) && seen.add(m.name));
            if (modelList.length === 0) {
                setError('No models returned. You can still save with custom models.');
                setStep('customModels');
                return;
            }
            setModels(modelList);
            setStep('done');
        }).catch((err: any) => {
            setLoading(false);
            setError(`Test failed: ${err.message || String(err)}. You can save with custom models instead.`);
            setStep('customModels');
        });
    }, [apiKeyInput, resolvedBaseUrl]);

    const handleCustomModelsSubmit = useCallback(() => {
        const parsed = Array.from(new Set(
            customModelsInput.split(',').map(m => m.trim()).filter(Boolean)
        ));
        if (parsed.length === 0) {
            setError('Enter at least one model name, or press Escape to cancel.');
            return;
        }
        setError('');
        setModels(parsed.map(m => ({ name: m, displayName: m })));
        setStep('done');
    }, [customModelsInput]);

    useInput((_input, key) => {
        if (key.escape) {
            onCancel();
            return;
        }
        if (step === 'done' && key.return) {
            const m = models[modelIndex];
            if (m) finalize(m.name);
            return;
        }
        if (step === 'done' && key.upArrow && modelIndex > 0) {
            setModelIndex(modelIndex - 1);
            return;
        }
        if (step === 'done' && key.downArrow && modelIndex < models.length - 1) {
            setModelIndex(modelIndex + 1);
            return;
        }
    });

    return (
        <Box
            flexDirection="column"
            borderStyle="single"
            borderLeft={false}
            borderRight={false}
            borderColor="cyan"
            width={terminalWidth - 6}
            height={terminalHeight - 4}
            paddingX={2}
            paddingY={1}
        >
            <Text bold color="cyan">Add a new provider</Text>
            <Text color="gray">Register an OpenAI-compatible endpoint (Groq, OpenRouter, LM Studio, ...)</Text>
            <Text> </Text>

            {step === 'name' && (
                <Box flexDirection="column">
                    <Text bold color="green">Provider name:</Text>
                    <Text color="gray">A unique identifier (e.g. groq, openrouter, lmstudio)</Text>
                    <Box>
                        <Text color="green" bold>{'> '}</Text>
                        <TextInput
                            placeholder="groq"
                            onChange={(value) => { setNameInput(value); setError(''); }}
                            onSubmit={handleNameSubmit}
                        />
                    </Box>
                </Box>
            )}

            {step === 'baseUrl' && (
                <Box flexDirection="column">
                    <Text bold color="green">Base URL:</Text>
                    <Text color="gray">OpenAI-compatible endpoint. Leave blank for the default.</Text>
                    <Box>
                        <Text color="green" bold>{'> '}</Text>
                        <TextInput
                            placeholder={defaultBaseUrlFor(resolvedName)}
                            onChange={(value) => { setBaseUrlInput(value); setError(''); }}
                            onSubmit={handleBaseUrlSubmit}
                        />
                    </Box>
                </Box>
            )}

            {step === 'apiKey' && (
                <Box flexDirection="column">
                    <Text bold color="green">API key (optional):</Text>
                    <Text color="gray">Stored in plaintext in config.json. Leave blank for local servers.</Text>
                    <Box>
                        <Text color="green" bold>{'> '}</Text>
                        <TextInput
                            placeholder="sk-..."
                            onChange={(value) => { setApiKeyInput(value); setError(''); }}
                            onSubmit={handleApiKeySubmit}
                        />
                    </Box>
                </Box>
            )}

            {step === 'test' && loading && (
                <Text color="yellow">Testing connection...</Text>
            )}

            {step === 'customModels' && (
                <Box flexDirection="column">
                    <Text bold color="yellow">Custom models:</Text>
                    <Text color="gray">Comma-separated list (e.g. llama-3.1-70b, mixtral-8x7b)</Text>
                    <Box>
                        <Text color="green" bold>{'> '}</Text>
                        <TextInput
                            placeholder="model-a, model-b"
                            onChange={(value) => { setCustomModelsInput(value); setError(''); }}
                            onSubmit={handleCustomModelsSubmit}
                        />
                    </Box>
                </Box>
            )}

            {step === 'done' && (
                <Box flexDirection="column" paddingY={1}>
                    <Text bold color="green">Select a default model:</Text>
                    <Box flexDirection="column" paddingY={1}>
                        {(() => {
                            const visibleCount = Math.max(5, terminalHeight - 10);
                            const maxModelWidth = Math.max(16, terminalWidth - 16);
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
                            const visible = models.slice(startIndex, startIndex + visibleCount);
                            return visible.map((m, idx) => {
                                const actual = startIndex + idx;
                                return (
                                    <Text key={`${actual}-${m.name}`} color={actual === modelIndex ? 'green' : 'gray'} bold={actual === modelIndex}>
                                        {actual === modelIndex ? '> ' : '  '}{modelLabel(m)}
                                    </Text>
                                );
                            });
                        })()}
                    </Box>
                    <Text color="gray">Up/down + Enter to pick. Esc to cancel.</Text>
                </Box>
            )}

            {error && (
                <Box flexDirection="column" marginTop={1}>
                    <Text color="red">{error}</Text>
                </Box>
            )}
        </Box>
    );
}
