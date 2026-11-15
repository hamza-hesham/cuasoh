import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import { useSession } from "../state/SessionProvider.js";
import { useTerminalSize } from "../hooks/useTerminalSize.js";
import { Task } from "./Tasks.js";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";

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

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [effectiveWidth, terminalHeight, session.tasks?.length, scrollRef]);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    const completedTasks = session.tasks ? session.tasks.filter(t => t.status === "completed").length : 0;
    const totalTasks = session.tasks ? session.tasks.length : 0;
    const progressPercent = totalTasks > 0 ? Math.floor((completedTasks / totalTasks) * 100) : 0;
    const barSlots = isVeryNarrow ? 5 : 10;
    const filledBlocks = Math.floor((progressPercent / 100) * barSlots);
    const progressBar = "█".repeat(filledBlocks) + "░".repeat(barSlots - filledBlocks);

    return (
        <Box flexDirection="column" width="100%" paddingX={1} borderStyle="single" borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" gap={isVeryNarrow ? 1 : 2} flexShrink={1}>
                    <Text bold color="cyan" wrap="truncate-end">
                        {isNarrow ? "Tasks" : "Current Tasks"}
                    </Text>
                    {totalTasks > 0 && (
                        <Text color="green" wrap="truncate-end">
                            [{progressBar}] {progressPercent}%
                        </Text>
                    )}
                </Box>
                <Box flexShrink={0} marginLeft={1}>
                    {canScrollUp && <Text color="yellow">↑ </Text>}
                    {canScrollDown && <Text color="yellow">↓ </Text>}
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
                    {session.tasks && session.tasks.length > 0 ? (
                        session.tasks.map(task => (
                            <Task key={task.id} task={task} />
                        ))
                    ) : (
                        <Text color="gray">No tasks available.</Text>
                    )}
                </ScrollView>
            </Box>
        </Box>
    );
}
