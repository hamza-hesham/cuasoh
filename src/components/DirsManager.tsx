import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { COLORS } from '../constants/theme.js';
import { formatPath } from '../hooks/useDirectoryBrowser.js';
import { useDirsManager, type AllowedDirEntry } from '../hooks/useDirsManager.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { DirBrowser, fitPrioritizedFooterHints } from './DirBrowser.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
} from './ui/ViewFrame.js';

interface DirsManagerProps {
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

const dirSearchTerms = (d: AllowedDirEntry): readonly (string | undefined)[] => [d.path];
const getDirKey = (d: AllowedDirEntry): string => d.path;

type View = 'list' | 'browse';

export function DirsManager({ onClose, terminalHeight, terminalWidth }: DirsManagerProps) {
    const {
        projectRoot,
        sessionDir,
        dirs,
        addDir,
        removeDir,
        clearDirs,
        status,
        setStatus,
    } = useDirsManager();

    const [view, setView] = useState<View>('list');
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
    const [clearConfirm, setClearConfirm] = useState(false);

    const dirSearch = useListSearch<AllowedDirEntry>(dirs, dirSearchTerms, { exitOnReturn: true });
    const filteredDirs = dirSearch.filteredItems;

    const cursor = useListCursor({
        items: filteredDirs,
        getKey: getDirKey,
    });

    const selectedDir = cursor.item;

    const alwaysAllowedRows = 3 + (sessionDir ? 1 : 0); // header + projectRoot + optional sessionDir + hairline
    const inspectorRows = selectedDir ? 3 : 0;          // hairline + path + status
    const statusRows = status ? 1 : 0;
    const extraChromeRows = alwaysAllowedRows + inspectorRows + statusRows;

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSearch: true,
        hasFooter: true,
        extraChromeRows,
    });

    const handleAdd = (dirPath: string) => {
        const result = addDir(dirPath);
        setStatus(result.message);
        // Stay on the browser for a failed add so the user can pick a different one.
        if (result.ok) {
            setView('list');
            dirSearch.clearSearch();
            cursor.reset();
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
            cursor.reset();
            return;
        }
        if (outcome === 'handled') {
            return;
        }
        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
            return;
        }
        if (!key.ctrl && !key.meta) {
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
        }
        if (key.escape) {
            onClose();
        }
    });

    const highlightTokens = useMemo(
        () => dirSearch.query.trim().split(/\s+/).filter(Boolean),
        [dirSearch.query],
    );

    if (view === 'browse') {
        return (
            <DirBrowser
                startPath={projectRoot}
                onSelect={handleAdd}
                onBack={() => setView('list')}
                status={status}
                terminalHeight={terminalHeight}
                terminalWidth={terminalWidth}
            />
        );
    }

    if (deleteConfirm !== null) {
        return (
            <ViewFrame
                title="Remove allowed directory"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={74}
                terminalWidth={terminalWidth}
                terminalHeight={terminalHeight}
                footerHints={[
                    { key: 'y', label: 'yes' },
                    { key: 'n', label: 'no' },
                    { key: 'Esc', label: 'cancel' },
                ]}
            >
                {({ innerWidth }) => (
                    <>
                        <Text bold wrap="truncate-end">
                            {clipText(`Remove allowed directory "${formatPath(deleteConfirm)}"?`, innerWidth)}
                        </Text>
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText('Access outside allowed directories will require approval again.', innerWidth)}
                        </Text>
                    </>
                )}
            </ViewFrame>
        );
    }

    if (clearConfirm) {
        return (
            <ViewFrame
                title="Clear allowed directories"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={74}
                terminalWidth={terminalWidth}
                terminalHeight={terminalHeight}
                footerHints={[
                    { key: 'y', label: 'yes' },
                    { key: 'n', label: 'no' },
                    { key: 'Esc', label: 'cancel' },
                ]}
            >
                {({ innerWidth }) => (
                    <>
                        <Text bold wrap="truncate-end">
                            {clipText(`Remove all ${dirs.length} additional allowed ${dirs.length === 1 ? 'directory' : 'directories'}?`, innerWidth)}
                        </Text>
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText('The project root and session directory stay allowed.', innerWidth)}
                        </Text>
                    </>
                )}
            </ViewFrame>
        );
    }

    const { startRow, endRow } = computeVisibleRowWindow(filteredDirs, cursor.index, layout.bodyMaxRows);
    const visibleDirs = filteredDirs.slice(startRow, endRow);
    const footerRight = formatScrollPosition(cursor.index, filteredDirs.length, startRow > 0, endRow < filteredDirs.length);
    const hintBudget = Math.max(16, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));

    const footerHints = dirSearch.isSearching
        ? fitPrioritizedFooterHints([
            ...(filteredDirs.length > 0 ? [{ hint: { key: '↑↓', label: 'move' }, priority: 1 }] : []),
            { hint: { key: 'Enter', label: 'done' }, priority: 0 },
            { hint: { key: 'Esc', label: 'clear' }, priority: 0 },
        ], hintBudget)
        : fitPrioritizedFooterHints([
            ...(filteredDirs.length > 0 ? [{ hint: { key: '↑↓', label: 'move' }, priority: 2 }] : []),
            { hint: { key: 'n', label: 'add' }, priority: 0 },
            ...(selectedDir ? [{ hint: { key: 'd', label: 'remove' }, priority: 1 }] : []),
            ...(dirs.length > 0 ? [
                { hint: { key: 'c', label: 'clear' }, priority: 3 },
                { hint: { key: '/', label: 'filter' }, priority: 4 },
            ] : []),
            { hint: { key: 'Esc', label: dirSearch.query ? 'clear' : 'close' }, priority: 0 },
        ], hintBudget);

    const hairline = '─'.repeat(layout.innerWidth);
    const projectSuffix = ' (project root)';
    const sessionSuffix = ' (session data)';
    const isSuccessStatus = Boolean(
        status && (
            status.startsWith('Removed') ||
            status.startsWith('Cleared') ||
            status.startsWith('Added') ||
            status.startsWith('Allowed')
        ),
    );

    return (
        <ViewFrame
            title="Allowed Directories"
            titleMeta={`(${dirs.length} added)`}
            search={{
                query: dirSearch.query,
                active: dirSearch.isSearching,
                placeholder: 'press / to filter directories…',
                countText: dirSearch.query ? `${filteredDirs.length}/${dirs.length}` : `${dirs.length}`,
            }}
            footerHints={footerHints}
            footerRight={footerRight}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={extraChromeRows}
        >
            <Text color={COLORS.muted} wrap="truncate-end">Always allowed</Text>
            <Text wrap="truncate-end">
                • {clipText(formatPath(projectRoot), Math.max(4, layout.innerWidth - 2 - projectSuffix.length))}
                <Text color={COLORS.muted}>{projectSuffix}</Text>
            </Text>
            {sessionDir ? (
                <Text wrap="truncate-end">
                    • {clipText(formatPath(sessionDir), Math.max(4, layout.innerWidth - 2 - sessionSuffix.length))}
                    <Text color={COLORS.muted}>{sessionSuffix}</Text>
                </Text>
            ) : null}
            <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>

            {dirs.length === 0 ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText('No additional directories. Press n to browse and add one.', layout.innerWidth)}
                </Text>
            ) : filteredDirs.length === 0 ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText(`No directories match "${dirSearch.query}".`, layout.innerWidth)}
                </Text>
            ) : (
                visibleDirs.map((d, i) => {
                    const idx = startRow + i;
                    const isSelected = idx === cursor.index;
                    const missingLabel = !d.exists ? 'missing' : '';
                    const maxLen = Math.max(8, layout.innerWidth - 2 - (missingLabel ? missingLabel.length + 1 : 0));
                    const label = clipText(`${idx + 1}. ${formatPath(d.path)}`, maxLen);

                    return (
                        <Box key={d.path} flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
                            <Box flexDirection="row" flexShrink={1}>
                                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                                    {isSelected ? '› ' : '  '}
                                </Text>
                                <HighlightedText text={label} tokens={highlightTokens} selected={isSelected} />
                            </Box>
                            {missingLabel ? (
                                <Box flexShrink={0}>
                                    <Text color={COLORS.muted}> {missingLabel}</Text>
                                </Box>
                            ) : null}
                        </Box>
                    );
                })
            )}

            {selectedDir ? (
                <>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText(selectedDir.path, layout.innerWidth)}
                    </Text>
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText(
                            selectedDir.exists ? 'accessible' : 'missing on disk — guard will still resolve it',
                            layout.innerWidth,
                        )}
                    </Text>
                </>
            ) : null}

            {status ? (
                <Text color={isSuccessStatus ? COLORS.plan : COLORS.focus} wrap="truncate-end">
                    {clipText(status, layout.innerWidth)}
                </Text>
            ) : null}
        </ViewFrame>
    );
}
