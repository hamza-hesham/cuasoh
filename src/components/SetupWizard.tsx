import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from './TextInput.js';
import { getProvider, registerProvider } from '../providers/registry.js';
import { OpenAIProvider } from '../providers/openai.js';
import type { AppConfig } from '../config.js';
import {
    defaultBaseUrlFor,
    detectEnvForProvider,
    getAvailablePresets,
    maskKey,
    withProviderEntry,
    type DetectedEnvInfo,
    type ProviderPreset,
} from '../helpers/providerSetup.js';
import { getRegistryProviderModels } from '../helpers/providerRegistry.js';
import { filterBySearch } from '../helpers/search.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { handleListNavKey, handleSearchEditKey, useListCursor } from '../hooks/useListCursor.js';
import { ModelSelector } from './ModelSelector.js';
import { CroissantStatus } from './ui/CroissantStatus.js';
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

export interface SetupWizardProps {
    existingConfig?: AppConfig | null | undefined;
    onComplete: (config: AppConfig) => void;
    onCancel?: (() => void) | undefined;
    terminalWidth?: number | undefined;
    terminalHeight?: number | undefined;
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

function renderStepper(stepNum: 1 | 2 | 3, innerWidth: number): React.ReactNode {
    const compact = innerWidth < 56;
    const segments: Array<{ text: string; color?: string | undefined; bold?: boolean | undefined }> = compact
        ? [
            { text: '1. Provider', color: stepNum > 1 ? COLORS.plan : undefined, bold: stepNum === 1 },
            { text: ' · ', color: COLORS.muted },
            { text: '2. Configure', color: stepNum > 2 ? COLORS.plan : stepNum < 2 ? COLORS.muted : undefined, bold: stepNum === 2 },
            { text: ' · ', color: COLORS.muted },
            { text: '3. Model', color: stepNum < 3 ? COLORS.muted : undefined, bold: stepNum === 3 },
        ]
        : [
            { text: `${stepNum > 1 ? '✔' : '●'} 1. Provider`, color: stepNum > 1 ? COLORS.plan : undefined, bold: stepNum === 1 },
            { text: ' ── ', color: COLORS.muted },
            {
                text: `${stepNum > 2 ? '✔' : stepNum === 2 ? '●' : '○'} 2. Configure & Auth`,
                color: stepNum > 2 ? COLORS.plan : stepNum < 2 ? COLORS.muted : undefined,
                bold: stepNum === 2,
            },
            { text: ' ── ', color: COLORS.muted },
            { text: `${stepNum === 3 ? '●' : '○'} 3. Model`, color: stepNum < 3 ? COLORS.muted : undefined, bold: stepNum === 3 },
        ];

    let remaining = innerWidth;
    const clipped: typeof segments = [];
    for (const seg of segments) {
        if (remaining <= 0) break;
        const text = clipText(seg.text, remaining);
        if (!text) break;
        clipped.push({ ...seg, text });
        remaining -= text.length;
    }

    return (
        <Text wrap="truncate-end">
            {clipped.map((seg, idx) => (
                <Text
                    key={idx}
                    {...(seg.color ? { color: seg.color } : {})}
                    {...(seg.bold ? { bold: true } : {})}
                >
                    {seg.text}
                </Text>
            ))}
        </Text>
    );
}

export function SetupWizard({
    existingConfig,
    onComplete,
    onCancel,
    terminalWidth: terminalWidthProp,
    terminalHeight: terminalHeightProp,
}: SetupWizardProps) {
    const [step, setStep] = useState<Step>('provider');
    const [selectedPreset, setSelectedPreset] = useState<ProviderPreset | null>(null);
    const [selectedProvider, setSelectedProvider] = useState('');
    const [providerDisplayName, setProviderDisplayName] = useState('');
    const [apiKey, setApiKey] = useState('');
    const [baseUrl, setBaseUrl] = useState('');
    const [customModelsInput, setCustomModelsInput] = useState('');
    const [detectedEnv, setDetectedEnv] = useState<DetectedEnvInfo | null>(null);
    const [models, setModels] = useState<SetupModel[]>([]);
    const [error, setError] = useState('');
    const [query, setQuery] = useState('');
    const [failedOptionIndex, setFailedOptionIndex] = useState(0);

    const fetchIdRef = useRef(0);
    useEffect(() => () => { fetchIdRef.current += 1; }, []);

    const { columns: detectedWidth, rows: detectedHeight } = useTerminalSize();
    const termWidth = terminalWidthProp ?? Math.max(1, detectedWidth - 1);
    const termHeight = terminalHeightProp ?? detectedHeight;

    const presets = useMemo(() => getAvailablePresets(), []);
    const filteredProviders = useMemo(
        () => filterBySearch(presets, query, presetSearchTerms),
        [presets, query],
    );
    const hasQuery = query.trim().length > 0;
    const searchTokens = useMemo(
        () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
        [query],
    );

    const providerCursor = useListCursor({
        items: filteredProviders,
        getKey: (p) => p.name,
    });

    const providerExtraChromeRows = filteredProviders.length > 0 ? 2 : 0;
    const providerLayout = computeViewLayout({
        terminalWidth: termWidth,
        terminalHeight: termHeight,
        hasSubtitle: true,
        hasSearch: true,
        hasFooter: true,
        extraChromeRows: providerExtraChromeRows,
    });

    const updateQuery = useCallback((next: string | ((prev: string) => string)) => {
        setQuery(next);
        providerCursor.reset();
    }, [providerCursor]);

    const fetchModels = useCallback(async (providerName: string, key?: string, base?: string) => {
        const requestId = ++fetchIdRef.current;
        setStep('testing');
        setError('');
        try {
            const provider = getProvider(providerName);
            let providerConfig: { apiKey?: string; baseUrl?: string } | undefined;
            if (key || base) {
                providerConfig = {};
                if (key) providerConfig.apiKey = key;
                if (base) providerConfig.baseUrl = base;
            }
            // Timeout after 8s so connection attempts never hang
            const modelList = await Promise.race([
                provider.listModels(providerConfig, { purpose: 'chat' }),
                new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('Connection timed out after 8s')), 8000),
                ),
            ]);
            if (requestId !== fetchIdRef.current) return;
            if (!modelList || modelList.length === 0) {
                setError('No models found. Please check your configuration or enter custom models.');
                setFailedOptionIndex(0);
                setStep('testFailed');
                return;
            }
            setModels(modelList);
            setStep('model');
        } catch (err: unknown) {
            if (requestId !== fetchIdRef.current) return;
            let msg = err instanceof Error ? err.message : 'Failed to connect to provider';
            if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
                msg = `Could not connect to ${base || defaultBaseUrlFor(providerName)} (${msg})`;
            }
            setError(msg);
            setFailedOptionIndex(0);
            setStep('testFailed');
        }
    }, []);

    const handleProviderSelect = useCallback((preset: ProviderPreset) => {
        setError('');
        setQuery('');
        setApiKey('');
        setBaseUrl('');
        setCustomModelsInput('');
        setDetectedEnv(null);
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
            void fetchModels('ollama', undefined, url);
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
        const url = detectedEnv.baseUrl || baseUrl || selectedPreset?.defaultBaseUrl || undefined;
        void fetchModels(selectedProvider, detectedEnv.envKeyValue, url);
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
        void fetchModels(selectedProvider, trimmed, baseUrl.trim() || undefined);
    }, [baseUrl, selectedProvider, fetchModels]);

    const handleBaseUrlSubmit = useCallback((value: string) => {
        const defaultUrl = defaultBaseUrlFor(selectedProvider);
        const finalUrl = value.trim() || baseUrl || defaultUrl;
        setBaseUrl(finalUrl);
        setError('');
        if (selectedProvider === 'ollama') {
            void fetchModels(selectedProvider, undefined, finalUrl);
        } else if (apiKey.trim()) {
            void fetchModels(selectedProvider, apiKey.trim(), finalUrl);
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
        void fetchModels(selectedProvider, apiKey || undefined, baseUrl || undefined);
    }, [selectedProvider, apiKey, baseUrl, fetchModels]);

    const failedOptions = useMemo(() => {
        const regModels = getRegistryProviderModels(selectedProvider);
        const currentUrl = baseUrl || defaultBaseUrlFor(selectedProvider);
        const opts: Array<{ label: string; action: () => void }> = [
            { label: 'Retry connection', action: handleRetry },
            { label: `Change Base URL (current: ${currentUrl})`, action: () => { setError(''); setStep('baseUrl'); } },
        ];
        if (regModels.length > 0) {
            opts.push({
                label: `Use models from public registry (${regModels.length} models)`,
                action: () => {
                    setModels(regModels.map((m) => ({ name: m, displayName: m })));
                    setError('');
                    setStep('model');
                },
            });
        }
        opts.push(
            { label: 'Enter model names manually', action: () => { setError(''); setStep('customModels'); } },
            { label: 'Choose a different provider', action: () => { setError(''); setStep('provider'); } },
        );
        return opts;
    }, [selectedProvider, baseUrl, handleRetry]);

    const safeFailedIndex = Math.max(0, Math.min(failedOptionIndex, failedOptions.length - 1));

    useInput((input, key) => {
        if (step === 'model' || step === 'done') return;

        if (key.escape) {
            if (step === 'provider') {
                if (query.length > 0) {
                    updateQuery('');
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
                setStep(selectedPreset?.name === 'custom' ? 'providerName' : 'provider');
                setError('');
                return;
            }
            if (step === 'testing') {
                fetchIdRef.current += 1;
                setStep('provider');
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
            if (key.return) {
                if (providerCursor.item) handleProviderSelect(providerCursor.item);
                return;
            }
            if (handleListNavKey(input, key, providerCursor, providerLayout.bodyMaxRows - 2)) return;
            handleSearchEditKey(input, key, query, updateQuery);
            return;
        }

        if (step === 'envKeyConfirm') {
            if (key.return || input === '1') {
                handleUseDetectedKey();
            } else if (input === '2' || key.downArrow) {
                setStep('apiKey');
            }
            return;
        }

        if (step === 'testFailed') {
            const num = Number(input);
            if (/^[1-9]$/.test(input) && num >= 1 && num <= failedOptions.length) {
                failedOptions[num - 1]?.action();
                return;
            }
            const lower = input.toLowerCase();
            if (key.upArrow || (key.ctrl && lower === 'p')) {
                setFailedOptionIndex((prev) => Math.max(0, prev - 1));
                return;
            }
            if (key.downArrow || (key.ctrl && lower === 'n')) {
                setFailedOptionIndex((prev) => Math.min(failedOptions.length - 1, prev + 1));
                return;
            }
            if (key.return) {
                failedOptions[safeFailedIndex]?.action();
            }
        }
    }, { isActive: step !== 'model' && step !== 'done' });

    const stepNum: 1 | 2 | 3 =
        step === 'provider' ? 1
        : step === 'model' || step === 'done' ? 3
        : 2;
    const stepperNode = renderStepper(stepNum, providerLayout.innerWidth);

    if (step === 'model') {
        return (
            <ModelSelector
                models={models}
                terminalHeight={termHeight}
                terminalWidth={termWidth}
                title={`Cuasoh Code setup · ${providerDisplayName || selectedProvider}`}
                subtitle={stepperNode}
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
    }

    if (step === 'provider') {
        const { startRow, endRow } = computeVisibleRowWindow(
            filteredProviders,
            providerCursor.index,
            providerLayout.bodyMaxRows,
        );
        const visibleProviders = filteredProviders.slice(startRow, endRow);
        const footerHints: FooterHint[] = [
            ...(filteredProviders.length > 0 ? [{ key: '↑↓', label: 'move' }, { key: 'Enter', label: 'select' }] : []),
            ...(query.length > 0 ? [{ key: 'Esc', label: 'clear' }] : onCancel ? [{ key: 'Esc', label: 'exit' }] : []),
        ];
        const footerRight = formatScrollPosition(
            providerCursor.index,
            filteredProviders.length,
            startRow > 0,
            endRow < filteredProviders.length,
        );

        return (
            <ViewFrame
                title="Cuasoh Code setup"
                headerRight={<Text color={COLORS.muted}>Step 1 of 3</Text>}
                subtitle={stepperNode}
                search={{
                    query,
                    placeholder: 'filter providers…',
                    countText: hasQuery ? `${filteredProviders.length}/${presets.length}` : `${filteredProviders.length}`,
                }}
                footerHints={footerHints}
                footerRight={footerRight}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                extraChromeRows={providerExtraChromeRows}
            >
                {(layout) => (
                    filteredProviders.length === 0 ? (
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText(`No providers match "${query.trim()}".`, layout.innerWidth)}
                        </Text>
                    ) : (
                        <>
                            {visibleProviders.map((p, idx) => {
                                const realIndex = startRow + idx;
                                const isSelected = realIndex === providerCursor.index;
                                const env = detectEnvForProvider(p.name);
                                const rawBadge = env?.envKeyValue
                                    ? `key in ${env.envKeyName}`
                                    : p.name === 'ollama'
                                        ? 'local default'
                                        : '';
                                const badgeText = rawBadge && layout.innerWidth >= 36
                                    ? clipText(rawBadge, Math.max(8, layout.innerWidth - 18))
                                    : '';
                                const maxNameLen = Math.max(
                                    8,
                                    layout.innerWidth - 2 - (badgeText ? badgeText.length + 1 : 0),
                                );
                                const clippedName = clipText(p.displayName, maxNameLen);

                                return (
                                    <Box key={p.name} flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
                                        <Box flexDirection="row" flexShrink={1}>
                                            <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                                {isSelected ? '› ' : '  '}
                                            </Text>
                                            <HighlightedText text={clippedName} tokens={searchTokens} selected={isSelected} />
                                        </Box>
                                        {badgeText ? (
                                            <Box flexShrink={0}>
                                                <Text color={COLORS.muted}>{badgeText}</Text>
                                            </Box>
                                        ) : null}
                                    </Box>
                                );
                            })}
                            <Text color={COLORS.border} dimColor wrap="truncate-end">
                                {'─'.repeat(layout.innerWidth)}
                            </Text>
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(providerCursor.item?.description || ' ', layout.innerWidth)}
                            </Text>
                        </>
                    )
                )}
            </ViewFrame>
        );
    }

    const stepHeaderRight = <Text color={COLORS.muted}>Step {stepNum} of 3</Text>;
    const stepBodyPaddingY = termHeight >= 24 ? 1 : 0;

    const renderInputStep = (opts: {
        inputKey: string;
        prompt: string;
        hint: string;
        placeholder: string;
        submitLabel: string;
        onSubmit: (value: string) => void;
        onChangeValue?: (value: string) => void;
        mask?: string;
    }) => (
        <ViewFrame
            title="Cuasoh Code setup"
            headerRight={stepHeaderRight}
            subtitle={stepperNode}
            footerHints={[{ key: 'Enter', label: opts.submitLabel }, { key: 'Esc', label: 'back' }]}
            terminalWidth={termWidth}
            terminalHeight={termHeight}
            bodyPaddingY={stepBodyPaddingY}
        >
            <Box flexDirection="column">
                <Text bold wrap="truncate-end">{opts.prompt}</Text>
                <Text color={COLORS.muted} wrap="truncate-end">{opts.hint}</Text>
                <Box marginY={1} flexDirection="row">
                    <Text color={COLORS.focus} bold>{'› '}</Text>
                    <TextInput
                        key={opts.inputKey}
                        placeholder={opts.placeholder}
                        {...(opts.mask ? { mask: opts.mask } : {})}
                        onChange={(value) => {
                            opts.onChangeValue?.(value);
                            if (error) setError('');
                        }}
                        onSubmit={opts.onSubmit}
                    />
                </Box>
                {error ? <Text color={COLORS.danger} wrap="truncate-end">{error}</Text> : null}
            </Box>
        </ViewFrame>
    );

    if (step === 'envKeyConfirm' && detectedEnv) {
        return (
            <ViewFrame
                title="Cuasoh Code setup"
                titleColor={COLORS.plan}
                headerRight={stepHeaderRight}
                subtitle={stepperNode}
                footerHints={[
                    { key: 'Enter/1', label: 'use' },
                    { key: '2', label: 'manual' },
                    { key: 'Esc', label: 'back' },
                ]}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                bodyPaddingY={stepBodyPaddingY}
            >
                {(layout) => (
                    <Box flexDirection="column">
                        <Text bold color={COLORS.plan} wrap="truncate-end">API Key detected in environment</Text>
                        <Box flexDirection="column" paddingLeft={2} marginY={1}>
                            <Text wrap="truncate-end">
                                {clipText(`Variable: ${detectedEnv.envKeyName}`, Math.max(8, layout.innerWidth - 2))}
                            </Text>
                            <Text wrap="truncate-end">
                                Key:{'      '}
                                <Text color={COLORS.muted}>
                                    {clipText(maskKey(detectedEnv.envKeyValue), Math.max(8, layout.innerWidth - 12))}
                                </Text>
                            </Text>
                        </Box>
                        <Text bold wrap="truncate-end">[1] Use detected key</Text>
                        <Text color={COLORS.muted} wrap="truncate-end">[2] Enter a different API key</Text>
                    </Box>
                )}
            </ViewFrame>
        );
    }

    if (step === 'providerName') {
        return renderInputStep({
            inputKey: 'providerName',
            prompt: 'Custom Provider Name:',
            hint: 'Enter a name for this custom provider (e.g. LocalAI, LM Studio, vLLM)',
            placeholder: 'LocalAI',
            submitLabel: 'continue',
            onSubmit: handleProviderNameSubmit,
        });
    }

    if (step === 'baseUrl') {
        return renderInputStep({
            inputKey: 'baseUrl',
            prompt: 'API Base URL (optional):',
            hint: selectedProvider === 'ollama'
                ? 'For custom Ollama host (default: http://localhost:11434)'
                : `Endpoint URL (default: ${defaultBaseUrlFor(selectedProvider)})`,
            placeholder: baseUrl || defaultBaseUrlFor(selectedProvider),
            submitLabel: 'continue',
            onChangeValue: setBaseUrl,
            onSubmit: handleBaseUrlSubmit,
        });
    }

    if (step === 'apiKey') {
        return renderInputStep({
            inputKey: 'apiKey',
            prompt: `API Key for ${providerDisplayName || selectedProvider}:`,
            hint: 'Enter your API key (input is masked for security):',
            placeholder: 'sk-...',
            submitLabel: 'submit',
            mask: '*',
            onSubmit: handleApiKeySubmit,
        });
    }

    if (step === 'testing') {
        return (
            <ViewFrame
                title="Cuasoh Code setup"
                headerRight={stepHeaderRight}
                subtitle={stepperNode}
                footerHints={[{ key: 'Esc', label: 'cancel' }]}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                bodyPaddingY={stepBodyPaddingY}
            >
                <Box flexDirection="column">
                    <Box flexDirection="row" gap={1} alignItems="center">
                        <CroissantStatus mode="proofing" animated />
                        <Text bold wrap="truncate-end">
                            Warming up connection to {providerDisplayName || selectedProvider}…
                        </Text>
                    </Box>
                    <Text color={COLORS.muted} dimColor wrap="truncate-end">
                        Fetching available models from endpoint
                    </Text>
                </Box>
            </ViewFrame>
        );
    }

    if (step === 'testFailed') {
        return (
            <ViewFrame
                title="Cuasoh Code setup"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                headerRight={stepHeaderRight}
                subtitle={stepperNode}
                footerHints={[
                    { key: '↑↓/1-N', label: 'choose' },
                    { key: 'Enter', label: 'select' },
                    { key: 'Esc', label: 'back' },
                ]}
                terminalWidth={termWidth}
                terminalHeight={termHeight}
                bodyPaddingY={stepBodyPaddingY}
            >
                {(layout) => (
                    <Box flexDirection="column">
                        <Text color={COLORS.danger} bold wrap="truncate-end">✖ Connection failed</Text>
                        {error ? (
                            <Box marginBottom={1}>
                                <Text color={COLORS.danger} wrap="wrap">
                                    {clipText(error, layout.innerWidth * 2)}
                                </Text>
                            </Box>
                        ) : null}
                        <Text bold wrap="truncate-end">Troubleshooting options:</Text>
                        {failedOptions.map((opt, i) => {
                            const isSelected = i === safeFailedIndex;
                            return (
                                <Text
                                    key={opt.label}
                                    color={isSelected ? COLORS.focus : COLORS.muted}
                                    bold={isSelected}
                                    wrap="truncate-end"
                                >
                                    {clipText(`${isSelected ? '› ' : '  '}[${i + 1}] ${opt.label}`, layout.innerWidth)}
                                </Text>
                            );
                        })}
                    </Box>
                )}
            </ViewFrame>
        );
    }

    if (step === 'customModels') {
        return renderInputStep({
            inputKey: 'customModels',
            prompt: 'Enter Model Names:',
            hint: 'Comma-separated list (e.g. gpt-4o, gpt-4o-mini, deepseek-chat)',
            placeholder: 'gpt-4o, gpt-4o-mini',
            submitLabel: 'submit',
            onChangeValue: setCustomModelsInput,
            onSubmit: handleCustomModelsSubmit,
        });
    }

    return (
        <ViewFrame
            title="Cuasoh Code setup"
            titleColor={COLORS.plan}
            headerRight={stepHeaderRight}
            subtitle={stepperNode}
            terminalWidth={termWidth}
            terminalHeight={termHeight}
            bodyPaddingY={stepBodyPaddingY}
        >
            <Text color={COLORS.plan}>Setup complete.</Text>
        </ViewFrame>
    );
}
