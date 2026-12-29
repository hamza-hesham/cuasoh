import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { AppConfig, SystemOneConfig } from '../config.js';
import { getConfigFile } from '../state/paths.js';
import { useSession } from '../state/SessionProvider.js';
import { useSettings, type SettingsScope } from '../hooks/useSettings.js';
import { ProviderSelector } from './ProviderSelector.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { AllowedDirsView, ShellRulesView, computeVisibleWindow } from './SettingsSubViews.js';
import TextInput from './TextInput.js';
import { listProviders } from '../providers/registry.js';
import { fetchModelsForProvider } from '../helpers/modelSelection.js';
import {
    resolveAllProviderModelsPatch,
    useAllProviderModelsLoader,
} from '../hooks/useAllProviderModelsLoader.js';
import { reconcileEffort, resolveModel } from '../helpers/models.js';
import {
    COMPACTION_BUDGET_PRESETS,
    COMPACTION_THRESHOLD_PRESETS,
    CONTEXT_WINDOW_PRESETS,
    MAX_CONCURRENT_SUBAGENTS_PRESETS,
    SYSTEM_ONE_HIGH_THRESHOLD_PRESETS,
    SYSTEM_ONE_LOW_THRESHOLD_PRESETS,
    SYSTEM_ONE_THRESHOLD_PRESETS,
    THEME_PRESETS,
    formatHomePath,
    formatThreshold,
    formatTokenCount,
    nextPreset,
    parseCountInput,
    parseThresholdInput,
    parseTokenCountInput,
    prevPreset,
    type SettingKey,
} from '../helpers/settings.js';
import {
    DEFAULT_HIGH_RISK_THRESHOLD,
    DEFAULT_LOW_RISK_THRESHOLD,
    DEFAULT_RISK_THRESHOLD,
} from '../helpers/systemOne.js';
import { COLORS } from '../constants/theme.js';

