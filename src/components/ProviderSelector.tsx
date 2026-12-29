import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import { COLORS } from '../constants/theme.js';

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

const providerSearchTerms = (p: ProviderItem): readonly (string | undefined)[] => [p.name, p.displayName];

export function ProviderSelector({ providers, terminalHeight, onSelect, onCancel }: ProviderSelectorProps) {
    const [providerIndex, setProviderIndex] = useState(0);
    const search = useListSearch<ProviderItem>(providers, providerSearchTerms);
    const filteredProviders = search.filteredItems;

    // Keep the selection valid when the filter changes.
    useEffect(() => {
        setProviderIndex((prev) => Math.min(prev, Math.max(0, filteredProviders.length - 1)));
    }, [filteredProviders.length]);

    useInput((input, key) => {
        const outcome = search.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            setProviderIndex(0);
            return;
        }
        if (outcome === 'handled') {
            return;
        }
        if (key.upArrow && providerIndex > 0) {
            setProviderIndex(providerIndex - 1);
        }
        if (key.downArrow && providerIndex < filteredProviders.length - 1) {
            setProviderIndex(providerIndex + 1);
        }
        if (key.return) {
            const provider = filteredProviders[providerIndex];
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
    if (filteredProviders.length > visibleCount) {
        startIndex = providerIndex - Math.floor(visibleCount / 2);
        if (startIndex < 0) startIndex = 0;
        if (startIndex > filteredProviders.length - visibleCount) startIndex = filteredProviders.length - visibleCount;
    }
    const visibleProviders = filteredProviders.slice(startIndex, startIndex + visibleCount);

    return (
        <Box borderStyle="single" flexDirection="column" borderColor={COLORS.border} width="100%" paddingX={1}>
            <Text bold>Select a provider:</Text>
            <SearchField
                query={search.query}
                isSearching={search.isSearching}
                placeholder="search providers"
                matchCount={filteredProviders.length}
                totalCount={providers.length}
            />
            <Box flexDirection="column" paddingY={1}>
                {providers.length === 0 ? (
                    <Text color={COLORS.muted}>No providers found.</Text>
                ) : filteredProviders.length === 0 ? (
                    <Text color={COLORS.muted}>No providers match "{search.query}".</Text>
                ) : (
                    visibleProviders.map((p, idx) => {
                        const actualIndex = startIndex + idx;
                        return (
                            <Text key={p.name} color={actualIndex === providerIndex ? COLORS.focus : 'gray'} bold={actualIndex === providerIndex}>
                                {actualIndex === providerIndex ? '› ' : '  '}{p.displayName || p.name}
                            </Text>
                        );
                    })
                )}
            </Box>
            {filteredProviders.length > 0 ? (
                <Text color={COLORS.muted}>Use up/down arrows and Enter to select ({providerIndex + 1}/{filteredProviders.length}). / to search. Esc to cancel.</Text>
            ) : (
                <Text color={COLORS.muted}>{search.query ? 'Esc to clear search · Esc to cancel' : 'Esc to cancel'}</Text>
            )}
        </Box>
    );
}
