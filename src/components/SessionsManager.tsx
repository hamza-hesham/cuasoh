import React, { useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { useSessionsManager } from '../hooks/useSessionsManager.js';
import { useListSearch } from '../hooks/useListSearch.js';
import { handleListNavKey, useListCursor } from '../hooks/useListCursor.js';
import { formatCost } from '../helpers/pricing.js';
import type { Session, SessionSummary } from '../state/sessions.js';
import { COLORS } from '../constants/theme.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
    type FooterHint,
} from './ui/ViewFrame.js';

export interface SessionsManagerProps {
    activeSessionId: string;
    rootPath: string;
    isStreaming: boolean;
    onSessionChange: (session: Session) => void;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

interface RowColWidths {
    msg: number;
    time: number;
}

interface PrioritizedFooterHint {
    hint: FooterHint;
    /** Higher numbers are kept longer when trimming for narrow widths. */
    priority: number;
}

const sessionSearchTerms = (s: SessionSummary): readonly (string | undefined)[] => [
    s.title,
    s.id,
    s.rootPath,
    s.agentMode,
];

function formatRelativeTime(iso: string): string {
    if (!iso) return 'unknown';
    const then = Date.parse(iso);
    if (Number.isNaN(then)) return 'unknown';

    const diffMs = Date.now() - then;
    const mins = Math.floor(diffMs / 60_000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;

    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;

    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;

    return new Date(then).toISOString().slice(0, 10);
}

function formatTokens(n: number): string {
    if (!n) return '0';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
}

function getProjectName(rootPath: string): string {
    if (!rootPath) return '';
    return rootPath.split(/[/\\]/).filter(Boolean).pop() ?? rootPath;
}

function fitPrioritizedFooterHints(
    items: readonly PrioritizedFooterHint[],
    maxWidth: number,
): FooterHint[] {
    const kept = new Array<boolean>(items.length).fill(true);
    const calcWidth = () => {
        let used = 0;
        let count = 0;
        for (let i = 0; i < items.length; i++) {
            if (!kept[i]) continue;
            const { key, label } = items[i]!.hint;
            used += (count > 0 ? 3 : 0) + key.length + 1 + label.length;
            count++;
        }
        return used;
    };

    // Drop lowest-priority middle hints first so primary actions and Esc stay visible.
    const dropOrder = items
        .map((item, idx) => ({ idx, priority: item.priority }))
        .sort((a, b) => a.priority - b.priority);

    for (const candidate of dropOrder) {
        if (calcWidth() <= maxWidth) break;
        if (candidate.priority === Number.MAX_SAFE_INTEGER) break;
        kept[candidate.idx] = false;
    }

    return items.filter((_, idx) => kept[idx]).map((item) => item.hint);
}

function SessionRow({
    session,
    isSelected,
    isActive,
    highlightTokens,
    innerWidth,
    colWidths,
}: {
    session: SessionSummary;
    isSelected: boolean;
    isActive: boolean;
    highlightTokens: readonly string[];
    innerWidth: number;
    colWidths: RowColWidths;
}) {
    const displayLabel = session.title || session.id;
    const activeBadge = isActive ? ' ●' : '';
    const msgLabel = isActive ? 'active' : `${session.messageCount} msgs`;
    const timeLabel = formatRelativeTime(session.updatedAt);

    const msgText = colWidths.msg > 0 ? msgLabel.padStart(colWidths.msg) : '';
    const timeText = colWidths.time > 0 ? timeLabel.padStart(colWidths.time) : '';
    const rightWidth = msgText.length + timeText.length;

    const maxNameLen = Math.max(
        8,
        innerWidth - (2 + activeBadge.length) - (rightWidth > 0 ? rightWidth + 1 : 0),
    );
    const clippedName = clipText(displayLabel, maxNameLen);

    return (
        <Box flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
            <Box flexDirection="row" flexShrink={1}>
                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                    {isSelected ? '› ' : '  '}
                </Text>
                <HighlightedText text={clippedName} tokens={highlightTokens} selected={isSelected} />
                {activeBadge ? <Text color={COLORS.plan}>{activeBadge}</Text> : null}
            </Box>
            {rightWidth > 0 ? (
                <Box flexDirection="row" flexShrink={0}>
                    {msgText ? (
                        <Text color={isActive ? COLORS.plan : COLORS.muted}>{msgText}</Text>
                    ) : null}
                    {timeText ? <Text color={COLORS.muted}>{timeText}</Text> : null}
                </Box>
            ) : null}
        </Box>
    );
}

function SessionInspector({
    session,
    innerWidth,
}: {
    session: SessionSummary;
    innerWidth: number;
}) {
    const projectName = getProjectName(session.rootPath);
    const idProjectLine =
        `ID: ${session.id}` +
        (projectName ? ` · ${projectName}` : '') +
        (session.rootPath && session.rootPath !== projectName ? ` · ${session.rootPath}` : '');

    const cacheDetail =
        session.tokensCache > 0 && session.tokensCacheWrite > 0
            ? ` (${formatTokens(session.tokensCache)} cache, ${formatTokens(session.tokensCacheWrite)} write)`
            : session.tokensCache > 0
                ? ` (${formatTokens(session.tokensCache)} cache)`
                : session.tokensCacheWrite > 0
                    ? ` (${formatTokens(session.tokensCacheWrite)} write)`
                    : '';
    const costDetail = session.costUsd > 0 ? ` · ${formatCost(session.costUsd, { compact: true })}` : '';
    const summaryLine =
        `${session.agentMode} · ${formatTokens(session.tokensIn)} in${cacheDetail}` +
        ` · ${formatTokens(session.tokensOut)} out${costDetail} · ${session.taskCount} tasks`;

    return (
        <Box flexDirection="column" flexShrink={0}>
            <Text color={COLORS.border} dimColor wrap="truncate-end">{'─'.repeat(innerWidth)}</Text>
            {session.title ? (
                <Text bold wrap="truncate-end">{clipText(session.title, innerWidth)}</Text>
            ) : (
                <Text color={COLORS.muted} wrap="truncate-end">{clipText(`Session ${session.id}`, innerWidth)}</Text>
            )}
            <Text color={COLORS.muted} wrap="truncate-end">{clipText(idProjectLine, innerWidth)}</Text>
            <Text color={COLORS.muted} wrap="truncate-end">{clipText(summaryLine, innerWidth)}</Text>
        </Box>
    );
}

export function SessionsManager({
    activeSessionId,
    rootPath,
    isStreaming,
    onSessionChange,
    onClose,
    terminalHeight,
    terminalWidth,
}: SessionsManagerProps) {
    const {
        sessions,
        loading,
        error,
        clearError,
        deleteConfirm,
        setDeleteConfirm,
        refresh,
        resumeSession,
        startNewSession,
        deleteSessionById,
    } = useSessionsManager({ activeSessionId, rootPath, onSessionChange });

    const sessionSearch = useListSearch<SessionSummary>(sessions, sessionSearchTerms, { exitOnReturn: true });
    const filteredSessions = sessionSearch.filteredItems;
    const { query, isSearching } = sessionSearch;
    const hasQuery = query.trim().length > 0;
    const queryTokens = useMemo(() => query.trim().split(/\s+/).filter(Boolean), [query]);

    const cursor = useListCursor({
        items: filteredSessions,
        getKey: (s) => s.id,
        isActive: (s) => s.id === activeSessionId,
        followActive: !hasQuery,
    });

    const selectedSession = cursor.item;
    const showTray = !loading && Boolean(selectedSession);
    // Inspector hairline (1) + 3 fixed-height detail lines when a session is selected.
    const trayChromeRows = showTray ? 4 : 0;

    // Switching mid-stream would let the running generator write history into a
    // different session, so switching/creating actions are blocked until the turn finishes.
    const busyMessage = isStreaming ? 'Wait for the current response to finish.' : null;
    const noticeText = error ?? busyMessage;

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSubtitle: Boolean(noticeText),
        hasSearch: true,
        hasFooter: true,
        extraChromeRows: trayChromeRows,
    });