interface SettingsScreenProps {
    scope: SettingsScope;
    initialConfig: AppConfig;
    model: string;
    onConfigChange: (config: AppConfig) => void;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

type OptionType = 'toggle' | 'cycle' | 'provider' | 'activeModel' | 'systemOneModel' | 'subview';
type EditKind = 'threshold' | 'tokens' | 'count';

type OptionId =
    | SettingKey
    | 'activeProvider'
    | 'activeModel'
    | 'reasoningEffort'
    | 'allowedDirs'
    | 'shellApprovalRules'
    | 'systemOne.model'
    | 'systemOne.threshold'
    | 'systemOne.lowThreshold'
    | 'systemOne.highThreshold';

interface OptionDef {
    id: OptionId;
    settingKey?: SettingKey;
    systemOneField?: keyof SystemOneConfig;
    label: string;
    description: string;
    type: OptionType;
    scopes?: readonly SettingsScope[];
    presets?: readonly (number | string)[];
    editKind?: EditKind;
    editBounds?: { min: number; max: number };
}

const CATEGORIES = [
    { id: 'context', label: 'Context' },
    { id: 'models', label: 'Models' },
    { id: 'permissions', label: 'Permissions' },
    { id: 'general', label: 'General' },
] as const;

type CategoryId = (typeof CATEGORIES)[number]['id'];

const ALL_OPTIONS: Record<CategoryId, OptionDef[]> = {
    context: [
        {
            id: 'compactionThreshold',
            settingKey: 'compactionThreshold',
            label: 'Compaction threshold',
            description: 'Context usage that triggers automatic compaction.',
            type: 'cycle',
            presets: COMPACTION_THRESHOLD_PRESETS,
            editKind: 'threshold',
            editBounds: { min: 0.1, max: 0.95 },
        },
        {
            id: 'compactionBudget',
            settingKey: 'compactionBudget',
            label: 'Compaction budget',
            description: 'Tokens preserved after a compaction completes.',
            type: 'cycle',
            presets: COMPACTION_BUDGET_PRESETS,
            editKind: 'tokens',
            editBounds: { min: 1_000, max: 500_000 },
        },
        {
            id: 'contextWindow',
            settingKey: 'contextWindow',
            label: 'Context window',
            description: 'Overrides the model-derived context window for this scope.',
            type: 'cycle',
            presets: CONTEXT_WINDOW_PRESETS,
            editKind: 'tokens',
            editBounds: { min: 1_000, max: 10_000_000 },
        },
        {
            id: 'autoCompact',
            settingKey: 'autoCompact',
            label: 'Auto-compaction',
            description: 'Automatically compact the conversation near the context limit.',
            type: 'toggle',
        },
    ],
    models: [
        {
            id: 'activeProvider',
            label: 'Active provider',
            description: 'Default AI provider used for chat requests.',
            type: 'provider',
            scopes: ['global'],
        },
        {
            id: 'activeModel',
            label: 'Active model',
            description: 'Model selected across your configured providers.',
            type: 'activeModel',
            scopes: ['global'],
        },
        {
            id: 'reasoningEffort',
            label: 'Reasoning effort',
            description: 'Thinking/reasoning depth for the active model in this session.',
            type: 'cycle',
            scopes: ['session'],
        },
    ],
    permissions: [
        {
            id: 'autoAcceptEdits',
            settingKey: 'autoAcceptEdits',
            label: 'Auto-accept edits',
            description: 'Skip confirmation prompts for tool calls unless force-confirmed.',
            type: 'toggle',
        },
        {
            id: 'skipPermissions',
            settingKey: 'skipPermissions',
            label: 'Skip permissions',
            description: 'Run tools without confirmations or the shell safety classifier.',
            type: 'toggle',
        },
        {
            id: 'allowedDirs',
            label: 'Allowed directories',
            description: 'Extra directories outside the project root accessible in this session.',
            type: 'subview',
            scopes: ['session'],
        },
        {
            id: 'shellApprovalRules',
            label: 'Shell approval rules',
            description: 'Session-scoped shell command rules approved during confirmations.',
            type: 'subview',
            scopes: ['session'],
        },
    ],
    general: [
        {
            id: 'maxConcurrentSubagents',
            settingKey: 'maxConcurrentSubagents',
            label: 'Max concurrent subagents',
            description: 'Maximum number of subagents allowed to run at once.',
            type: 'cycle',
            presets: MAX_CONCURRENT_SUBAGENTS_PRESETS,
            editKind: 'count',
            editBounds: { min: 1, max: 50 },
        },
        {
            id: 'systemOne.model',
            systemOneField: 'model',
            label: 'System One model',
            description: 'Fast decision model for Tier 2 shell safety checks (d disables).',
            type: 'systemOneModel',
            scopes: ['global'],
        },
        {
            id: 'systemOne.threshold',
            systemOneField: 'threshold',
            label: 'System One risk threshold',
            description: 'Probability cutoff above which binary risk checks reject a command.',
            type: 'cycle',
            scopes: ['global'],
            presets: SYSTEM_ONE_THRESHOLD_PRESETS,
            editKind: 'threshold',
            editBounds: { min: 0, max: 1 },
        },
        {
            id: 'systemOne.lowThreshold',
            systemOneField: 'lowThreshold',
            label: 'System One allow cutoff',
            description: 'Lower probability bound below which System One allows without LLM escalation.',
            type: 'cycle',
            scopes: ['global'],
            presets: SYSTEM_ONE_LOW_THRESHOLD_PRESETS,
            editKind: 'threshold',
            editBounds: { min: 0, max: 1 },
        },
        {
            id: 'systemOne.highThreshold',
            systemOneField: 'highThreshold',
            label: 'System One deny cutoff',
            description: 'Upper probability bound above which System One denies without LLM escalation.',
            type: 'cycle',
            scopes: ['global'],
            presets: SYSTEM_ONE_HIGH_THRESHOLD_PRESETS,
            editKind: 'threshold',
            editBounds: { min: 0, max: 1 },
        },
        {
            id: 'theme',
            settingKey: 'theme',
            label: 'Terminal theme',
            description: 'Color palette optimized for dark or light terminal backgrounds (auto detects terminal bg).',
            type: 'cycle',
            presets: THEME_PRESETS,
        },
    ],
};

type PickerTarget = 'activeProvider' | 'activeModel' | 'systemOneModel';

type PickerState =
    | { stage: 'provider'; target: PickerTarget }
    | { stage: 'loading'; target: PickerTarget; providerName?: string | undefined }
    | { stage: 'model'; target: PickerTarget; providerName?: string | undefined; models: Model[]; notice?: string | undefined; isRefreshing?: boolean | undefined }
    | { stage: 'error'; message: string };

type SubviewState = 'allowedDirs' | 'shellApprovalRules';

interface InlineEditState {
    option: OptionDef;
    value: string;
    error: string | null;
}

function formatOptionValue(option: OptionDef, value: unknown): string {
    switch (option.id) {
        case 'compactionThreshold':
        case 'systemOne.threshold':
        case 'systemOne.lowThreshold':
        case 'systemOne.highThreshold':
            return typeof value === 'number' ? formatThreshold(value) : '—';
        case 'compactionBudget':
        case 'contextWindow':
            return typeof value === 'number' ? formatTokenCount(value) : '—';
        case 'maxConcurrentSubagents':
            return typeof value === 'number' ? String(value) : '—';
        case 'activeProvider':
        case 'activeModel':
        case 'reasoningEffort':
        case 'theme':
            return typeof value === 'string' && value ? value : '—';
        case 'systemOne.model': {
            const modelVal = typeof value === 'string' ? value.trim() : '';
            return modelVal || 'disabled';
        }
        case 'allowedDirs': {
            const count = typeof value === 'number' ? value : 0;
            return count === 0 ? 'none' : `${count} ${count === 1 ? 'dir' : 'dirs'}`;
        }
        case 'shellApprovalRules': {
            const count = typeof value === 'number' ? value : 0;
            return count === 0 ? 'none' : `${count} ${count === 1 ? 'rule' : 'rules'}`;
        }
        default:
            return value ? 'ON' : 'OFF';
    }
}

export function SettingsScreen({
    scope,
    initialConfig,
    model,
    onConfigChange,
    onClose,
    terminalHeight,
    terminalWidth,
}: SettingsScreenProps) {
    const { session } = useSession();
    const [activeScope, setActiveScope] = useState<SettingsScope>(scope);
    const {
        values,
        globalValues,
        effective,
        globalEffective,
        sourceFor,
        setValue,
        resetValue,
        setActiveProviderAndModel,
        togglePinnedModel,
        setSystemOneProviderAndModel,
        setSystemOneValue,
        setReasoningEffort,
        saving,
        error,
    } = useSettings({
        scope: activeScope,
        model,
        onConfigChange,
    });

    const [categoryIndex, setCategoryIndex] = useState(0);
    const [optionIndex, setOptionIndex] = useState(0);
    const [picker, setPicker] = useState<PickerState | null>(null);
    const [subview, setSubview] = useState<SubviewState | null>(null);
    const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);
    const pickerRequestIdRef = useRef(0);

