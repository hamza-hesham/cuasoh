import React from 'react';
import { Box, Text } from 'ink';

interface SearchFieldProps {
    query: string;
    isSearching: boolean;
    /** Text shown when the search field is idle. */
    placeholder?: string;
    /** Number of items matching the query. */
    matchCount?: number;
    /** Total number of items before filtering. */
    totalCount?: number;
}

/**
 * The search row shown above provider/model lists.
 *
 * Idle it shows a dim hint; while typing it shows the live query with a block
 * cursor and how many of the total entries still match.
 */
export function SearchField({
    query,
    isSearching,
    placeholder = 'type to filter',
    matchCount,
    totalCount,
}: SearchFieldProps) {
    const count = matchCount !== undefined && totalCount !== undefined
        ? `${matchCount}/${totalCount}`
        : undefined;

    return (
        <Box flexDirection="row" justifyContent="space-between">
            {isSearching ? (
                <Box flexDirection="row">
                    <Text color="green" bold>{'/'}</Text>
                    <Text color="white">{query}</Text>
                    <Text color="green">█</Text>
                </Box>
            ) : query ? (
                // A filter is applied but the field is not being edited.
                <Box flexDirection="row">
                    <Text color="green" bold>{'/'}</Text>
                    <Text color="white">{query}</Text>
                </Box>
            ) : (
                <Box flexDirection="row">
                    <Text color="gray">{`/ ${placeholder}`}</Text>
                </Box>
            )}
            {count && <Text color="gray">{count}</Text>}
        </Box>
    );
}
