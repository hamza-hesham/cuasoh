import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { useDirsManager, type AllowedDirEntry } from '../hooks/useDirsManager.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { SearchField } from './ui/SearchField.js';
import { DirBrowser } from './DirBrowser.js';
import { formatPath } from '../hooks/useDirectoryBrowser.js';
import { BRAND } from '../constants/theme.js';

interface DirsManagerProps {
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

const dirSearchTerms = (d: AllowedDirEntry): readonly (string | undefined)[] => [d.path];

type View = 'list' | 'browse';

export function DirsManager({ onClose, terminalHeight, terminalWidth }: DirsManagerProps) {
    const {
        projectRoot,
        sessionDir,
        dirs,
        selectedIndex,
        setSelectedIndex,
        addDir,
        removeDir,
        clearDirs,
        status,
        setStatus,
    } = useDirsManager();

    const termHeight = terminalHeight;
    const termWidth = terminalWidth;
    const scrollRef = useRef<ScrollViewRef>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

    const [view, setView] = useState<View>('list');
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
    const [clearConfirm, setClearConfirm] = useState(false);

    const dirSearch = useListSearch<AllowedDirEntry>(dirs, dirSearchTerms, { exitOnReturn: true });
    const filteredDirs = dirSearch.filteredItems;

    const selectedDir = filteredDirs[selectedIndex];

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [terminalHeight, terminalWidth, view]);

    // Keep the selected directory in view when selection changes
    useEffect(() => {
        if (view !== 'list') return;
        const ref = scrollRef.current;
        if (!ref) return;
        const pos = ref.getItemPosition(selectedIndex);
        if (!pos) return;
        const vh = ref.getViewportHeight();
        const current = ref.getScrollOffset();
        if (pos.top < current) {
            ref.scrollTo(pos.top);
        } else if (pos.top + pos.height > current + vh) {
            ref.scrollTo(pos.top + pos.height - vh);
        }
    }, [selectedIndex, filteredDirs.length, view]);

    const handleAdd = (dirPath: string) => {
        const result = addDir(dirPath);
        setStatus(result.message);
        // Stay on the browser for a failed add so the user can pick a different one.
        if (result.ok) {
            setView('list');
            dirSearch.clearSearch();
        }
    };