    useInput((input, key) => {
        if (deleteConfirm) {
            if (input === 'y' || input === 'Y') {
                void deleteSessionById(deleteConfirm);
            } else if (input === 'n' || input === 'N' || key.escape) {
                setDeleteConfirm(null);
            }
            return;
        }
        if (error) {
            // Any key dismisses the error
            clearError();
            return;
        }
        if (loading) {
            if (key.escape) onClose();
            return; // Scan in progress — swallow other keys until the list lands
        }

        const outcome = sessionSearch.handleSearchKey(input, key);
        if (outcome === 'query_changed') {
            cursor.reset();
            return;
        }
        if (outcome === 'handled') {
            return;
        }

        if (key.escape) {
            onClose();
            return;
        }

        if (handleListNavKey(input, key, cursor, Math.max(1, layout.bodyMaxRows - 2))) {
            return;
        }

        if (key.return && cursor.item) {
            if (isStreaming) return;
            void resumeSession(cursor.item.id);
            return;
        }

        if (input === 'n') {
            if (isStreaming) return;
            void startNewSession();
            return;
        }
        if (input === 'r') {
            void refresh();
            return;
        }
        if (input === 'd' && cursor.item) {
            setDeleteConfirm(cursor.item.id);
        }
    });

    if (deleteConfirm) {
        const target = sessions.find((s) => s.id === deleteConfirm);
        const targetName = target?.title || deleteConfirm;
        return (
            <ViewFrame
                title="Delete session"
                titleColor={COLORS.danger}
                borderColor={COLORS.danger}
                maxWidth={72}
                terminalWidth={terminalWidth}
                terminalHeight={terminalHeight}
                footerHints={[
                    { key: 'y', label: 'delete' },
                    { key: 'n', label: 'cancel' },
                    { key: 'Esc', label: 'cancel' },
                ]}
            >
                {({ innerWidth }) => (
                    <Box flexDirection="column">
                        <Text bold wrap="truncate-end">
                            {clipText(`Delete "${targetName}"?`, innerWidth)}
                        </Text>
                        {target?.title ? (
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(`ID: ${deleteConfirm}`, innerWidth)}
                            </Text>
                        ) : null}
                        <Text color={COLORS.muted} wrap="wrap">
                            This removes its history from the list. Session files in ~/.lite-code are kept.
                        </Text>
                    </Box>
                )}
            </ViewFrame>
        );
    }

    const { startRow, endRow } = computeVisibleRowWindow(
        filteredSessions,
        cursor.index,
        layout.bodyMaxRows,
    );
    const visibleSessions = filteredSessions.slice(startRow, endRow);

    let maxMsgLen = 0;
    let maxTimeLen = 0;
    for (const s of filteredSessions) {
        const msgLen = s.id === activeSessionId ? 'active'.length : `${s.messageCount} msgs`.length;
        const timeLen = formatRelativeTime(s.updatedAt).length;
        if (msgLen > maxMsgLen) maxMsgLen = msgLen;
        if (timeLen > maxTimeLen) maxTimeLen = timeLen;
    }
    const showTime = maxTimeLen > 0 && layout.innerWidth >= 38;
    const showMsg = maxMsgLen > 0 && layout.innerWidth >= 48;
    const colWidths: RowColWidths = {
        msg: showMsg ? maxMsgLen : 0,
        time: showTime ? maxTimeLen + (showMsg ? 2 : 0) : 0,
    };

    const footerRight = formatScrollPosition(
        cursor.index,
        filteredSessions.length,
        startRow > 0,
        endRow < filteredSessions.length,
    );
    const footerHintBudget = Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const hasRows = filteredSessions.length > 0;

    const prioritizedHints: PrioritizedFooterHint[] = [
        ...(hasRows ? [{ hint: { key: '↑↓', label: 'move' }, priority: 4 }] : []),
        ...(hasRows
            ? [{ hint: { key: 'Enter', label: isSearching ? 'done' : 'resume' }, priority: 6 }]
            : []),
        ...(!isSearching ? [{ hint: { key: 'n', label: 'new' }, priority: 5 }] : []),
        ...(!isSearching ? [{ hint: { key: 'r', label: 'refresh' }, priority: 1 }] : []),
        ...(!isSearching && hasRows ? [{ hint: { key: 'd', label: 'delete' }, priority: 2 }] : []),
        ...(!isSearching && sessions.length > 0 ? [{ hint: { key: '/', label: 'filter' }, priority: 3 }] : []),
        {
            hint: { key: 'Esc', label: isSearching || hasQuery ? 'clear' : 'close' },
            priority: Number.MAX_SAFE_INTEGER,
        },
    ];
    const footerHints = fitPrioritizedFooterHints(prioritizedHints, footerHintBudget);

    const subtitle = error ? (
        <Text color={COLORS.danger} wrap="truncate-end">{clipText(error, layout.innerWidth)}</Text>
    ) : busyMessage ? (
        <Text color={COLORS.muted} wrap="truncate-end">{clipText(busyMessage, layout.innerWidth)}</Text>
    ) : undefined;

    return (
        <ViewFrame
            title="Sessions"
            titleMeta={loading ? '(loading…)' : undefined}
            subtitle={subtitle}
            search={{
                query,
                active: isSearching,
                placeholder: 'press / to filter sessions…',
                countText: query ? `${filteredSessions.length}/${sessions.length}` : `${sessions.length}`,
            }}
            footerHints={footerHints}
            footerRight={footerRight}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            extraChromeRows={trayChromeRows}
        >
            {loading ? (
                <Text color={COLORS.muted}>Loading sessions…</Text>
            ) : sessions.length === 0 ? (
                <Text color={COLORS.muted}>No sessions found.</Text>
            ) : filteredSessions.length === 0 ? (
                <Text color={COLORS.muted} wrap="truncate-end">
                    {clipText(`No sessions match "${query.trim()}".`, layout.innerWidth)}
                </Text>
            ) : (
                <>
                    {visibleSessions.map((s) => (
                        <SessionRow
                            key={s.id}
                            session={s}
                            isSelected={s.id === selectedSession?.id}
                            isActive={s.id === activeSessionId}
                            highlightTokens={queryTokens}
                            innerWidth={layout.innerWidth}
                            colWidths={colWidths}
                        />
                    ))}
                    {showTray && selectedSession ? (
                        <SessionInspector session={selectedSession} innerWidth={layout.innerWidth} />
                    ) : null}
                </>
            )}
        </ViewFrame>
    );
}
