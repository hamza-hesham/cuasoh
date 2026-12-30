import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as path from 'path';
import { Box, Text, useInput, type Key } from 'ink';
import { COLORS } from '../constants/theme.js';
import { filterBySearch } from '../helpers/search.js';
import {
    formatPath,
    homeDir,
    isDirectory,
    listDirEntries,
    startSystemDirSearch,
    type DirEntry,
} from '../hooks/useDirectoryBrowser.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';
import { isTerminalControlInput, stripTerminalEscapes } from './TextInput.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';

interface DirBrowserProps {
    /** Directory the browser starts in — the project root is the relevant neighborhood. */
    startPath: string;
    /** Called with the directory the user chose to allow. */
    onSelect: (dirPath: string) => void;
    onBack: () => void;
    /** Line shown near the footer (last add result). */
    status?: string | undefined;
    terminalHeight: number;
    terminalWidth: number;
}

const entryTerms = (e: DirEntry): readonly (string | undefined)[] => [e.name, e.absolutePath];
const getEntryKey = (e: DirEntry): string => e.absolutePath;

/**
 * Drops lowest-priority (highest priority number) hints from right to left
 * until the rendered footer fits within `maxWidth`, preserving display order
 * and priority-0 hints (such as primary actions and `Esc`).
 */
export function fitPrioritizedFooterHints(
    items: ReadonlyArray<{ hint: FooterHint; priority: number }>,
    maxWidth: number,
): FooterHint[] {
    const kept = items.map(() => true);
    const calcWidth = () => {
        let width = 0;
        let count = 0;
        for (let i = 0; i < items.length; i++) {
            if (!kept[i]) continue;
            const h = items[i]!.hint;
            width += (count > 0 ? 3 : 0) + h.key.length + 1 + h.label.length;
            count++;
        }
        return width;
    };

    const dropOrder = items
        .map((item, idx) => ({ idx, priority: item.priority }))
        .filter((x) => x.priority > 0)
        .sort((a, b) => b.priority - a.priority || b.idx - a.idx);

    for (const candidate of dropOrder) {
        if (calcWidth() <= maxWidth) break;
        kept[candidate.idx] = false;
    }
    return items.filter((_, i) => kept[i]).map((item) => item.hint);
}

/**
 * Filesystem browser for picking a directory to allow — any directory on the
 * system can be added, anywhere.
 *
 * Enter is the only way to add — on a directory it allows that directory, on a file
 * it allows the file's parent, so the highlighted item is always what gets added and
 * there is no separate "add" key to remember. Arrow keys walk the tree (←/→/Backspace
 * climb); `.` toggles hidden entries. Typing a query switches the list from the
 * current directory's entries to a debounced, progressive whole-filesystem search.
 * `p` opens a path field for an absolute or `~`-relative jump with Tab completion;
 * `~` goes home and `/` goes to the filesystem root.
 */
