import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import Spinner from "ink-spinner";
import { useShellTasks } from "../hooks/useShellTasks.js";
import type { ShellTask } from "../tools/shell/ShellTaskManager.js";

function formatDuration(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

function StatusIcon({ status }: { status: ShellTask['status'] }) {
    switch (status) {
        case 'running':
            return <Text color="cyan"><Spinner type="dots" /></Text>;
        case 'completed':
            return <Text color="green">✓</Text>;
        case 'failed':
            return <Text color="red">✗</Text>;
        case 'killed':
            return <Text color="yellow">⊘</Text>;
        case 'timed_out':
            return <Text color="magenta">⏱</Text>;
    }
}

function ShellTaskRow({ task }: { task: ShellTask }) {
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

    return (
        <Box flexDirection="column" marginBottom={1}>
            <Box gap={1}>
                <StatusIcon status={task.status} />
                <Text bold color="white">{task.id}</Text>
                <Text color={isMainOwner ? "blue" : "magenta"}>[{task.owner || 'main'}]</Text>
                <Text color="cyan">[{task.shell}]</Text>
                <Text color="yellow" wrap="truncate">"{task.command}"</Text>
                {task.cwd && <Text color="gray" wrap="truncate">in {task.cwd}</Text>}
                <Text color="gray">({task.status})</Text>
                <Text color="gray">{formatDuration(elapsed)}</Text>
                {task.exitCode !== undefined && task.exitCode !== null && (
                    <Text color={task.exitCode === 0 ? "green" : "red"}>exit: {task.exitCode}</Text>
                )}
            </Box>
            {lastLine && (
                <Text color="gray" wrap="truncate">    └ {lastLine}</Text>
            )}
        </Box>
    );
}

export function ShellTasksView({ terminalHeight, scrollRef }: { terminalHeight: number, scrollRef: React.RefObject<ScrollViewRef> }) {
    const tasks = useShellTasks();
    const [scrollOffset, setScrollOffset] = useState(0);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const totalLines = tasks ? tasks.length : 0;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = totalLines - scrollOffset > VISIBLE_LINES;

    const running = tasks.filter(t => t.status === 'running').length;
    const total = tasks.length;

    return (
        <Box flexDirection="column" paddingX={1} borderStyle="single" borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Box flexDirection="row" gap={2}>
                    <Text bold color="cyan">Shell Tasks ({running} running / {total} total)</Text>
                </Box>
                <Box>
                    {canScrollUp && <Text color="yellow">↑ </Text>}
                    {canScrollDown && <Text color="yellow">↓ </Text>}
                    <Text color="gray"> (Esc to exit, arrows to scroll)</Text>
                </Box>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES}>
                <ScrollView ref={scrollRef} onScroll={setScrollOffset}>
                    {tasks.length > 0 ? (
                        <Box flexDirection="column" marginTop={1}>
                            {tasks.map(task => (
                                <ShellTaskRow key={task.id} task={task} />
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
