import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

export interface ProviderItem {
    name: string;
    displayName: string;
}

interface ProviderSelectorProps {
    providers: ProviderItem[];
    terminalHeight?: number;
    onSelect: (provider: ProviderItem) => void;
    onCancel: () => void;
}

export function ProviderSelector({ providers, terminalHeight, onSelect, onCancel }: ProviderSelectorProps) {
    const [providerIndex, setProviderIndex] = useState(0);

    useInput((_input, key) => {
        if (key.upArrow && providerIndex > 0) {
            setProviderIndex(providerIndex - 1);
        }
        if (key.downArrow && providerIndex < providers.length - 1) {
            setProviderIndex(providerIndex + 1);
        }
        if (key.return) {
            const provider = providers[providerIndex];
            if (provider) {
                onSelect(provider);
            }
        }
        if (key.escape) {
            onCancel();
        }
    });

    const visibleCount = Math.max(5, (terminalHeight || 24) - 10);
    let startIndex = 0;
    if (providers.length > visibleCount) {
        startIndex = providerIndex - Math.floor(visibleCount / 2);
        if (startIndex < 0) startIndex = 0;
        if (startIndex > providers.length - visibleCount) startIndex = providers.length - visibleCount;
    }
    const visibleProviders = providers.slice(startIndex, startIndex + visibleCount);

    return (
        <Box borderStyle="single" flexDirection="column" borderColor="cyan" width="100%" paddingX={1}>
            <Text bold color="green">Select a provider:</Text>
            <Box flexDirection="column" paddingY={1}>
                {providers.length === 0 ? (
                    <Text color="yellow">No providers found.</Text>
                ) : (
                    visibleProviders.map((p, idx) => {
                        const actualIndex = startIndex + idx;
                        return (
                            <Text key={p.name} color={actualIndex === providerIndex ? 'green' : 'gray'} bold={actualIndex === providerIndex}>
                                {actualIndex === providerIndex ? '> ' : '  '}{p.displayName || p.name}
                            </Text>
                        );
                    })
                )}
            </Box>
            {providers.length > 0 && (
                <Text color="gray">Use up/down arrows and Enter to select ({providerIndex + 1}/{providers.length}). Esc to cancel.</Text>
            )}
        </Box>
    );
}
