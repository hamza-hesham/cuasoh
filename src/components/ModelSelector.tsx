import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

export interface Model {
    name: string;
    displayName?: string;
}

interface ModelSelectorProps {
    models: Model[];
    terminalHeight?: number;
    terminalWidth?: number;
    onSelect: (model: Model) => void;
    onCancel: () => void;
}

export function ModelSelector({ models, terminalHeight, terminalWidth, onSelect, onCancel }: ModelSelectorProps) {
    const [modelIndex, setModelIndex] = useState(0);

    useInput((_input, key) => {
        if (key.upArrow && modelIndex > 0) {
            setModelIndex(modelIndex - 1);
        }
        if (key.downArrow && modelIndex < models.length - 1) {
            setModelIndex(modelIndex + 1);
        }
        if (key.return) {
            const model = models[modelIndex];
            if (model) {
                onSelect(model);
            }
        }
        if (key.escape) {
            onCancel();
        }
    });

    // StatusBar takes ~3 lines, ModelSelector padding/border takes ~6 lines.
    const visibleCount = Math.max(5, (terminalHeight || 24) - 10);
    let startIndex = 0;
    if (models.length > visibleCount) {
        startIndex = modelIndex - Math.floor(visibleCount / 2);
        if (startIndex < 0) startIndex = 0;
        if (startIndex > models.length - visibleCount) startIndex = models.length - visibleCount;
    }
    const visibleModels = models.slice(startIndex, startIndex + visibleCount);

    return (
        <Box borderStyle="single" flexDirection="column" borderColor="cyan" width="100%" paddingX={1}>
            <Text bold color="green">Select a model:</Text>
            <Box flexDirection="column" paddingY={1}>
                {models.length === 0 ? (
                    <Text color="yellow">No models found.</Text>
                ) : (
                    visibleModels.map((m, idx) => {
                        const actualIndex = startIndex + idx;
                        // Box border (2) + paddingX (2) + "> " prefix (2)
                        const maxNameWidth = Math.max(16, (terminalWidth || 80) - 8);
                        const raw = m.displayName || m.name;
                        const label = raw.length > maxNameWidth ? raw.slice(0, maxNameWidth - 1) + '…' : raw;
                        return (
                            <Text key={`${actualIndex}-${m.name}`} color={actualIndex === modelIndex ? 'green' : 'gray'} bold={actualIndex === modelIndex}>
                                {actualIndex === modelIndex ? '> ' : '  '}{label}
                            </Text>
                        );
                    })
                )}
            </Box>
            {models.length > 0 && (
                <Text color="gray">Use up/down arrows and Enter to select ({modelIndex + 1}/{models.length}). Esc to cancel.</Text>
            )}
        </Box>
    );
}
