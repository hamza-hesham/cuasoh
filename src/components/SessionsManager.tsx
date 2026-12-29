import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { useSessionsManager } from '../hooks/useSessionsManager.js';
import { formatCost } from '../helpers/pricing.js';
import type { Session, SessionSummary } from '../state/sessions.js';
import { COLORS } from '../constants/theme.js';

interface SessionsManagerProps {
    activeSessionId: string;
    rootPath: string;
    isStreaming: boolean;
    onSessionChange: (session: Session) => void;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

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
        selectedIndex,
        setSelectedIndex,
        deleteConfirm,
        setDeleteConfirm,
        refresh,
        resumeSession,
        startNewSession,
        deleteSessionById,
    } = useSessionsManager({ activeSessionId, rootPath, onSessionChange });

    const termHeight = terminalHeight;
    const termWidth = terminalWidth;
    const scrollRef = useRef<ScrollViewRef>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [terminalHeight, terminalWidth]);

    // Keep the selected session in view when selection changes
    useEffect(() => {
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
    }, [selectedIndex, sessions.length]);

    // Switching or deleting mid-stream would let the running generator write history
    // into a different session, so those actions are blocked until the turn finishes.
    const busyMessage = isStreaming ? 'Wait for the current response to finish.' : null;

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
        if (key.escape) {
            onClose();
            return;
        }
        if (loading) return; // Scan in progress — swallow keys until the list lands

        if (key.upArrow && selectedIndex > 0) {
            setSelectedIndex(selectedIndex - 1);
        }
        if (key.downArrow && selectedIndex < sessions.length - 1) {
            setSelectedIndex(selectedIndex + 1);
        }
        if (key.return && sessions[selectedIndex]) {
            if (isStreaming) return;
            void resumeSession(sessions[selectedIndex].id);
            return;
        }
        // Hotkeys - use input for character keys
        if (input === 'n') {
            if (isStreaming) return;
            void startNewSession();
            return;
        }
        if (input === 'r') {
            void refresh();
            return;
        }
        if (input === 'd' && sessions[selectedIndex]) {
            setDeleteConfirm(sessions[selectedIndex].id);
        }
    });

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    return (
        <Box flexDirection="column" borderStyle="single" borderLeft={false} borderRight={false} borderColor={COLORS.border} paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold>Sessions ({sessions.length})</Text>
                <Box>
                    {canScrollUp && <Text color={COLORS.muted}>↑ </Text>}
                    {canScrollDown && <Text color={COLORS.muted}>↓ </Text>}
                </Box>
            </Box>

            <Box flexDirection="column" overflow="hidden" height={Math.max(5, termHeight - 12)}>
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={(h) => setContentHeight(h)}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {loading ? (
                        <Text color={COLORS.muted}>Loading sessions…</Text>
                    ) : sessions.length === 0 ? (
                        <Text color={COLORS.muted}>No sessions found.</Text>
                    ) : (
                        sessions.map((s, idx) => (
                            <SessionRow
                                key={s.id}
                                session={s}
                                idx={idx}
                                isSelected={idx === selectedIndex}
                                isActive={s.id === activeSessionId}
                                terminalWidth={termWidth}
                            />
                        ))
                    )}
                </ScrollView>
            </Box>

            {/* Delete confirmation */}
            {deleteConfirm && (
                <Box flexDirection="column" borderStyle="round" borderColor={COLORS.danger} paddingX={1}>
                    <Text bold color={COLORS.danger}>
                        Delete session "{sessions.find(s => s.id === deleteConfirm)?.title || deleteConfirm}"?
                    </Text>
                    <Text color="gray">This removes its history from the list. Session files in ~/.lite-code are kept.</Text>
                    <Box flexDirection="row">
                        <Text bold>[y] Yes</Text>
                        <Text color={COLORS.muted}>  [n] No</Text>
                    </Box>
                </Box>
            )}

            <Box flexDirection="column">
                {error && <Text color={COLORS.danger}>{error}</Text>}
                {busyMessage && <Text color={COLORS.muted}>{busyMessage}</Text>}
            </Box>

            <Box flexDirection="row">
                <Text color={COLORS.muted} wrap="truncate-end">↑↓ navigate · <Text bold>Enter</Text> resume · <Text bold>n</Text> new · <Text bold>r</Text> refresh · <Text bold>d</Text> delete · <Text bold>Esc</Text> close</Text>
            </Box>
        </Box>
    );
}

function SessionRow({
    session,
    idx,
    isSelected,
    isActive,
    terminalWidth,
}: {
    session: SessionSummary;
    idx: number;
    isSelected: boolean;
    isActive: boolean;
    terminalWidth: number;
}) {
    const labelColWidth = Math.min(36, Math.max(14, terminalWidth - 34));
    const maxDetailWidth = Math.max(20, terminalWidth - 8);
    const clip = (s: string) => (s.length > maxDetailWidth ? s.slice(0, maxDetailWidth - 3) + '...' : s);

    const projectName = session.rootPath
        ? (session.rootPath.split('/').filter(Boolean).pop() ?? session.rootPath)
        : '';

    const displayLabel = session.title || session.id;

    return (
        <Box flexDirection="column">
            <Box flexDirection="row">
                <Text color={isSelected ? COLORS.focus : 'gray'}>{isSelected ? '› ' : '  '}</Text>
                <Box width={labelColWidth}>
                    <Text bold={isSelected || isActive} {...(isSelected ? { color: COLORS.focus } : {})}>
                        {displayLabel.length > labelColWidth ? displayLabel.slice(0, labelColWidth - 1) + '…' : displayLabel}
                    </Text>
                </Box>
                <Text color={isActive ? COLORS.plan : COLORS.muted}>
                    {isActive ? '● active' : `${session.messageCount} msgs`}
                </Text>
                <Text color={COLORS.muted}> · {formatRelativeTime(session.updatedAt)}</Text>
            </Box>
            {isSelected && (
                <Box flexDirection="column" paddingLeft={2} paddingBottom={1}>
                    {session.title && <Text bold>{session.title}</Text>}
                    <Text color={COLORS.muted}>ID: {session.id}{projectName ? ` · ${clip(projectName)}` : ''}</Text>
                    {session.rootPath && <Text color={COLORS.muted}>{clip(session.rootPath)}</Text>}
                    <Text color="gray">
                        {clip(
                            `${session.agentMode} · ${formatTokens(session.tokensIn)} in` +
                            (session.tokensCache > 0 && session.tokensCacheWrite > 0
                                ? ` (${formatTokens(session.tokensCache)} cache, ${formatTokens(session.tokensCacheWrite)} write)`
                                : session.tokensCache > 0
                                    ? ` (${formatTokens(session.tokensCache)} cache)`
                                    : session.tokensCacheWrite > 0
                                        ? ` (${formatTokens(session.tokensCacheWrite)} write)`
                                        : '') +
                            ` · ${formatTokens(session.tokensOut)} out` +
                            (session.costUsd > 0 ? ` · ${formatCost(session.costUsd, { compact: true })}` : '') +
                            ` · ${session.taskCount} tasks`
                        )}
                    </Text>
                </Box>
            )}
        </Box>
    );
}