    useInput((input, key) => {
        // The browser owns its own key handling; it calls back via handleAdd/onBack.
        if (view === 'browse') return;

        if (deleteConfirm !== null) {
            if (input === 'y' || input === 'Y') {
                const { removed, path: removedPath } = removeDir(deleteConfirm);
                setStatus(removed ? `Removed allowed directory: ${removedPath}` : 'Directory not found.');
                setDeleteConfirm(null);
            } else if (input === 'n' || input === 'N' || key.escape) {
                setDeleteConfirm(null);
            }
            return;
        }
        if (clearConfirm) {
            if (input === 'y' || input === 'Y') {
                clearDirs();
                setStatus('Cleared all additional allowed directories.');
                setClearConfirm(false);
            } else if (input === 'n' || input === 'N' || key.escape) {
                setClearConfirm(false);
            }
            return;
        }
        // The search field swallows its own keys so hotkeys stay inert while typing.
        const outcome = dirSearch.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            setSelectedIndex(0);
            return;
        }
        if (outcome === 'handled') {
            return;
        }
        if (input === 'n') {
            setView('browse');
            return;
        }
        if (input === 'd' && selectedDir) {
            setDeleteConfirm(selectedDir.path);
            return;
        }
        if (input === 'c' && dirs.length > 0) {
            setClearConfirm(true);
            return;
        }
        if (key.upArrow && selectedIndex > 0) {
            setSelectedIndex(selectedIndex - 1);
        }
        if (key.downArrow && selectedIndex < filteredDirs.length - 1) {
            setSelectedIndex(selectedIndex + 1);
        }
        if (key.escape) {
            onClose();
        }
    });

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;
    const clip = (s: string) => {
        const maxDetailWidth = Math.max(20, termWidth - 8);
        return s.length > maxDetailWidth ? s.slice(0, maxDetailWidth - 3) + '...' : s;
    };

    if (view === 'browse') {
        return (
            <DirBrowser
                startPath={projectRoot}
                onSelect={handleAdd}
                onBack={() => setView('list')}
                status={status}
                terminalHeight={termHeight}
                terminalWidth={termWidth}
            />
        );
    }

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={BRAND.amber} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={BRAND.gold}>Allowed Directories ({dirs.length} added)</Text>
                <Box>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                </Box>
            </Box>

            <Box flexDirection="column" marginBottom={1}>
                <Text color="gray">Always allowed:</Text>
                <Text>  • {clip(projectRoot)} <Text color="gray">(project root)</Text></Text>
                {sessionDir && <Text>  • {clip(sessionDir)} <Text color="gray">(session data)</Text></Text>}
            </Box>

            <SearchField
                query={dirSearch.query}
                isSearching={dirSearch.isSearching}
                placeholder="search directories"
                matchCount={filteredDirs.length}
                totalCount={dirs.length}
            />

            <Box flexDirection="column" overflow="hidden" height={Math.max(5, termHeight - 14)}>
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={(h) => setContentHeight(h)}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {dirs.length === 0 ? (
                        <Text color="gray">No additional directories. Press n to browse and add one.</Text>
                    ) : filteredDirs.length === 0 ? (
                        <Text color={BRAND.butter}>No directories match "{dirSearch.query}".</Text>
                    ) : (
                        filteredDirs.map((d, idx) => {
                            const isSelected = idx === selectedIndex;
                            return (
                                <Box key={d.path} flexDirection="column">
                                    <Box flexDirection="row">
                                        <Text color={isSelected ? BRAND.gold : 'gray'}>{isSelected ? '› ' : '  '}</Text>
                                        <Text bold={isSelected} {...(isSelected ? { color: BRAND.gold } : {})}>
                                            {clip(`${idx + 1}. ${formatPath(d.path)}`)}
                                        </Text>
                                        {!d.exists && <Text color={BRAND.butter}>  (missing on disk)</Text>}
                                    </Box>
                                    {isSelected && (
                                        <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
                                            <Text color="gray">{clip(d.path)}</Text>
                                            <Text color={d.exists ? 'gray' : BRAND.butter}>
                                                {d.exists ? 'accessible' : 'missing on disk — guard will still resolve it'}
                                            </Text>
                                        </Box>
                                    )}
                                </Box>
                            );
                        })
                    )}
                </ScrollView>
            </Box>

            {/* Remove confirmation */}
            {deleteConfirm !== null && (
                <Box flexDirection="column" borderStyle="round" borderColor={BRAND.danger} paddingX={1}>
                    <Text bold color={BRAND.danger}>Remove allowed directory "{clip(formatPath(deleteConfirm))}"?</Text>
                    <Text color="gray">Access outside allowed directories will require approval again.</Text>
                    <Box flexDirection="row">
                        <Text color={BRAND.baked}>[y] Yes</Text>
                        <Text color={BRAND.danger}>  [n] No</Text>
                    </Box>
                </Box>
            )}

            {/* Clear confirmation */}
            {clearConfirm && (
                <Box flexDirection="column" borderStyle="round" borderColor={BRAND.danger} paddingX={1}>
                    <Text bold color={BRAND.danger}>Remove all {dirs.length} additional allowed directories?</Text>
                    <Text color="gray">The project root and session directory stay allowed.</Text>
                    <Box flexDirection="row">
                        <Text color={BRAND.baked}>[y] Yes</Text>
                        <Text color={BRAND.danger}>  [n] No</Text>
                    </Box>
                </Box>
            )}

            <Box flexDirection="column">
                {status && <Text color={status.startsWith('Removed') || status.startsWith('Cleared') || status.startsWith('Added') || status.startsWith('Allowed') ? BRAND.baked : BRAND.butter}>{status}</Text>}
            </Box>

            <Box flexDirection="row">
                <Text color="gray" wrap="truncate-end">↑↓ navigate · <Text bold color={BRAND.gold}>n</Text> add (browse) · <Text bold color={BRAND.danger}>d</Text> remove · <Text bold color={BRAND.danger}>c</Text> clear all · <Text bold color={BRAND.gold}>/</Text> search · <Text bold color={BRAND.danger}>Esc</Text> close</Text>
            </Box>
        </Box>
    );
}
