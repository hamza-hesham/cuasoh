import { useCallback, useMemo, useState } from 'react';
import type { Key } from 'ink';
import { filterBySearch } from '../helpers/search.js';
import { isTerminalControlInput, stripTerminalEscapes } from '../components/TextInput.js';

export type SearchKeyOutcome = 'query_changed' | 'handled' | 'ignored';

export interface ListSearchOptions {
    /**
     * If true, pressing Return while searching exits search editing mode
     * without allowing the key to select an item (used for multi-action views
     * like ProviderManager where hotkeys like 'a' or 't' operate on the item).
     *
     * If false (default), Return is not consumed by search editing, allowing
     * pickers to immediately select the highlighted item.
     */
    exitOnReturn?: boolean;
}

export interface ListSearch<T> {
    /** Current search query (empty when not searching). */
    query: string;
    /** True while the user is typing a query. */
    isSearching: boolean;
    /** Items matching the current query. */
    filteredItems: T[];
    /**
     * Handles a keystroke for the search field.
     * Returns:
     * - 'query_changed': the search query string was modified (or cleared); callers should reset selection to 0.
     * - 'handled': the key was consumed by search mode without changing the query; callers must not reset selection.
     * - 'ignored': the key was not consumed by search; callers should process normal navigation/selection.
     */
    handleSearchKey: (input: string, key: Key) => SearchKeyOutcome;
    /** Drops the query and leaves search mode. */
    clearSearch: () => void;
}

/**
 * Search state shared by slash-activated list views.
 *
 * `/` opens the search field, printable characters extend the query, Backspace
 * removes the last character, Ctrl+W deletes the last word, Ctrl+U clears the
 * query, and Escape cancels the search (restoring the full list). The list
 * stays navigable with the arrow keys while searching.
 */
export function useListSearch<T>(
    items: readonly T[],
    getTerms: (item: T) => readonly (string | undefined)[],
    options?: ListSearchOptions,
): ListSearch<T> {
    const exitOnReturn = options?.exitOnReturn ?? false;
    const [query, setQuery] = useState('');
    const [isSearching, setIsSearching] = useState(false);

    const filteredItems = useMemo(
        () => filterBySearch(items, query, getTerms),
        [items, query, getTerms],
    );

    const clearSearch = useCallback(() => {
        setQuery('');
        setIsSearching(false);
    }, []);

    const handleSearchKey = useCallback((input: string, key: Key): SearchKeyOutcome => {
        if (key.escape) {
            if (isSearching || query) {
                const hadQuery = query.length > 0;
                clearSearch();
                return hadQuery ? 'query_changed' : 'handled';
            }
            return 'ignored';
        }

        if (!isSearching) {
            if (input === '/' && !key.ctrl && !key.meta) {
                setIsSearching(true);
                return 'handled';
            }
            return 'ignored';
        }

        if (key.return) {
            setIsSearching(false);
            return exitOnReturn ? 'handled' : 'ignored';
        }
        const lower = input.toLowerCase();
        if (key.ctrl && lower === 'u') {
            if (query.length > 0) {
                setQuery('');
                return 'query_changed';
            }
            return 'handled';
        }
        if (key.ctrl && lower === 'w') {
            if (query.length > 0) {
                setQuery((prev) => prev.replace(/\s*\S+\s*$/, ''));
                return 'query_changed';
            }
            return 'handled';
        }
        if (key.backspace || key.delete) {
            if (query.length > 0) {
                setQuery((prev) => prev.slice(0, -1));
                return 'query_changed';
            }
            setIsSearching(false);
            return 'handled';
        }
        if (isTerminalControlInput(input)) {
            return 'handled';
        }
        if (input && !key.ctrl && !key.meta && !key.tab) {
            const cleaned = stripTerminalEscapes(input);
            if (!cleaned) return 'handled';
            setQuery((prev) => prev + cleaned);
            return 'query_changed';
        }
        return 'ignored';
    }, [isSearching, query, exitOnReturn, clearSearch]);

    return { query, isSearching, filteredItems, handleSearchKey, clearSearch };
}
