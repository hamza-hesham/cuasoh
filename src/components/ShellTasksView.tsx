import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import Spinner from "ink-spinner";
import { useShellTasks } from "../hooks/useShellTasks.js";
import { useTerminalSize } from "../hooks/useTerminalSize.js";
import { formatCwd } from "./Footer.js";
import type { ShellTask } from "../tools/shell/ShellTaskManager.js";
import { COLORS } from "../constants/theme.js";

function formatDuration(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

function clipLine(text: string, maxWidth: number): string {
    const singleLine = text.replace(/[\r\n]+/g, ' ').trim();
    if (maxWidth <= 3) return singleLine.slice(0, Math.max(1, maxWidth));
    return singleLine.length > maxWidth ? singleLine.slice(0, maxWidth - 1) + '…' : singleLine;
}

function StatusIcon({ status }: { status: ShellTask['status'] }) {
    switch (status) {
        case 'running':
            return <Text color={COLORS.focus}><Spinner type="dots" /></Text>;
        case 'completed':
            return <Text color={COLORS.plan}>✓</Text>;
        case 'failed':
            return <Text color={COLORS.danger}>✗</Text>;
        case 'killed':
            return <Text color={COLORS.muted}>⊘</Text>;
        case 'timed_out':
            return <Text color={COLORS.muted}>⏱</Text>;
    }
}

function ShellTaskRow({ task, terminalWidth }: { task: ShellTask; terminalWidth: number }) {
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        if (task.status !== 'running') return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [task.status]);

    const elapsed = (task.completedAt ?? now) - (task.startTime ?? now);

    const lines = task.output ? task.output.trim().split('\n') : [];
    const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;

    const isMainOwner = !task.owner || task.owner === 'main';
    const isNarrow = terminalWidth < 70;
    // paddingX(2) + paddingLeft(2) + "└ "(2) + quotes/margin(4)
    const maxDetailWidth = Math.max(16, terminalWidth - 10);
    const cwdLabel = task.cwd ? formatCwd(task.cwd) : '';
    const cmdText = clipLine(task.command, maxDetailWidth);

    return (
        <Box flexDirection="column" marginBottom={1} width="100%">
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" gap={1} flexShrink={1}>
                    <Box flexShrink={0}>
                        <StatusIcon status={task.status} />
                    </Box>
                    <Text bold>{task.id}</Text>
                    <Text color={isMainOwner ? COLORS.muted : COLORS.meta}>[{task.owner || 'main'}]</Text>
                    {task.persist && <Text color={COLORS.plan}>[persist]</Text>}
                    {!isNarrow && <Text color={COLORS.muted}>[{task.shell}]</Text>}
                </Box>
                <Box flexDirection="row" gap={1} flexShrink={0} marginLeft={1}>
                    {terminalWidth >= 75 && <Text color="gray">({task.status})</Text>}
                    <Text color="gray">{formatDuration(elapsed)}</Text>
                    {task.exitCode !== undefined && task.exitCode !== null && (
                        <Text color={task.exitCode === 0 ? COLORS.plan : COLORS.danger}>exit:{task.exitCode}</Text>
                    )}
                </Box>
            </Box>
            <Box flexDirection="column" paddingLeft={2} width="100%">
                <Box flexDirection="row" width="100%">
                    <Box flexShrink={0}><Text color="gray">└ </Text></Box>
                    <Box flexShrink={1}>
                        <Text wrap="truncate-end">
                            <Text>"{cmdText}"</Text>
                            {cwdLabel && !isNarrow && (
                                <Text color="gray"> in {clipLine(cwdLabel, Math.max(10, Math.floor(maxDetailWidth * 0.4)))}</Text>
                            )}
                        </Text>
                    </Box>
                </Box>
                {lastLine && (
                    <Box flexDirection="row" width="100%">
                        <Box flexShrink={0}><Text color="gray">└ </Text></Box>
                        <Box flexShrink={1}>
                            <Text color="gray" wrap="truncate-end">{clipLine(lastLine, maxDetailWidth)}</Text>
                        </Box>
                    </Box>
                )}
            </Box>
        </Box>
    );
}

export function ShellTasksView({
    terminalHeight,
    terminalWidth,
    scrollRef,
}: {
    terminalHeight: number;
    terminalWidth?: number;
    scrollRef: React.RefObject<ScrollViewRef>;
}) {
    const tasks = useShellTasks();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;
    const isNarrow = effectiveWidth < 70;

    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [effectiveWidth, terminalHeight, tasks.length, scrollRef]);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    const running = tasks.filter(t => t.status === 'running').length;
    const total = tasks.length;

    return (
        <Box flexDirection="column" width="100%" paddingX={1} borderStyle="single" borderColor={COLORS.border} borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" gap={2} flexShrink={1}>
                    <Text bold wrap="truncate-end">
                        {isNarrow ? `Shell (${running}/${total})` : `Shell Tasks (${running} running / ${total} total)`}
                    </Text>
                </Box>
                <Box flexShrink={0} marginLeft={1}>
                    {canScrollUp && <Text color={COLORS.muted}>↑ </Text>}
                    {canScrollDown && <Text color={COLORS.muted}>↓ </Text>}
                    <Text color={COLORS.muted}>
                        {isNarrow ? "(Esc)" : "(Esc to exit, ↑↓ scroll)"}
                    </Text>
                </Box>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES} width="100%">
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={setContentHeight}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {tasks.length > 0 ? (
                        <Box flexDirection="column" marginTop={1} width="100%">
                            {tasks.map(task => (
                                <ShellTaskRow key={task.id} task={task} terminalWidth={effectiveWidth} />
                            ))}
                        </Box>
                    ) : (
                        <Text color="gray">No shell tasks created yet.</Text>
                    )}
                </ScrollView>
            </Box>
        </Box>
    );
}
