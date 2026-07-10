import React, { useState } from "react";
import { Box, Text } from "ink";
import { useSession } from "../state/SessionProvider.js";
import { Task } from "./Tasks.js";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";

export function TasksView({ terminalHeight, scrollRef }: { terminalHeight: number, scrollRef: React.RefObject<ScrollViewRef> }) {
    const { session } = useSession();
    const [scrollOffset, setScrollOffset] = useState(0);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const totalLines = session.tasks ? session.tasks.length : 0;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = totalLines - scrollOffset > VISIBLE_LINES;

    const completedTasks = session.tasks ? session.tasks.filter(t => t.status === "completed").length : 0;
    const totalTasks = session.tasks ? session.tasks.length : 0;
    const progressPercent = totalTasks > 0 ? Math.floor((completedTasks / totalTasks) * 100) : 0;
    const filledBlocks = Math.floor(progressPercent / 10);
    const progressBar = "█".repeat(filledBlocks) + "░".repeat(10 - filledBlocks);

    return (
        <Box flexDirection="column" paddingX={1} borderStyle="single" borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Box flexDirection="row" gap={2}>
                    <Text bold color="cyan">Current Tasks</Text>
                    {totalTasks > 0 && <Text color="green">[{progressBar}] {progressPercent}%</Text>}
                </Box>
                <Box>
                    {canScrollUp && <Text color="yellow">↑ </Text>}
                    {canScrollDown && <Text color="yellow">↓ </Text>}
                    <Text color="gray"> (Esc to exit, arrows to scroll)</Text>
                </Box>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES}>
                <ScrollView ref={scrollRef} onScroll={setScrollOffset}>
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
