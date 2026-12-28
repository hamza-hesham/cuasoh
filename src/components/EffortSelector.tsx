import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { BRAND } from '../constants/theme.js';

interface EffortSelectorProps {
    options: readonly string[];
    currentEffort?: string | undefined;
    terminalHeight?: number;
    terminalWidth?: number;
    onSelect: (effort: string) => void;
    onCancel: () => void;
}

export function EffortSelector({ options, currentEffort, terminalHeight, terminalWidth, onSelect, onCancel }: EffortSelectorProps) {
    const initialIndex = Math.max(0, options.indexOf(currentEffort ?? ''));
    const [effortIndex, setEffortIndex] = useState(initialIndex);

    useInput((_input, key) => {
        if ((key.upArrow || (key.shift && key.tab)) && effortIndex > 0) {
            setEffortIndex(effortIndex - 1);
        } else if ((key.shift && key.tab) && effortIndex === 0 && options.length > 0) {
            setEffortIndex(options.length - 1);
        }
        if ((key.downArrow || (key.tab && !key.shift)) && effortIndex < options.length - 1) {
            setEffortIndex(effortIndex + 1);
        } else if ((key.tab && !key.shift) && effortIndex === options.length - 1 && options.length > 0) {
            setEffortIndex(0);
        }
        if (key.return) {
            const effort = options[effortIndex];
            if (effort) {
                onSelect(effort);
            }
        }
        if (key.escape) {
            onCancel();
        }
    });

    // Matches ModelSelector's windowing so both pickers occupy the same height.
    const visibleCount = Math.max(5, (terminalHeight || 24) - 10);
    let startIndex = 0;
    if (options.length > visibleCount) {
        startIndex = effortIndex - Math.floor(visibleCount / 2);
        if (startIndex < 0) startIndex = 0;
        if (startIndex > options.length - visibleCount) startIndex = options.length - visibleCount;
    }
    const visibleOptions = options.slice(startIndex, startIndex + visibleCount);

    return (
        <Box borderStyle="single" flexDirection="column" borderColor={BRAND.amber} width="100%" paddingX={1}>
            <Text bold color={BRAND.gold}>Select a reasoning effort level:</Text>
            <Box flexDirection="column" paddingY={1}>
                {options.length === 0 ? (
                    <Text color={BRAND.butter}>This model does not support reasoning effort levels.</Text>
                ) : (
                    visibleOptions.map((effort, idx) => {
                        const actualIndex = startIndex + idx;
                        const isSelected = actualIndex === effortIndex;
                        const isCurrent = effort === currentEffort;
                        return (
                            <Text key={`${actualIndex}-${effort}`} color={isSelected ? BRAND.gold : 'gray'} bold={isSelected}>
                                {isSelected ? '› ' : '  '}{effort}{isCurrent ? ' (current)' : ''}
                            </Text>
                        );
                    })
                )}
            </Box>
            {options.length > 0 && (
                <Text color="gray">Use up/down arrows or Tab/Shift+Tab and Enter to select ({effortIndex + 1}/{options.length}). Esc to cancel.</Text>
            )}
        </Box>
    );
}