export function DirBrowser({ startPath, onSelect, onBack, status, terminalHeight, terminalWidth }: DirBrowserProps) {
    const [currentPath, setCurrentPath] = useState(startPath);
    const [showHidden, setShowHidden] = useState(false);
    const [entries, setEntries] = useState<DirEntry[]>(() => listDirEntries(startPath, showHidden));
    const [error, setError] = useState<string | undefined>(undefined);
    const [query, setQuery] = useState('');
    const [isSearching, setIsSearching] = useState(false);
    const [mode, setMode] = useState<'browse' | 'path'>('browse');
    const [pathInput, setPathInput] = useState('');

    const searching = query.length > 0;
    // Debounced query — the filesystem walk only kicks off after typing pauses,
    // so smooth typing never thrashes the search or re-runs the walk per keystroke.
    const [debouncedQuery, setDebouncedQuery] = useState(query);
    useEffect(() => {
        if (!query) {
            setDebouncedQuery('');
            return;
        }
        const t = setTimeout(() => setDebouncedQuery(query), 200);
        return () => clearTimeout(t);
    }, [query]);

    const debouncedSearching = debouncedQuery.length > 0;
    const [systemResults, setSystemDirs] = useState<DirEntry[]>([]);
    const [searchLoading, setSearchLoading] = useState(false);
    const searchRef = useRef<ReturnType<typeof startSystemDirSearch> | null>(null);

    // No query: the current directory's direct entries. With a query: a progressive,
    // cancellable walk of the whole filesystem — results stream in as they are found
    // instead of freezing the UI for the duration of the walk.
    useEffect(() => {
        if (!debouncedSearching) {
            searchRef.current?.cancel();
            setSystemDirs(prev => (prev.length === 0 ? prev : []));
            setSearchLoading(prev => (prev ? false : prev));
            return;
        }
        let disposed = false;
        const controller = startSystemDirSearch((batch) => {
            if (!disposed) setSystemDirs(prev => [...prev, ...batch]);
        }, { includeHidden: showHidden });
        setSystemDirs([]);
        setSearchLoading(true);
        searchRef.current?.cancel();
        searchRef.current = controller;
        controller.done.then((dirs) => {
            if (disposed) return;
            setSystemDirs(dirs);
            setSearchLoading(false);
        });
        return () => {
            disposed = true;
            controller.cancel();
        };
    }, [debouncedSearching, showHidden]);

    const visibleEntries = useMemo(
        () => searching ? filterBySearch(systemResults, query, entryTerms) : entries,
        [searching, systemResults, entries, query],
    );

    const cursor = useListCursor({
        items: visibleEntries,
        getKey: getEntryKey,
    });

    const showBottomError = mode === 'browse' && Boolean(error) && visibleEntries.length > 0;
    const extraChromeRows = mode === 'path'
        ? 2 + (status ? 1 : 0) // path prompt + hairline + optional status
        : (showBottomError ? 1 : 0) + (status ? 1 : 0);

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSubtitle: true,
        hasSearch: mode === 'browse',
        hasFooter: true,
        extraChromeRows,
    });

    const clearQuery = useCallback(() => {
        setQuery('');
        setDebouncedQuery('');
        setIsSearching(false);
        cursor.reset();
    }, [cursor]);

    const navigateTo = useCallback((target: string) => {
        const resolved = path.isAbsolute(target) ? target : path.resolve(currentPath, target);
        const listed = listDirEntries(resolved, showHidden);
        setCurrentPath(resolved);
        setEntries(listed);
        setQuery('');
        setDebouncedQuery('');
        setIsSearching(false);
        cursor.reset();
        // A directory that cannot be read is entered but empty — surfacing that is
        // better than silently showing the previous directory's contents.
        setError(listed.length === 0 ? `Nothing readable in ${resolved}` : undefined);
    }, [currentPath, showHidden, cursor]);

    const goUp = useCallback(() => {
        const parent = path.dirname(currentPath);
        if (parent !== currentPath) navigateTo(parent);
    }, [currentPath, navigateTo]);

    const addHighlighted = useCallback(() => {
        const entry = cursor.item;
        if (!entry) {
            onSelect(currentPath);
            return;
        }
        // A file is allowed as its parent directory, matching the guard's behavior.
        onSelect(entry.isDirectory ? entry.absolutePath : path.dirname(entry.absolutePath));
    }, [cursor.item, currentPath, onSelect]);

    const drillIn = useCallback(() => {
        const entry = cursor.item;
        if (!entry) return;
        if (entry.isDirectory) navigateTo(entry.absolutePath);
        // A file is allowed as its parent directory, matching Enter and the guard.
        else onSelect(path.dirname(entry.absolutePath));
    }, [cursor.item, navigateTo, onSelect]);

    const resolvePathInput = (trimmed: string): string => {
        if (trimmed === '~') return homeDir();
        if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
            return path.join(homeDir(), trimmed.slice(2));
        }
        if (path.isAbsolute(trimmed)) return trimmed;
        // Relative paths resolve against the directory currently browsed.
        return path.resolve(currentPath, trimmed);
    };

    const submitPath = () => {
        const trimmed = pathInput.trim();
        if (!trimmed) {
            setMode('browse');
            return;
        }
        const resolved = resolvePathInput(trimmed);
        if (isDirectory(resolved)) {
            onSelect(resolved);
            return;
        }
        // A path that is not a directory (or does not exist) adds its nearest
        // existing parent, so a partial path still lands somewhere useful.
        const parent = path.dirname(resolved);
        if (isDirectory(parent)) {
            onSelect(parent);
            return;
        }
        setError(`No directory at ${resolved}`);
        setMode('browse');
        setPathInput('');
    };

    const tabStateRef = useRef<{ dirPrefix: string; candidates: string[]; index: number } | null>(null);

    // Tab completion against the typed path's directory: completes the first
    // match, cycles on repeat Tabs. Returns the completed path or null.
    const tabComplete = (raw: string): string | null => {
        if (tabStateRef.current) {
            const state = tabStateRef.current;
            state.index = (state.index + 1) % state.candidates.length;
            return `${state.dirPrefix}${state.candidates[state.index]!}`;
        }

        const trimmed = raw.trim();
        if (!trimmed) return null;

        let dirPrefix: string;
        let baseName: string;
        let dirPart: string;

        if (trimmed === '~') {
            dirPrefix = '~/';
            baseName = '';
            dirPart = homeDir();
        } else if (trimmed.endsWith('/') || trimmed.endsWith('\\')) {
            dirPrefix = trimmed;
            baseName = '';
            dirPart = resolvePathInput(trimmed);
        } else {
            const lastSep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
            if (lastSep >= 0) {
                dirPrefix = trimmed.slice(0, lastSep + 1);
                baseName = trimmed.slice(lastSep + 1);
                dirPart = resolvePathInput(dirPrefix);
            } else {
                dirPrefix = '';
                baseName = trimmed;
                dirPart = currentPath;
            }
        }

        if (!isDirectory(dirPart)) return null;
        const candidates = listDirEntries(dirPart, true)
            .map(e => e.name)
            .filter(n => n.toLowerCase().startsWith(baseName.toLowerCase()));
        if (candidates.length === 0) return null;

        tabStateRef.current = { dirPrefix, candidates, index: 0 };
        return `${dirPrefix}${candidates[0]!}`;
    };

    const handlePathKey = (input: string, key: Key) => {
        if (key.tab) {
            const completed = tabComplete(pathInput);
            if (completed) setPathInput(completed);
            return;
        }
        tabStateRef.current = null;
        if (key.escape) {
            setMode('browse');
            setPathInput('');
            return;
        }
        if (key.return) {
            submitPath();
            return;
        }
        if (key.backspace || key.delete) {
            setPathInput(prev => prev.slice(0, -1));
            return;
        }
        if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.pageUp || key.pageDown) return;
        if (!input || key.ctrl || key.meta || isTerminalControlInput(input)) return;
        const cleaned = stripTerminalEscapes(input);
        if (cleaned) setPathInput(prev => prev + cleaned);
    };

    useInput((input, key) => {
        if (mode === 'path') {
            handlePathKey(input, key);
            return;
        }

        // Mode shortcuts (p / ~ / / / .) must be checked before generic printable
        // characters become search query text — otherwise typing the first
        // character flips into search mode and the shortcuts become unreachable.
        if (!isSearching && !query && !key.ctrl && !key.meta) {
            if (input === 'p') {
                setMode('path');
                setPathInput('');
                return;
            }
            if (input === '~') {
                navigateTo(homeDir());
                return;
            }
            if (input === '/') {
                navigateTo(path.parse(currentPath).root || '/');
                return;
            }
            if (input === '.') {
                setShowHidden(prev => !prev);
                // Re-list the current directory with the new visibility.
                setEntries(listDirEntries(currentPath, !showHidden));
                return;
            }
        }

        // Backspace with no query climbs out of the current directory.
        if ((key.backspace || key.delete) && !query && !isSearching) {
            goUp();
            return;
        }

        // Search keys: printable characters build the query, Backspace shrinks it,
        // Escape clears it. Arrow / Ctrl+P/N / PgUp/PgDn navigation stays active.
        if (key.escape) {
            if (query || isSearching) {
                clearQuery();
            } else {
                onBack();
            }
            return;
        }
        if (key.backspace || key.delete) {
            if (query.length <= 1) {
                clearQuery();
            } else {
                setQuery(prev => prev.slice(0, -1));
                cursor.reset();
            }
            return;
        }
        const lower = input.toLowerCase();
        if (key.ctrl && lower === 'u' && (query || isSearching)) {
            clearQuery();
            return;
        }
        if (key.ctrl && lower === 'w' && query) {
            const next = query.replace(/\s*\S+\s*$/, '');
            if (!next) clearQuery();
            else {
                setQuery(next);
                cursor.reset();
            }
            return;
        }
        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
            return;
        }
        if (key.rightArrow) {
            drillIn();
            return;
        }
        if (key.leftArrow) {
            goUp();
            return;
        }
        if (key.return) {
            addHighlighted();
            return;
        }
        if (
            input &&
            !key.ctrl &&
            !key.meta &&
            !key.tab &&
            !key.pageUp &&
            !key.pageDown &&
            !isTerminalControlInput(input)
        ) {
            const cleaned = stripTerminalEscapes(input);
            if (!cleaned) return;
            setQuery(prev => prev + cleaned);
            setIsSearching(true);
            cursor.reset();
        }
    });

    const highlightTokens = useMemo(
        () => query.trim().split(/\s+/).filter(Boolean),
        [query],
    );

    const activeList = mode === 'path' ? entries : visibleEntries;
    const activeCursorIdx = mode === 'path' ? 0 : cursor.index;
    const { startRow, endRow } = computeVisibleRowWindow(activeList, activeCursorIdx, layout.bodyMaxRows);
    const windowedEntries = activeList.slice(startRow, endRow);

    const footerRight = mode === 'browse'
        ? formatScrollPosition(cursor.index, visibleEntries.length, startRow > 0, endRow < visibleEntries.length)
        : '';

    const hintBudget = Math.max(16, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const footerHints: FooterHint[] = mode === 'path'
        ? [
            { key: 'Tab', label: 'complete' },
            { key: 'Enter', label: 'allow' },
            { key: 'Esc', label: 'back' },
        ]
        : fitPrioritizedFooterHints([
            ...(visibleEntries.length > 0 ? [{ hint: { key: '↑↓', label: 'move' }, priority: 1 }] : []),
            { hint: { key: 'Enter', label: 'allow' }, priority: 0 },
            ...(!searching ? [
                ...(visibleEntries.length > 0 ? [{ hint: { key: '→', label: 'into' }, priority: 3 }] : []),
                { hint: { key: '←', label: 'up' }, priority: 4 },
                { hint: { key: 'p', label: 'path' }, priority: 2 },
                { hint: { key: '.', label: showHidden ? 'hidden(on)' : 'hidden' }, priority: 5 },
                { hint: { key: '~', label: 'home' }, priority: 6 },
                { hint: { key: '/', label: 'root' }, priority: 7 },
            ] : []),
            { hint: { key: 'Esc', label: query || isSearching ? 'clear' : 'back' }, priority: 0 },
        ], hintBudget);

    const isSuccessStatus = Boolean(status && (status.startsWith('Added') || status.startsWith('Allowed')));
    const hairline = '─'.repeat(layout.innerWidth);
    const maxInputLen = Math.max(4, layout.innerWidth - 3);
    const visiblePathInput = pathInput.length > maxInputLen
        ? `…${pathInput.slice(-Math.max(1, maxInputLen - 1))}`
        : pathInput;

    return (
        <ViewFrame
            title="Add Allowed Directory"
            titleMeta={searchLoading ? '(searching…)' : undefined}
            subtitle={<Text color={COLORS.muted} wrap="truncate-end">{clipText(formatPath(currentPath), layout.innerWidth)}</Text>}
            search={mode === 'browse' ? {
                query,
                active: isSearching || searching,
                placeholder: 'type to search · p path · . hidden',
                countText: searching ? `${visibleEntries.length}/${systemResults.length}` : `${entries.length}`,
            } : undefined}
            footerHints={footerHints}
            footerRight={footerRight}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={extraChromeRows}
        >
            {mode === 'path' ? (
                <>
                    <Box flexDirection="row" width="100%" flexShrink={0}>
                        <Text color={COLORS.focus} bold>{'› '}</Text>
                        <Text>{visiblePathInput}</Text>
                        <Text color={COLORS.focus}>█</Text>
                    </Box>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    {windowedEntries.length === 0 ? (
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText(error ?? 'Type an absolute, relative, or ~ path.', layout.innerWidth)}
                        </Text>
                    ) : (
                        windowedEntries.map((e, idx) => {
                            const display = `${e.isDirectory ? '\u25B8' : ' '} ${e.name}${e.isDirectory ? '/' : ''}`;
                            return (
                                <Text key={`${e.absolutePath}:${startRow + idx}`} color={COLORS.muted} wrap="truncate-end">
                                    {'  '}{clipText(display, Math.max(4, layout.innerWidth - 2))}
                                </Text>
                            );
                        })
                    )}
                </>
            ) : visibleEntries.length === 0 ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText(
                        searching ? `No directories match "${query}".` : (error ?? 'No entries.'),
                        layout.innerWidth,
                    )}
                </Text>
            ) : (
                windowedEntries.map((e, idx) => {
                    const rowIdx = startRow + idx;
                    const isSel = rowIdx === cursor.index;
                    const rawDisplay = searching
                        ? formatPath(e.absolutePath)
                        : `${e.isDirectory ? '\u25B8' : ' '} ${e.name}${e.isDirectory ? '/' : ''}`;
                    const clipped = clipText(rawDisplay, Math.max(4, layout.innerWidth - 2));
                    return (
                        <Box key={`${e.absolutePath}:${rowIdx}`} flexDirection="row" width="100%" flexShrink={0}>
                            <Text color={isSel ? COLORS.focus : COLORS.muted} bold={isSel}>
                                {isSel ? '› ' : '  '}
                            </Text>
                            {searching ? (
                                <HighlightedText text={clipped} tokens={highlightTokens} selected={isSel} />
                            ) : (
                                <Text
                                    {...(isSel ? { color: COLORS.focus } : e.isDirectory ? {} : { color: COLORS.muted })}
                                    bold={isSel}
                                    wrap="truncate-end"
                                >
                                    {clipped}
                                </Text>
                            )}
                        </Box>
                    );
                })
            )}

            {showBottomError && error ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText(error, layout.innerWidth)}
                </Text>
            ) : null}

            {status ? (
                <Text color={isSuccessStatus ? COLORS.plan : COLORS.focus} wrap="truncate-end">
                    {clipText(status, layout.innerWidth)}
                </Text>
            ) : null}
        </ViewFrame>
    );
}
