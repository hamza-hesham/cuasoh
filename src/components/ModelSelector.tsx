import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import { COLORS } from '../constants/theme.js';

export interface Model {
    name: string;
    displayName?: string;
}

export interface ModelSelectorProps {
    models: Model[];
    terminalHeight?: number;
    terminalWidth?: number;
    maxVisibleCount?: number;
    listPaddingY?: number;
    onSelect: (model: Model) => void;
    onCancel?: () => void;
    title?: string;
    titleColor?: string;
    subtitle?: React.ReactNode;
    actionVerb?: string;
    borderStyle?: React.ComponentProps<typeof Box>['borderStyle'] | 'none' | false;
    borderLeft?: boolean;
    borderRight?: boolean;
    borderTop?: boolean;
    borderBottom?: boolean;
    borderColor?: string;
    paddingX?: number;
    paddingY?: number;
}

const modelSearchTerms = (m: Model): readonly (string | undefined)[] => [m.name, m.displayName];

export function ModelSelector({
    models,
    terminalHeight,
    terminalWidth,
    maxVisibleCount,
    listPaddingY,
    onSelect,
    onCancel,
    title = 'Select a model:',
    titleColor = COLORS.focus,
    subtitle,
    actionVerb = 'select',
    borderStyle = 'single',
    borderLeft,
    borderRight,
    borderTop,
    borderBottom,
    borderColor,
    paddingX,
    paddingY,
}: ModelSelectorProps) {
    const [modelIndex, setModelIndex] = useState(0);
    const search = useListSearch<Model>(models, modelSearchTerms);
    const filteredModels = search.filteredItems;

    // Keep the selection valid when the filter changes.
    useEffect(() => {
        setModelIndex((prev) => Math.min(prev, Math.max(0, filteredModels.length - 1)));
    }, [filteredModels.length]);

    useInput((input, key) => {
        const outcome = search.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            setModelIndex(0);
            return;
        }
        if (outcome === 'handled') {
            return;
        }
        if (key.upArrow && modelIndex > 0) {
            setModelIndex(modelIndex - 1);
        }
        if (key.downArrow && modelIndex < filteredModels.length - 1) {
            setModelIndex(modelIndex + 1);
        }
        if (key.return) {
            const model = filteredModels[modelIndex];
            if (model) {
                onSelect(model);
            }
        }
        if (key.escape) {
            onCancel?.();
        }
    });

    // StatusBar takes ~3 lines, ModelSelector padding/border takes ~6 lines.
    const calculatedVisible = Math.max(5, (terminalHeight || 24) - 10);
    const visibleCount = maxVisibleCount !== undefined
        ? Math.max(3, maxVisibleCount)
        : calculatedVisible;
    let startIndex = 0;
    if (filteredModels.length > visibleCount) {
        startIndex = modelIndex - Math.floor(visibleCount / 2);
        if (startIndex < 0) startIndex = 0;
        if (startIndex > filteredModels.length - visibleCount) startIndex = filteredModels.length - visibleCount;
    }
    const visibleModels = filteredModels.slice(startIndex, startIndex + visibleCount);

    const resolvedBorderStyle = (borderStyle === 'none' || borderStyle === false) ? undefined : borderStyle;
    const resolvedBorderColor = borderColor ?? (resolvedBorderStyle ? COLORS.border : undefined);
    const resolvedPaddingX = paddingX !== undefined ? paddingX : (resolvedBorderStyle ? 1 : undefined);
    const resolvedPaddingY = paddingY !== undefined ? paddingY : (resolvedBorderStyle ? undefined : 1);

    return (
        <Box
            borderStyle={resolvedBorderStyle}
            borderLeft={borderLeft}
            borderRight={borderRight}
            borderTop={borderTop}
            borderBottom={borderBottom}
            flexDirection="column"
            borderColor={resolvedBorderColor}
            width="100%"
            paddingX={resolvedPaddingX}
            paddingY={resolvedPaddingY}
        >
            <Text bold color={titleColor}>{title}</Text>
            {subtitle}
            <SearchField
                query={search.query}
                isSearching={search.isSearching}
                placeholder="search models"
                matchCount={filteredModels.length}
                totalCount={models.length}
            />
            <Box flexDirection="column" paddingY={listPaddingY !== undefined ? listPaddingY : 1}>
                {models.length === 0 ? (
                    <Text color={COLORS.muted}>No models found.</Text>
                ) : filteredModels.length === 0 ? (
                    <Text color={COLORS.muted}>No models match "{search.query}".</Text>
                ) : (
                    visibleModels.map((m, idx) => {
                        const actualIndex = startIndex + idx;
                        // Box border (2) + paddingX (2) + "› " prefix (2)
                        const maxNameWidth = Math.max(16, (terminalWidth || 80) - 8);
                        const raw = m.displayName || m.name;
                        const label = raw.length > maxNameWidth ? raw.slice(0, maxNameWidth - 1) + '…' : raw;
                        return (
                            <Text key={`${actualIndex}-${m.name}`} color={actualIndex === modelIndex ? COLORS.focus : 'gray'} bold={actualIndex === modelIndex}>
                                {actualIndex === modelIndex ? '› ' : '  '}{label}
                            </Text>
                        );
                    })
                )}
            </Box>
            {filteredModels.length > 0 ? (
                <Text color={COLORS.muted}>Use up/down arrows and Enter to {actionVerb} ({modelIndex + 1}/{filteredModels.length}). / to search.{onCancel ? ' Esc to cancel.' : ''}</Text>
            ) : (
                <Text color={COLORS.muted}>{search.query ? (onCancel ? 'Esc to clear search · Esc to cancel' : 'Esc to clear search') : (onCancel ? 'Esc to cancel' : '')}</Text>
            )}
        </Box>
    );
}