    const resolvedModel = useMemo(() => resolveModel(model), [model]);
    const activeEffort = useMemo(
        () => reconcileEffort(resolvedModel.supportedEfforts, session.settings.reasoningEffort),
        [resolvedModel.supportedEfforts, session.settings.reasoningEffort],
    );

    const category = CATEGORIES[categoryIndex] ?? CATEGORIES[0];
    const options = useMemo(() => {
        const list = ALL_OPTIONS[category.id].filter(
            opt => !opt.scopes || opt.scopes.includes(activeScope),
        );
        return list.map(opt =>
            opt.id === 'reasoningEffort'
                ? { ...opt, presets: resolvedModel.supportedEfforts }
                : opt,
        );
    }, [category.id, activeScope, resolvedModel.supportedEfforts]);

    const clampedOptionIndex = Math.min(optionIndex, Math.max(0, options.length - 1));
    const selectedOption = options[clampedOptionIndex];

    const providerOptions = useMemo(
        () => listProviders().filter(provider => provider.name !== 'openai'),
        [initialConfig.providers],
    );

    const systemOne = initialConfig.settings?.systemOne;

    const defaultContextWindow = useCallback((): number => {
        if (session.settings?.contextWindow === undefined && globalValues.contextWindow === undefined) {
            return session.contextLength || resolvedModel.contextLength || 131_072;
        }
        return resolvedModel.contextLength ?? 131_072;
    }, [session.settings?.contextWindow, session.contextLength, globalValues.contextWindow, resolvedModel.contextLength]);

