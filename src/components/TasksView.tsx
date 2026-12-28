import React, { useEffect, useMemo, useState } from "react";
import { Box, Text } from "ink";
import { useSession } from "../state/SessionProvider.js";
import { useTerminalSize } from "../hooks/useTerminalSize.js";
import { Task } from "./Tasks.js";
import { sortTasksForDisplay } from "./taskFormat.js";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import { BRAND } from "../constants/theme.js";

export function TasksView({
    terminalHeight,
    terminalWidth,
    scrollRef,
}: {
    terminalHeight: number;
    terminalWidth?: number;
    scrollRef: React.RefObject<ScrollViewRef>;
}) {
    const { session } = useSession();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;
    const isNarrow = effectiveWidth < 70;
    const isVeryNarrow = effectiveWidth < 55;

    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

    const tasks = useMemo(() => session.tasks ?? [], [session.tasks]);

    const orderedTasks = useMemo(() => sortTasksForDisplay(tasks), [tasks]);

    // Re-measure whenever a task is added, renamed, or changes status/description — not just
    // when the count changes.
    const taskSignature = tasks
        .map(t => `${t.id}:${t.status}:${t.name.length}:${t.description?.trim().length ?? 0}`)
        .join("|");

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [effectiveWidth, terminalHeight, taskSignature, scrollRef]);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    const completedTasks = tasks.filter(t => t.status === "completed").length;
    const totalTasks = tasks.length;
    const progressPercent = totalTasks > 0 ? Math.floor((completedTasks / totalTasks) * 100) : 0;
    const barSlots = isVeryNarrow ? 5 : 10;
    const filledBlocks = Math.floor((progressPercent / 100) * barSlots);
    const progressBar = "█".repeat(filledBlocks) + "░".repeat(barSlots - filledBlocks);

    return (
        <Box flexDirection="column" width="100%" paddingX={1} borderStyle="single" borderColor={BRAND.amber} borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" gap={isVeryNarrow ? 1 : 2} flexShrink={1}>
                    <Text bold color={BRAND.gold} wrap="truncate-end">
                        {isNarrow ? "Tasks" : "Current Tasks"}
                    </Text>
                    {totalTasks > 0 && (
                        <Text color={BRAND.gold} wrap="truncate-end">
                            [{progressBar}] {progressPercent}%
                        </Text>
                    )}
                </Box>
                <Box flexShrink={0} marginLeft={1}>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                    <Text color="gray">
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
                    {orderedTasks.length > 0 ? (
                        orderedTasks.map(task => (
                            <Task key={task.id} task={task} width={effectiveWidth - 2} />
                        ))
                    ) : (
                        <Text color="gray">No tasks available.</Text>
                    )}
                </ScrollView>
            </Box>
        </Box>
    );
}
