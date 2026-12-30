import { useCallback, useEffect, useState } from 'react';
import type { Key } from 'ink';
import { isTerminalControlInput, stripTerminalEscapes } from '../components/TextInput.js';

export interface UseListCursorOptions<T> {
    items: readonly T[];
    getKey: (item: T) => string;
    /** Optional predicate identifying the currently active item (auto-focused until the user interacts). */
    isActive?: ((item: T) => boolean) | undefined;
    /** When false, suppresses automatic snapping to the active item (e.g. while a search query is active). */
    followActive?: boolean | undefined;
}

export interface ListCursor<T> {
    index: number;
    count: number;
    item: T | undefined;
    key: string | null;
    moveTo: (index: number) => void;
    moveBy: (delta: number) => void;
    anchorTo: (key: string | null, fallbackIndex?: number) => void;
    reset: (preferredKey?: string | null) => void;
}

/**
 * Key-anchored list cursor for interactive TUI views: keeps focus on the same item
 * across live list updates/reorders and follows a late-arriving active item until
 * the user interacts.
 */
export function useListCursor<T>({
    items,
    getKey,
    isActive,
    followActive = true,
}: UseListCursorOptions<T>): ListCursor<T> {
    const [cursor, setCursor] = useState<{ key: string | null; index: number; touched: boolean }>(() => {
        const idx = isActive ? items.findIndex(isActive) : -1;
        const item = items[idx >= 0 ? idx : 0];
        return { key: item !== undefined ? getKey(item) : null, index: idx >= 0 ? idx : 0, touched: false };
    });

    const activeIdx = followActive && isActive ? items.findIndex(isActive) : -1;
    const keyIdx = cursor.key !== null ? items.findIndex((item) => getKey(item) === cursor.key) : -1;
    const index =
        !cursor.touched && activeIdx >= 0
            ? activeIdx
            : keyIdx >= 0
                ? keyIdx
                : Math.min(cursor.index, Math.max(0, items.length - 1));

    const item = items[index];
    const key = item !== undefined ? getKey(item) : null;

    useEffect(() => {
        if (cursor.key === null && key !== null && (cursor.touched || activeIdx < 0)) {
            setCursor((prev) => (prev.key === null ? { ...prev, key, index } : prev));
        }
    }, [cursor.key, cursor.touched, activeIdx, key, index]);

    const moveTo = useCallback((nextIndex: number) => {
        if (items.length === 0) return;
        const clamped = Math.max(0, Math.min(nextIndex, items.length - 1));
        const target = items[clamped];
        setCursor({ key: target !== undefined ? getKey(target) : null, index: clamped, touched: true });
    }, [items, getKey]);

    const moveBy = useCallback((delta: number) => {
        moveTo(index + delta);
    }, [index, moveTo]);

    const anchorTo = useCallback((targetKey: string | null, fallbackIndex = index) => {
        setCursor({ key: targetKey, index: fallbackIndex, touched: true });
    }, [index]);

    const reset = useCallback((preferredKey: string | null = null) => {
        setCursor({ key: preferredKey, index: 0, touched: true });
    }, []);

    return { index, count: items.length, item, key, moveTo, moveBy, anchorTo, reset };
}

/** Handles ↑/↓, Ctrl+P/Ctrl+N, and PageUp/PageDown list navigation. Returns true if handled. */
export function handleListNavKey(
    input: string,
    key: Key,
    cursor: Pick<ListCursor<unknown>, 'index' | 'count' | 'moveBy'>,
    pageSize: number,
): boolean {
    const lower = input.toLowerCase();
    if (key.upArrow || (key.ctrl && lower === 'p')) {
        if (cursor.index > 0) cursor.moveBy(-1);
        return true;
    }
    if (key.downArrow || (key.ctrl && lower === 'n')) {
        if (cursor.index < cursor.count - 1) cursor.moveBy(1);
        return true;
    }
    if (key.pageUp || key.pageDown) {
        if (cursor.count > 0) {
            const step = Math.max(1, pageSize);
            cursor.moveBy(key.pageDown ? step : -step);
        }
        return true;
    }
    return false;
}

/** Handles always-on search editing (Ctrl+U, Ctrl+W, Backspace/Delete, and printable text). */
export function handleSearchEditKey(
    input: string,
    key: Key,
    query: string,
    updateQuery: (next: string | ((prev: string) => string)) => void,
): boolean {
    const lower = input.toLowerCase();
    if (key.ctrl && lower === 'u') {
        if (query.length > 0) updateQuery('');
        return true;
    }
    if (key.ctrl && lower === 'w') {
        if (query.length > 0) updateQuery((prev) => prev.replace(/\s*\S+\s*$/, ''));
        return true;
    }
    if (key.backspace || key.delete) {
        if (query.length > 0) updateQuery((prev) => prev.slice(0, -1));
        return true;
    }
    if (
        key.ctrl ||
        key.meta ||
        key.tab ||
        key.return ||
        key.escape ||
        key.upArrow ||
        key.downArrow ||
        key.leftArrow ||
        key.rightArrow ||
        isTerminalControlInput(input) ||
        !input
    ) {
        return false;
    }
    const cleaned = stripTerminalEscapes(input);
    if (!cleaned) return false;
    updateQuery((prev) => prev + cleaned);
    return true;
}