    const valueForOption = useCallback((option: OptionDef): unknown => {
        if (option.id === 'contextWindow') {
            if (effective.contextWindow !== undefined) return effective.contextWindow;
            if (activeScope === 'session') return session.contextLength;
            return defaultContextWindow();
        }
        if (option.id === 'activeProvider') return initialConfig.activeProvider;
        if (option.id === 'activeModel') return model;
        if (option.id === 'reasoningEffort') {
            return resolvedModel.supportedEfforts.length > 0 ? (activeEffort ?? 'default') : 'not supported';
        }
        if (option.id === 'allowedDirs') return session.settings?.allowedDirs?.length ?? 0;
        if (option.id === 'shellApprovalRules') return session.settings?.shellApprovalRules?.length ?? 0;
        if (option.id === 'systemOne.model') {
            const modelName = systemOne?.model?.trim();
            if (!modelName) return undefined;
            const providerName = systemOne?.provider?.trim();
            return providerName ? `${providerName} / ${modelName}` : modelName;
        }
        if (option.systemOneField) {
            const raw = systemOne?.[option.systemOneField];
            if (raw !== undefined) return raw;
            if (option.systemOneField === 'threshold') return DEFAULT_RISK_THRESHOLD;
            if (option.systemOneField === 'lowThreshold') return DEFAULT_LOW_RISK_THRESHOLD;
            if (option.systemOneField === 'highThreshold') return DEFAULT_HIGH_RISK_THRESHOLD;
            return undefined;
        }
        if (option.settingKey) {
            return (effective as unknown as Record<string, unknown>)[option.settingKey];
        }
        return undefined;
    }, [
        effective,
        activeScope,
        session.contextLength,
        session.settings?.allowedDirs?.length,
        session.settings?.shellApprovalRules?.length,
        defaultContextWindow,
        initialConfig.activeProvider,
        model,
        resolvedModel.supportedEfforts.length,
        activeEffort,
        systemOne,
    ]);

    const fallbackHintForOption = useCallback((option: OptionDef): string | null => {
        if (option.settingKey && activeScope === 'session') {
            const source = sourceFor(option.settingKey);
            if (source === 'session') {
                const inheritedVal = option.settingKey === 'contextWindow'
                    ? (globalEffective.contextWindow ?? defaultContextWindow())
                    : (globalEffective as unknown as Record<string, unknown>)[option.settingKey];
                const inheritedSource = globalValues[option.settingKey] !== undefined ? 'global' : 'default';
                return `${inheritedSource}: ${formatOptionValue(option, inheritedVal)}`;
            }
        }
        if (option.id === 'reasoningEffort') {
            const defaultVal = resolvedModel.defaultEffort ?? 'default';
            return session.settings.reasoningEffort ? `default: ${defaultVal}` : null;
        }
        return null;
    }, [activeScope, sourceFor, globalEffective, defaultContextWindow, globalValues, resolvedModel.defaultEffort, session.settings.reasoningEffort]);

    const sourceForOption = useCallback((option: OptionDef): string | null => {
        if (option.id === 'allowedDirs' || option.id === 'shellApprovalRules') return null;
        if (option.id === 'activeProvider' || option.id === 'activeModel') return 'global';
        if (option.id === 'reasoningEffort') {
            return session.settings.reasoningEffort ? 'session' : 'default';
        }
        if (option.systemOneField) {
            return systemOne?.[option.systemOneField] !== undefined ? 'global' : 'default';
        }
        if (!option.settingKey) return null;
        if (activeScope === 'global') {
            const raw = (values as Record<string, unknown>)[option.settingKey];
            return raw === undefined ? 'default' : 'global';
        }
        return sourceFor(option.settingKey);
    }, [activeScope, values, sourceFor, session.settings.reasoningEffort, systemOne]);

    const { load: loadAllModels, cancel: cancelAllModels } = useAllProviderModelsLoader({
        getConfig: () => initialConfig,
        emptyMessage: 'No configured providers returned any models.',
        onStart: (alreadyOpen) => {
            pickerRequestIdRef.current += 1;
            if (!alreadyOpen) setPicker({ stage: 'loading', target: 'activeModel' });
        },
        onApply: (patch) => setPicker((prev) => {
            if (prev?.stage !== 'model' && !patch.models) {
                return patch.notice ? { stage: 'error', message: patch.notice } : prev;
            }
            const prevModels = prev?.stage === 'model' ? prev.models : [];
            const nextModels = resolveAllProviderModelsPatch(prevModels, patch);
            const notice = patch.notice !== undefined ? patch.notice : (prev?.stage === 'model' ? prev.notice : undefined);
            return {
                stage: 'model',
                target: 'activeModel',
                models: nextModels,
                isRefreshing: patch.isRefreshing,
                ...(notice ? { notice } : {}),
            };
        }),
        onClosedError: (message) => setPicker({ stage: 'error', message }),
    });

