import React from 'react';
import { Box, Text, useInput } from 'ink';
import { COLORS } from '../constants/theme.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';

export interface EffortSelectorProps {
    options: readonly string[];
    currentEffort?: string | undefined;
    terminalHeight?: number;
    terminalWidth?: number;
    onSelect: (effort: string) => void;
    onCancel: () => void;
}

const EFFORT_MAX_WIDTH = 68;

export function EffortSelector({
    options,
    currentEffort,
    terminalHeight,
    terminalWidth,
    onSelect,
    onCancel,
}: EffortSelectorProps) {
    const cursor = useListCursor({
        items: options,
        getKey: (e) => e,
        isActive: (e) => e === currentEffort,
    });

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        maxWidth: EFFORT_MAX_WIDTH,
        hasFooter: true,
    });

    useInput((input, key) => {
        if (key.escape) {
            onCancel();
            return;
        }
        if (key.return) {
            if (cursor.item !== undefined) {
                onSelect(cursor.item);
            }
            return;
        }
        if (key.tab) {
            if (options.length > 0) {
                const delta = key.shift ? -1 : 1;
                cursor.moveTo((cursor.index + delta + options.length) % options.length);
            }
            return;
        }
        handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2));
    });

    const { startRow, endRow } = computeVisibleRowWindow(options, cursor.index, layout.bodyMaxRows);
    const visibleOptions = options.slice(startRow, endRow);
    const footerRight = formatScrollPosition(
        cursor.index,
        options.length,
        startRow > 0,
        endRow < options.length,
    );
    const footerBudget = layout.innerWidth - (footerRight ? footerRight.length + 2 : 0);
    const footerHints: FooterHint[] = options.length === 0
        ? [{ key: 'Esc', label: 'close' }]
        : [
            ...(footerBudget >= 34 ? [{ key: '↑↓', label: 'move' }] : []),
            ...(footerBudget >= 46 ? [{ key: 'Tab', label: 'cycle' }] : []),
            ...(footerBudget >= 19 ? [{ key: 'Enter', label: 'select' }] : []),
            { key: 'Esc', label: 'close' },
        ];

    return (
        <ViewFrame
            title="Select reasoning effort"
            maxWidth={EFFORT_MAX_WIDTH}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            footerHints={footerHints}
            footerRight={footerRight}
        >
            {options.length === 0 ? (
                <Text color={COLORS.muted}>This model does not support reasoning effort levels.</Text>
            ) : (
                visibleOptions.map((effort, idx) => {
                    const actualIndex = startRow + idx;
                    const isSelected = actualIndex === cursor.index;
                    const isCurrent = effort === currentEffort;
                    const maxLabelLen = Math.max(1, layout.innerWidth - 2 - (isCurrent ? 10 : 0));
                    const clippedLabel = clipText(effort, maxLabelLen);

                    return (
                        <Box
                            key={`${actualIndex}-${effort}`}
                            flexDirection="row"
                            justifyContent="space-between"
                            width="100%"
                            flexShrink={0}
                        >
                            <Box flexDirection="row" flexShrink={1}>
                                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                    {isSelected ? '› ' : '  '}
                                </Text>
                                <Text
                                    {...(isSelected ? { color: COLORS.focus } : {})}
                                    bold={isSelected}
                                    wrap="truncate-end"
                                >
                                    {clippedLabel}
                                </Text>
                                {isCurrent ? <Text color={COLORS.plan}>{' ●'}</Text> : null}
                            </Box>
                            {isCurrent ? (
                                <Box flexShrink={0}>
                                    <Text color={COLORS.muted}>current</Text>
                                </Box>
                            ) : null}
                        </Box>
                    );
                })
            )}
        </ViewFrame>
    );
}
