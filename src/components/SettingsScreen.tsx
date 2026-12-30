import React, { useCallback, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { AppConfig, SystemOneConfig } from '../config.js';
import { getConfigFile } from '../state/paths.js';
import { useSession } from '../state/SessionProvider.js';
import { useSettings, type SettingsScope } from '../hooks/useSettings.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { AllowedDirsView, ShellRulesView, fitPriorityFooterHints } from './SettingsSubViews.js';
import TextInput from './TextInput.js';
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
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    ViewFrame,
    type ViewTab,
} from './ui/ViewFrame.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';

interface SettingsScreenProps {
    scope: SettingsScope;
    initialConfig: AppConfig;
    model: string;
    onConfigChange: (config: AppConfig) => void;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

type OptionType = 'toggle' | 'cycle' | 'systemOneModel' | 'subview';
type EditKind = 'threshold' | 'tokens' | 'count';

type OptionId =
    | SettingKey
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

const CATEGORIES: readonly ViewTab[] = [
    { id: 'context', label: 'Context' },
    { id: 'permissions', label: 'Permissions' },
    { id: 'general', label: 'General' },
] as const;

type CategoryId = 'context' | 'permissions' | 'general';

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
            id: 'reasoningEffort',
            label: 'Reasoning effort',
            description: 'Thinking/reasoning depth for the active model in this session.',
            type: 'cycle',
            scopes: ['session'],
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

type PickerState =
    | { stage: 'loading' }
    | { stage: 'model'; models: Model[]; notice?: string | undefined; isRefreshing?: boolean | undefined }
    | { stage: 'error'; message: string };

type SubviewState = 'allowedDirs' | 'shellApprovalRules';

interface InlineEditState {
    option: OptionDef;
    value: string;
    error: string | null;
}

const INSPECTOR_TRAY_ROWS = 6; // 1 hairline + 5 fixed tray rows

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

function wrapClippedLines(text: string, width: number, maxLines: number): string[] {
    const safeWidth = Math.max(4, width);
    const words = text.trim().split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = '';
    for (let i = 0; i < words.length; i++) {
        const word = words[i]!;
        if (!current) {
            if (word.length <= safeWidth) {
                current = word;
            } else {
                lines.push(clipText(word, safeWidth));
                if (lines.length >= maxLines) break;
            }
            continue;
        }
        if (current.length + 1 + word.length <= safeWidth) {
            current = `${current} ${word}`;
        } else {
            if (lines.length === maxLines - 1) {
                const rest = [current, ...words.slice(i)].join(' ');
                lines.push(clipText(rest, safeWidth));
                current = '';
                break;
            }
            lines.push(current);
            current = word;
        }
    }
    if (current && lines.length < maxLines) {
        lines.push(clipText(current, safeWidth));
    }
    while (lines.length < maxLines) {
        lines.push(' ');
    }
    return lines;
}

function formatOptionRowColumns(
    label: string,
    display: string,
    source: string | null,
    fallbackHint: string | null,
    innerWidth: number,
): { clippedLabel: string; clippedValue: string; clippedSource: string } {
    const rawSource = source ? ` (${fallbackHint ? `${source} · ${fallbackHint}` : source})` : '';
    const minLabelTarget = Math.min(label.length, Math.max(12, Math.floor(innerWidth * 0.42)));
    const maxRightTotal = Math.max(6, innerWidth - 2 - 1 - minLabelTarget);

    let clippedValue = display;
    let clippedSource = rawSource;

    if (clippedValue.length + clippedSource.length > maxRightTotal) {
        const shortSource = source ? ` (${source})` : '';
        if (clippedSource !== shortSource && clippedValue.length + shortSource.length <= maxRightTotal) {
            clippedSource = shortSource;
        } else if (clippedValue.length <= maxRightTotal) {
            const availSource = maxRightTotal - clippedValue.length;
            clippedSource = availSource >= 5 ? clipText(clippedSource, availSource) : '';
        } else {
            clippedValue = clipText(clippedValue, maxRightTotal);
            clippedSource = '';
        }
    }

    const rightLen = clippedValue.length + clippedSource.length;
    const maxLabelLen = Math.max(4, innerWidth - 2 - (rightLen > 0 ? rightLen + 1 : 0));
    const clippedLabel = clipText(label, maxLabelLen);
    return { clippedLabel, clippedValue, clippedSource };
}

function formatActionHint(option: OptionDef): string {
    if (option.type === 'cycle' && option.presets && option.presets.length > 0) {
        return `Enter/+ forward · -/Backspace back: ${option.presets.map(preset => formatOptionValue(option, preset)).join(' · ')}`;
    }
    if (option.type === 'toggle') {
        return 'Enter / Space toggles ON/OFF';
    }
    if (option.type === 'systemOneModel') {
        return 'Enter opens decision model selector';
    }
    if (option.type === 'subview') {
        return 'Enter inspects and manages entries';
    }
    return ' ';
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
    const [picker, setPicker] = useState<PickerState | null>(null);
    const [subview, setSubview] = useState<SubviewState | null>(null);
    const [inlineEdit, setInlineEdit] = useState<InlineEditState | null>(null);

    const resolvedModel = useMemo(() => resolveModel(model), [model]);
    const activeEffort = useMemo(
        () => reconcileEffort(resolvedModel.supportedEfforts, session.settings.reasoningEffort),
        [resolvedModel.supportedEfforts, session.settings.reasoningEffort],
    );

    const category = CATEGORIES[categoryIndex] ?? CATEGORIES[0]!;
    const options = useMemo(() => {
        const list = ALL_OPTIONS[category.id as CategoryId].filter(
            opt => !opt.scopes || opt.scopes.includes(activeScope),
        );
        return list.map(opt =>
            opt.id === 'reasoningEffort'
                ? { ...opt, presets: resolvedModel.supportedEfforts }
                : opt,
        );
    }, [category.id, activeScope, resolvedModel.supportedEfforts]);

    const cursor = useListCursor({
        items: options,
        getKey: (opt) => opt.id,
    });
    const selectedOption = cursor.item;

    const statusRows = (error ? 1 : 0) + (saving ? 1 : 0);
    const extraChromeRows = (selectedOption ? INSPECTOR_TRAY_ROWS : 0) + statusRows;
    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSubtitle: true,
        hasFooter: true,
        extraChromeRows,
    });

    const { startRow, endRow } = computeVisibleRowWindow(options, cursor.index, layout.bodyMaxRows);
    const visibleOptions = options.slice(startRow, endRow);
    const footerRight = formatScrollPosition(cursor.index, options.length, startRow > 0, endRow < options.length);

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

    const { load: loadSystemOneModels, cancel: cancelSystemOneModels } = useAllProviderModelsLoader({
        getConfig: () => initialConfig,
        emptyMessage: 'No decision models found across configured providers.',
        onStart: (alreadyOpen) => {
            if (!alreadyOpen) setPicker({ stage: 'loading' });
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
                models: nextModels,
                isRefreshing: patch.isRefreshing,
                ...(notice ? { notice } : {}),
            };
        }),
        onClosedError: (message) => setPicker({ stage: 'error', message }),
    });

    const closePicker = useCallback(() => {
        cancelSystemOneModels();
        setPicker(null);
    }, [cancelSystemOneModels]);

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

    const getFirstOptionId = useCallback((catId: CategoryId, targetScope: SettingsScope): string | null => {
        const first = ALL_OPTIONS[catId].find(opt => !opt.scopes || opt.scopes.includes(targetScope));
        return first?.id ?? null;
    }, []);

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
            const nextScope: SettingsScope = activeScope === 'global' ? 'session' : 'global';
            setActiveScope(nextScope);
            cursor.reset(getFirstOptionId(category.id as CategoryId, nextScope));
            return;
        }
        if (key.leftArrow) {
            const nextIdx = (categoryIndex - 1 + CATEGORIES.length) % CATEGORIES.length;
            const nextCat = CATEGORIES[nextIdx]!.id as CategoryId;
            setCategoryIndex(nextIdx);
            cursor.reset(getFirstOptionId(nextCat, activeScope));
            return;
        }
        if (key.rightArrow) {
            const nextIdx = (categoryIndex + 1) % CATEGORIES.length;
            const nextCat = CATEGORIES[nextIdx]!.id as CategoryId;
            setCategoryIndex(nextIdx);
            cursor.reset(getFirstOptionId(nextCat, activeScope));
            return;
        }
        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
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
            case 'systemOneModel':
                void loadSystemOneModels({ purpose: 'decision' });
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
                terminalWidth={terminalWidth}
                onBack={() => setSubview(null)}
            />
        );
    }

    if (subview === 'shellApprovalRules') {
        return (
            <ShellRulesView
                rules={session.settings?.shellApprovalRules ?? []}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
                onBack={() => setSubview(null)}
            />
        );
    }

    if (picker?.stage === 'loading') {
        return (
            <ViewFrame
                title="System One decision model"
                titleColor={COLORS.focus}
                borderColor={COLORS.border}
                maxWidth={72}
                terminalWidth={terminalWidth}
                terminalHeight={terminalHeight}
                footerHints={[{ key: 'Esc', label: 'cancel' }]}
            >
                <Text color={COLORS.muted}>Fetching decision models…</Text>
            </ViewFrame>
        );
    }

    if (picker?.stage === 'error') {
        return (
            <ViewFrame
                title="Could not load models"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={72}
                terminalWidth={terminalWidth}
                terminalHeight={terminalHeight}
                footerHints={[
                    { key: 'Enter', label: 'back' },
                    { key: 'Esc', label: 'back' },
                ]}
            >
                <Text color={COLORS.muted} wrap="wrap">{picker.message}</Text>
            </ViewFrame>
        );
    }

    if (picker?.stage === 'model') {
        return (
            <ModelSelector
                models={picker.models}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
                activeModel={systemOne?.model}
                activeProvider={systemOne?.provider}
                isRefreshing={picker.isRefreshing}
                onRefresh={() => { void loadSystemOneModels({ forceRefresh: true, purpose: 'decision' }); }}
                title="System One decision model"
                titleColor={COLORS.focus}
                subtitle={picker.notice ? <Text color={COLORS.focus} wrap="truncate-end">{picker.notice}</Text> : undefined}
                actionVerb="select"
                onSelect={(selected) => {
                    closePicker();
                    void setSystemOneProviderAndModel(selected.provider, selected.name);
                }}
                onCancel={closePicker}
            />
        );
    }

    const scopeLocation = activeScope === 'global'
        ? formatHomePath(getConfigFile())
        : `session ${session.id}`;
    const scopeToggleWidth = 24;
    const clippedScopeLocation = clipText(scopeLocation, Math.max(0, layout.innerWidth - scopeToggleWidth - 2));

    const subtitle = (
        <Box flexDirection="row" justifyContent="space-between" width="100%">
            <Box flexDirection="row" flexShrink={0}>
                <Text bold={activeScope === 'global'} color={activeScope === 'global' ? COLORS.focus : COLORS.muted}>
                    {activeScope === 'global' ? '[Global]' : 'Global'}
                </Text>
                <Text color={COLORS.muted}> / </Text>
                <Text bold={activeScope === 'session'} color={activeScope === 'session' ? COLORS.focus : COLORS.muted}>
                    {activeScope === 'session' ? '[Session]' : 'Session'}
                </Text>
                <Text color={COLORS.muted}> (Tab)</Text>
            </Box>
            {clippedScopeLocation ? (
                <Box flexShrink={0}>
                    <Text color={COLORS.muted} wrap="truncate-end">{clippedScopeLocation}</Text>
                </Box>
            ) : null}
        </Box>
    );

    const footerBudget = Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const footerHints = inlineEdit
        ? [
            { key: 'Enter', label: 'save' },
            { key: 'Esc', label: 'cancel' },
        ]
        : fitPriorityFooterHints(
            [
                { key: '↑↓', label: 'option', priority: 0 },
                { key: '←→', label: 'tab', priority: 2 },
                { key: 'Tab', label: 'scope', priority: 1 },
                { key: 'Enter', label: 'change', priority: 0 },
                { key: 'e', label: 'edit', priority: 3 },
                { key: 'd', label: 'reset', priority: 3 },
                { key: 'Esc', label: 'close', priority: 0 },
            ],
            footerBudget,
        );

    const hairline = '─'.repeat(layout.innerWidth);
    const selectedFallback = selectedOption ? fallbackHintForOption(selectedOption) : null;
    const descLines = selectedOption
        ? wrapClippedLines(selectedOption.description, layout.innerWidth, 2)
        : [];
    const actionLine = selectedOption ? clipText(formatActionHint(selectedOption), layout.innerWidth) : ' ';
    const editHintLine = selectedOption?.editKind
        ? clipText('e enters a custom value', layout.innerWidth)
        : ' ';
    const resetHintLine = selectedOption && (selectedOption.settingKey || selectedOption.systemOneField || selectedOption.id === 'reasoningEffort')
        ? clipText(
            activeScope === 'session' && selectedOption.settingKey
                ? `d clears the session override${selectedFallback ? ` (${selectedFallback})` : ''}`
                : 'd restores the default',
            layout.innerWidth,
        )
        : ' ';

    return (
        <ViewFrame
            title="Settings"
            tabs={CATEGORIES}
            activeTabId={category.id}
            tabHintKey="←→"
            subtitle={subtitle}
            footerHints={footerHints}
            footerRight={footerRight || undefined}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={extraChromeRows}
        >
            {visibleOptions.map((option, idx) => {
                const actualIdx = startRow + idx;
                const isSelected = actualIdx === cursor.index;
                const val = valueForOption(option);
                const display = formatOptionValue(option, val);
                const source = sourceForOption(option);
                const fallbackHint = fallbackHintForOption(option);
                const { clippedLabel, clippedValue, clippedSource } = formatOptionRowColumns(
                    option.label,
                    display,
                    source,
                    fallbackHint,
                    layout.innerWidth,
                );

                return (
                    <Box key={option.id} flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
                        <Box flexDirection="row" flexShrink={1}>
                            <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                {isSelected ? '› ' : '  '}
                            </Text>
                            <Text bold={isSelected} {...(isSelected ? { color: COLORS.focus } : {})} wrap="truncate-end">
                                {clippedLabel}
                            </Text>
                        </Box>
                        <Box flexDirection="row" flexShrink={0}>
                            <Text {...(source === 'session' ? { color: COLORS.plan } : {})} bold={isSelected}>
                                {clippedValue}
                            </Text>
                            {clippedSource ? <Text color={COLORS.muted}>{clippedSource}</Text> : null}
                        </Box>
                    </Box>
                );
            })}

            {selectedOption ? (
                <>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    {inlineEdit ? (
                        <>
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(inlineEdit.option.description, layout.innerWidth)}
                            </Text>
                            <Box flexDirection="row" width="100%" flexShrink={0}>
                                <Text color={COLORS.focus}>Edit value: </Text>
                                <TextInput
                                    value={inlineEdit.value}
                                    onChange={(v) => setInlineEdit(prev => prev ? { ...prev, value: v, error: null } : null)}
                                    onSubmit={commitInlineEdit}
                                />
                            </Box>
                            <Text color={inlineEdit.error ? COLORS.danger : COLORS.muted} wrap="truncate-end">
                                {inlineEdit.error ? clipText(inlineEdit.error, layout.innerWidth) : ' '}
                            </Text>
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText('Enter saves · Esc cancels', layout.innerWidth)}
                            </Text>
                            <Text>{' '}</Text>
                        </>
                    ) : (
                        <>
                            <Text color={COLORS.muted} wrap="truncate-end">{descLines[0]}</Text>
                            <Text color={COLORS.muted} wrap="truncate-end">{descLines[1]}</Text>
                            <Text color={COLORS.muted} wrap="truncate-end">{actionLine}</Text>
                            <Text color={COLORS.muted} wrap="truncate-end">{editHintLine}</Text>
                            <Text color={COLORS.muted} wrap="truncate-end">{resetHintLine}</Text>
                        </>
                    )}
                </>
            ) : null}

            {error ? <Text color={COLORS.danger} wrap="truncate-end">{clipText(error, layout.innerWidth)}</Text> : null}
            {saving ? <Text color={COLORS.muted} wrap="truncate-end">{clipText('Saving…', layout.innerWidth)}</Text> : null}
        </ViewFrame>
    );
}