    const closePicker = useCallback(() => {
        pickerRequestIdRef.current += 1;
        cancelAllModels();
        setPicker(null);
    }, [cancelAllModels]);

    const loadModelsForProvider = useCallback(async (providerName: string, target: PickerTarget) => {
        const requestId = ++pickerRequestIdRef.current;
        cancelAllModels();
        setPicker({ stage: 'loading', target, providerName });
        try {
            const providerCfg = initialConfig.providers?.[providerName];
            const purpose = target === 'systemOneModel' ? 'decision' : 'chat';
            const unique = await fetchModelsForProvider(providerName, providerCfg, purpose);

            if (pickerRequestIdRef.current !== requestId) return;

            if (unique.length === 0) {
                setPicker({
                    stage: 'error',
                    message: target === 'systemOneModel'
                        ? `No decision models found for provider "${providerName}".`
                        : 'This provider returned no models and has no custom models configured.',
                });
                return;
            }
            setPicker({
                stage: 'model',
                target,
                providerName,
                models: unique.map(m => ({
                    name: m.name,
                    ...(m.displayName ? { displayName: m.displayName } : {}),
                    provider: providerName,
                })),
            });
        } catch (err: any) {
            if (pickerRequestIdRef.current !== requestId) return;
            setPicker({ stage: 'error', message: err?.message || String(err) });
        }
    }, [initialConfig.providers, cancelAllModels]);

    const beginInlineEdit = useCallback((option: OptionDef) => {
        const current = valueForOption(option);
        let initialText = '';
        if (option.editKind === 'threshold' && typeof current === 'number') {
            initialText = `${Math.round(current * 100)}%`;
        } else if ((option.editKind === 'tokens' || option.editKind === 'count') && typeof current === 'number') {
            initialText = String(current);
        }
        setInlineEdit({ option, value: initialText, error: null });
    }, [valueForOption]);

    const commitInlineEdit = useCallback((rawInput: string) => {
        if (!inlineEdit) return;
        const { option } = inlineEdit;
        if (option.editKind === 'threshold') {
            const min = option.editBounds?.min ?? 0.1;
            const max = option.editBounds?.max ?? 0.95;
            const parsed = parseThresholdInput(rawInput, min, max);
            if (parsed === undefined) {
                setInlineEdit(prev => prev ? { ...prev, error: `Enter a percentage or ratio between ${Math.round(min * 100)}% and ${Math.round(max * 100)}%.` } : null);
                return;
            }
            setInlineEdit(null);
            if (option.systemOneField) {
                void setSystemOneValue(option.systemOneField, parsed);
            } else if (option.settingKey) {
                void setValue(option.settingKey, parsed);
            }
            return;
        }
        if (option.editKind === 'count' && option.settingKey) {
            const min = option.editBounds?.min ?? 1;
            const max = option.editBounds?.max ?? 50;
            const parsed = parseCountInput(rawInput, min, max);
            if (parsed === undefined) {
                setInlineEdit(prev => prev ? { ...prev, error: `Enter a whole number between ${min} and ${max}.` } : null);
                return;
            }
            setInlineEdit(null);
            void setValue(option.settingKey, parsed);
            return;
        }
        if (option.editKind === 'tokens' && option.settingKey) {
            const min = option.editBounds?.min ?? 1_000;
            const max = option.editBounds?.max ?? 10_000_000;
            const parsed = parseTokenCountInput(rawInput, min, max);
            if (parsed === undefined) {
                setInlineEdit(prev => prev ? { ...prev, error: `Enter a positive number (e.g. 32k, 131072, 1M).` } : null);
                return;
            }
            setInlineEdit(null);
            void setValue(option.settingKey, parsed);
        }
    }, [inlineEdit, setSystemOneValue, setValue]);

