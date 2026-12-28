import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as path from 'path';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { SearchField } from './ui/SearchField.js';
import { filterBySearch } from '../helpers/search.js';
import { BRAND } from '../constants/theme.js';
import {
    formatPath,
    homeDir,
    isDirectory,
    listDirEntries,
    startSystemDirSearch,
    type DirEntry,
} from '../hooks/useDirectoryBrowser.js';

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
    const [cursor, setCursor] = useState(0);
    const [query, setQuery] = useState('');
    const [isSearching, setIsSearching] = useState(false);
    const [mode, setMode] = useState<'browse' | 'path'>('browse');
    const [pathInput, setPathInput] = useState('');

    const scrollRef = useRef<ScrollViewRef>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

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
            setSystemDirs([]);
            setSearchLoading(false);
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

    useEffect(() => {
        setCursor(prev => Math.min(prev, Math.max(0, visibleEntries.length - 1)));
    }, [visibleEntries.length]);

    useEffect(() => {
        setCursor(0);
    }, [currentPath, query]);

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [terminalHeight, terminalWidth, currentPath, query]);

    useEffect(() => {
        if (mode !== 'browse') return;
        const ref = scrollRef.current;
        if (!ref) return;
        const pos = ref.getItemPosition(cursor);
        if (!pos) return;
        const vh = ref.getViewportHeight();
        const current = ref.getScrollOffset();
        if (pos.top < current) {
            ref.scrollTo(pos.top);
        } else if (pos.top + pos.height > current + vh) {
            ref.scrollTo(pos.top + pos.height - vh);
        }
    }, [cursor, visibleEntries.length, mode]);

    const navigateTo = useCallback((target: string) => {
        const resolved = path.isAbsolute(target) ? target : path.resolve(currentPath, target);
        const listed = listDirEntries(resolved, showHidden);
        setCurrentPath(resolved);
        setEntries(listed);
        setCursor(0);
        setQuery('');
        setDebouncedQuery('');
        setIsSearching(false);
        // A directory that cannot be read is entered but empty — surfacing that is
        // better than silently showing the previous directory's contents.
        setError(listed.length === 0 ? `Nothing readable in ${resolved}` : undefined);
    }, [currentPath, showHidden]);

    const goUp = useCallback(() => {
        const parent = path.dirname(currentPath);
        if (parent !== currentPath) navigateTo(parent);
    }, [currentPath, navigateTo]);

    const addHighlighted = useCallback(() => {
        const entry = visibleEntries[cursor];
        if (!entry) {
            onSelect(currentPath);
            return;
        }
        // A file is allowed as its parent directory, matching the guard's behavior.
        onSelect(entry.isDirectory ? entry.absolutePath : path.dirname(entry.absolutePath));
    }, [cursor, currentPath, onSelect, visibleEntries]);

    const drillIn = useCallback(() => {
        const entry = visibleEntries[cursor];
        if (!entry) return;
        if (entry.isDirectory) navigateTo(entry.absolutePath);
        // A file is allowed as its parent directory, matching Enter and the guard.
        else onSelect(path.dirname(entry.absolutePath));
    }, [cursor, navigateTo, onSelect, visibleEntries]);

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

    const handlePathKey = (input: string, key: any) => {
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
        if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
        if (!input || key.ctrl || key.meta) return;
        setPathInput(prev => prev + input);
    };

    useInput((input, key) => {
        if (mode === 'path') {
            handlePathKey(input, key);
            return;
        }

        // Mode shortcuts (p / ~ / / .) must be checked before generic printable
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
        // Escape clears it. Arrow navigation stays available while a query is set.
        if (key.escape) {
            if (query || isSearching) {
                setQuery('');
                setDebouncedQuery('');
                setIsSearching(false);
            } else {
                onBack();
            }
            return;
        }
        if (key.backspace || key.delete) {
            if (query.length <= 1) {
                setQuery('');
                setDebouncedQuery('');
                setIsSearching(false);
            } else {
                setQuery(prev => prev.slice(0, -1));
            }
            return;
        }
        if (input && !key.ctrl && !key.meta && !key.return && !key.tab
            && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow) {
            setQuery(prev => prev + input);
            setIsSearching(true);
            return;
        }
        if (key.upArrow && cursor > 0) {
            setCursor(cursor - 1);
            return;
        }
        if (key.downArrow && cursor < visibleEntries.length - 1) {
            setCursor(cursor + 1);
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
    });

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;
    const clip = (s: string) => {
        const maxW = Math.max(20, terminalWidth - 10);
        return s.length > maxW ? s.slice(0, maxW - 1) + '…' : s;
    };

    const listHeight = Math.max(5, terminalHeight - (mode === 'path' ? 15 : 13));

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={1} width="100%">
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={BRAND.gold}>Add Allowed Directory</Text>
                <Box>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                </Box>
            </Box>

            <Text color="gray" wrap="truncate-end">  {formatPath(currentPath)}</Text>

            {mode === 'path' ? (
                <Box flexDirection="row">
                    <Text color={BRAND.gold} bold>{'  › '}</Text>
                    <Text>{pathInput}</Text>
                    <Text color={BRAND.gold}>█</Text>
                </Box>
            ) : (
                <SearchField
                    query={query}
                    isSearching={isSearching}
                    placeholder={searching
                        ? (searchLoading ? 'searching filesystem…' : `filesystem matches for "${query}"`)
                        : 'type to search all directories · Enter allow · p path · . hidden'}
                    matchCount={visibleEntries.length}
                    totalCount={searching ? systemResults.length : entries.length}
                />
            )}

            <Box flexDirection="column" overflow="hidden" height={listHeight}>
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={(h) => setContentHeight(h)}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {visibleEntries.length === 0 ? (
                        <Text color="gray">
                            {searching
                                ? `No directories match "${query}".`
                                : (error ?? 'No entries.')}
                        </Text>
                    ) : (
                        visibleEntries.map((e, idx) => {
                            const isSel = idx === cursor;
                            const display = searching
                                ? formatPath(e.absolutePath)
                                : `${e.isDirectory ? '\u25B8' : ' '} ${e.name}${e.isDirectory ? '/' : ''}`;
                            // Keyed by position: two subtree results can render the same
                            // clipped string (e.g. two `dist/` under different parents),
                            // so the path is not a safe key here.
                            return (
                                <Text key={idx} {...(isSel ? { color: BRAND.gold } : e.isDirectory ? {} : { color: 'gray' })} bold={isSel}>
                                    {isSel ? '› ' : '  '}{clip(display)}
                                </Text>
                            );
                        })
                    )}
                </ScrollView>
            </Box>

            {mode === 'path' ? (
                <Text color="gray" wrap="truncate-end">
                    Absolute or ~ path · <Text bold color={BRAND.gold}>Tab</Text> complete · <Text bold color={BRAND.baked}>Enter</Text> allow · <Text bold color={BRAND.danger}>Esc</Text> back
                </Text>
            ) : (
                <Text color="gray" wrap="truncate-end">
                    ↑↓ navigate · <Text bold color={BRAND.baked}>Enter</Text> allow highlighted · <Text bold color={BRAND.gold}>→</Text> into · <Text bold color={BRAND.gold}>←</Text> up · <Text bold color={BRAND.gold}>p</Text> path · <Text bold color={BRAND.gold}>.</Text> hidden{showHidden ? ' (on)' : ''} · <Text bold color={BRAND.gold}>~</Text> home · <Text bold color={BRAND.gold}>/</Text> root · <Text bold color={BRAND.danger}>Esc</Text> back
                </Text>
            )}

            {error && mode === 'browse' && (
                <Text color={BRAND.butter} wrap="truncate-end">{error}</Text>
            )}

            {status && (
                <Text color={status.startsWith('Added') || status.startsWith('Allowed') ? BRAND.baked : BRAND.butter}>{status}</Text>
            )}
        </Box>
    );
}