    const applyCycleStep = useCallback((option: OptionDef, direction: 1 | -1) => {
        const presets = option.presets ?? [];
        if (presets.length === 0) return;
        const current = valueForOption(option);
        const typedCurrent = typeof current === 'number' || typeof current === 'string' ? current : undefined;
        const next = direction === 1
            ? nextPreset(presets, typedCurrent)
            : prevPreset(presets, typedCurrent);
        if (next === undefined) return;

        if (option.id === 'reasoningEffort' && typeof next === 'string') {
            setReasoningEffort(next);
            return;
        }
        if (option.systemOneField && typeof next === 'number') {
            void setSystemOneValue(option.systemOneField, next);
            return;
        }
        if (option.settingKey) {
            void setValue(option.settingKey, next);
        }
    }, [valueForOption, setReasoningEffort, setSystemOneValue, setValue]);

    const resetOption = useCallback((option: OptionDef) => {
        if (option.id === 'reasoningEffort') {
            setReasoningEffort(undefined);
            return;
        }
        if (option.id === 'systemOne.model') {
            void setSystemOneProviderAndModel(undefined, undefined);
            return;
        }
        if (option.systemOneField) {
            void setSystemOneValue(option.systemOneField, undefined);
            return;
        }
        if (option.settingKey) {
            void resetValue(option.settingKey);
        }
    }, [setReasoningEffort, setSystemOneProviderAndModel, setSystemOneValue, resetValue]);

    useInput((input, key) => {
        if (inlineEdit) {
            if (key.escape) {
                setInlineEdit(null);
            }
            return;
        }
        if (subview) return;
        if (picker) {
            if ((picker.stage === 'loading' || picker.stage === 'error') && (key.escape || key.return)) {
                closePicker();
            }
            return;
        }
        if (saving) return;

        if (key.escape) {
            onClose();
            return;
        }
        if (key.tab) {
            setActiveScope(prev => (prev === 'global' ? 'session' : 'global'));
            setOptionIndex(0);
            return;
        }
        if (key.leftArrow) {
            setCategoryIndex(prev => (prev - 1 + CATEGORIES.length) % CATEGORIES.length);
            setOptionIndex(0);
            return;
        }
        if (key.rightArrow) {
            setCategoryIndex(prev => (prev + 1) % CATEGORIES.length);
            setOptionIndex(0);
            return;
        }
        if (key.upArrow) {
            setOptionIndex(prev => Math.max(0, Math.min(prev, options.length - 1) - 1));
            return;
        }
        if (key.downArrow) {
            setOptionIndex(prev => Math.min(options.length - 1, prev + 1));
            return;
        }
        if (!selectedOption) return;

        if (input === 'd') {
            resetOption(selectedOption);
            return;
        }
        if (input === 'e' && selectedOption.editKind) {
            beginInlineEdit(selectedOption);
            return;
        }
        if ((input === '-' || key.backspace || key.delete) && selectedOption.type === 'cycle') {
            applyCycleStep(selectedOption, -1);
            return;
        }

        const isForwardAction = key.return || input === ' ' || input === '+';
        if (!isForwardAction) return;

        switch (selectedOption.type) {
            case 'provider':
                setPicker({ stage: 'provider', target: 'activeProvider' });
                return;
            case 'activeModel':
                void loadAllModels();
                return;
            case 'systemOneModel':
                setPicker({ stage: 'provider', target: 'systemOneModel' });
                return;
            case 'subview':
                if (selectedOption.id === 'allowedDirs' || selectedOption.id === 'shellApprovalRules') {
                    setSubview(selectedOption.id);
                }
                return;
            case 'toggle':
                if (selectedOption.settingKey) {
                    const current = Boolean((effective as unknown as Record<string, unknown>)[selectedOption.settingKey]);
                    void setValue(selectedOption.settingKey, !current);
                }
                return;
            case 'cycle':
                applyCycleStep(selectedOption, 1);
                return;
        }
    });

    if (subview === 'allowedDirs') {
        return (
            <AllowedDirsView
                dirs={session.settings?.allowedDirs ?? []}
                terminalHeight={terminalHeight}
                onBack={() => setSubview(null)}
            />
        );
    }

    if (subview === 'shellApprovalRules') {
        return (
            <ShellRulesView
                rules={session.settings?.shellApprovalRules ?? []}
                terminalHeight={terminalHeight}
                onBack={() => setSubview(null)}
            />
        );
    }

    if (picker?.stage === 'provider') {
        return (
            <ProviderSelector
                providers={providerOptions}
                terminalHeight={terminalHeight}
                onSelect={(provider) => { void loadModelsForProvider(provider.name, picker.target); }}
                onCancel={closePicker}
            />
        );
    }

    if (picker?.stage === 'loading') {
        const isSystemOne = picker.target === 'systemOneModel';
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={COLORS.border} paddingX={2} paddingY={1}>
                <Text bold>
                    {isSystemOne ? 'System One decision model' : 'Active model'}
                    {picker.providerName ? `: ${picker.providerName}` : ''}
                </Text>
                <Text color={COLORS.muted}>{isSystemOne ? 'Fetching decision models…' : 'Fetching models…'}</Text>
            </Box>
        );
    }

    if (picker?.stage === 'error') {
        return (
            <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={COLORS.danger} paddingX={2} paddingY={1}>
                <Text bold color={COLORS.danger}>Could not load models</Text>
                <Text color="gray">{picker.message}</Text>
                <Text color={COLORS.muted}>Enter or Esc to go back.</Text>
            </Box>
        );
    }

    if (picker?.stage === 'model') {
        const isSystemOne = picker.target === 'systemOneModel';
        const showActiveIndicator = !isSystemOne && (!picker.providerName || picker.providerName === initialConfig.activeProvider);
        return (
            <ModelSelector
                models={picker.models}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
                activeModel={showActiveIndicator ? model : undefined}
                activeProvider={showActiveIndicator ? initialConfig.activeProvider : undefined}
                pinnedModels={!isSystemOne ? initialConfig.settings?.pinnedModels : undefined}
                recentModels={!isSystemOne ? initialConfig.settings?.recentModels : undefined}
                onTogglePin={!isSystemOne ? (target) => {
                    const providerName = target.provider ?? picker.providerName ?? initialConfig.activeProvider;
                    void togglePinnedModel(providerName, target.name);
                } : undefined}
                isRefreshing={picker.isRefreshing}
                onRefresh={!isSystemOne && !picker.providerName ? () => { void loadAllModels({ forceRefresh: true }); } : undefined}
                title={
                    isSystemOne
                        ? `System One decision model (${picker.providerName}):`
                        : picker.providerName
                            ? `Active model (${picker.providerName}):`
                            : 'Active model:'
                }
                titleColor={COLORS.focus}
                subtitle={picker.notice ? <Text color={COLORS.focus} wrap="truncate-end">{picker.notice}</Text> : undefined}
                actionVerb="select"
                onSelect={(selected) => {
                    const providerName = selected.provider ?? picker.providerName ?? initialConfig.activeProvider;
                    closePicker();
                    if (isSystemOne) {
                        void setSystemOneProviderAndModel(providerName, selected.name);
                    } else {
                        void setActiveProviderAndModel(providerName, selected.name);
                    }
                }}
                onCancel={closePicker}
            />
        );
    }

    const labelWidth = Math.min(30, Math.max(18, terminalWidth - 36));
    const maxVisibleOptions = Math.max(2, terminalHeight - 15);
    const { start, end } = computeVisibleWindow(options.length, clampedOptionIndex, maxVisibleOptions);
    const visibleOptions = options.slice(start, end);
    const scopeLocation = activeScope === 'global'
        ? formatHomePath(getConfigFile())
        : `session ${session.id}`;

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={COLORS.border} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Box flexDirection="row">
                    <Text bold>Settings · </Text>
                    <Text bold={activeScope === 'global'} color={activeScope === 'global' ? COLORS.focus : COLORS.muted}>
                        {activeScope === 'global' ? '[Global]' : 'Global'}
                    </Text>
                    <Text color={COLORS.muted}> / </Text>
                    <Text bold={activeScope === 'session'} color={activeScope === 'session' ? COLORS.focus : COLORS.muted}>
                        {activeScope === 'session' ? '[Session]' : 'Session'}
                    </Text>
                    <Text color={COLORS.muted}> (Tab)</Text>
                </Box>
                <Text color={COLORS.muted} wrap="truncate-end">{scopeLocation}</Text>
            </Box>

            <Box flexDirection="row" paddingY={1}>
                {CATEGORIES.map((cat, idx) => {
                    const active = idx === categoryIndex;
                    return (
                        <Box key={cat.id} marginRight={2}>
                            <Text bold={active} color={active ? COLORS.focus : COLORS.muted}>
                                {active ? `[ ${cat.label} ]` : `  ${cat.label}  `}
                            </Text>
                        </Box>
                    );
                })}
                <Text color="gray">←/→</Text>
            </Box>

            <Box flexDirection="column">
                {start > 0 && <Text color="gray">  ↑ {start} more</Text>}
                {visibleOptions.map((option, idx) => {
                    const actualIdx = start + idx;
                    const isSelected = actualIdx === clampedOptionIndex;
                    const val = valueForOption(option);
                    const display = formatOptionValue(option, val);
                    const source = sourceForOption(option);
                    const fallbackHint = fallbackHintForOption(option);
                    const isEditingThis = inlineEdit?.option.id === option.id;

                    return (
                        <Box key={option.id} flexDirection="column">
                            <Box flexDirection="row">
                                <Text color={isSelected ? COLORS.focus : 'gray'}>{isSelected ? '› ' : '  '}</Text>
                                <Box width={labelWidth}>
                                    <Text bold={isSelected} {...(isSelected ? { color: COLORS.focus } : {})}>
                                        {option.label}
                                    </Text>
                                </Box>
                                <Text {...(source === 'session' ? { color: COLORS.plan } : {})} bold={isSelected}>
                                    {display}
                                </Text>
                                {source && (
                                    <Text color="gray">
                                        {' '}({fallbackHint ? `${source} · ${fallbackHint}` : source})
                                    </Text>
                                )}
                            </Box>
                            {isSelected && (
                                <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
                                    <Text color="gray" wrap="wrap">{option.description}</Text>
                                    {isEditingThis ? (
                                        <Box flexDirection="column">
                                            <Box flexDirection="row">
                                                <Text color={COLORS.focus}>Edit value: </Text>
                                                <TextInput
                                                    value={inlineEdit.value}
                                                    onChange={(v) => setInlineEdit(prev => prev ? { ...prev, value: v, error: null } : null)}
                                                    onSubmit={commitInlineEdit}
                                                />
                                            </Box>
                                            {inlineEdit.error && <Text color={COLORS.danger}>{inlineEdit.error}</Text>}
                                            <Text color={COLORS.muted}>Enter saves · Esc cancels</Text>
                                        </Box>
                                    ) : (
                                        <>
                                            {option.type === 'cycle' && option.presets && option.presets.length > 0 && (
                                                <Text color="gray" wrap="truncate-end">
                                                    Enter/+ forward · -/Backspace back: {option.presets.map(preset => formatOptionValue(option, preset)).join(' · ')}
                                                </Text>
                                            )}
                                            {(option.type === 'provider' || option.type === 'activeModel') && (
                                                <Text color="gray" wrap="truncate-end">
                                                    Enter opens selector (updates global config and active session)
                                                </Text>
                                            )}
                                            {option.type === 'systemOneModel' && (
                                                <Text color="gray" wrap="truncate-end">
                                                    Enter opens provider & model selector
                                                </Text>
                                            )}
                                            {option.type === 'subview' && (
                                                <Text color="gray" wrap="truncate-end">
                                                    Enter inspects and manages entries
                                                </Text>
                                            )}
                                            {option.editKind && (
                                                <Text color="gray" wrap="truncate-end">
                                                    e enters a custom value
                                                </Text>
                                            )}
                                            {(option.settingKey || option.systemOneField || option.id === 'reasoningEffort') && (
                                                <Text color="gray">
                                                    {activeScope === 'session' && option.settingKey
                                                        ? `d clears the session override${fallbackHint ? ` (${fallbackHint})` : ''}`
                                                        : 'd restores the default'}
                                                </Text>
                                            )}
                                        </>
                                    )}
                                </Box>
                            )}
                        </Box>
                    );
                })}
                {end < options.length && <Text color="gray">  ↓ {options.length - end} more</Text>}
            </Box>

            <Box flexDirection="column" paddingTop={1}>
                {error && <Text color={COLORS.danger}>{error}</Text>}
                {saving && <Text color={COLORS.muted}>Saving…</Text>}
            </Box>

            <Box flexDirection="row">
                <Text color={COLORS.muted} wrap="truncate-end">
                    ↑↓ option · ←→ category · Tab scope · <Text bold>Enter</Text> change · <Text bold>e</Text> edit · <Text bold>d</Text> reset · <Text bold>Esc</Text> close
                </Text>
            </Box>
        </Box>
    );
}
