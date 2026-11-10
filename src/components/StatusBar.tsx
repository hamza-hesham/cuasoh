import { Box, Text } from "ink";
import { useUI, exitHintStore } from "../state/UIProvider.js";
import { useSession } from "../state/SessionProvider.js";
import { useEffect, useState, useSyncExternalStore } from "react";
import Spinner from "./ui/Spinner.js";
import { useSubAgents } from "../hooks/useSubAgents.js";
import { useShellTasks } from "../hooks/useShellTasks.js";

export function formatDuration(totalSeconds: number): string {
    if (totalSeconds < 0 || isNaN(totalSeconds)) return '0s';
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
        return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
    }
    if (minutes > 0) {
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }
    return `${seconds}s`;
}

let lastKnownStreamStartTime: number | null = null;

export function resetStatusBarTimer() {
    lastKnownStreamStartTime = null;
}

export default function StatusBar() {
    const { isStreaming, status, streamStartTime } = useUI();
    const exitHint = useSyncExternalStore(exitHintStore.subscribe, exitHintStore.getSnapshot, exitHintStore.getSnapshot);
    const agents = useSubAgents();
    const shellTasks = useShellTasks();
    const { session } = useSession();

    if (isStreaming) {
        if (streamStartTime) {
            lastKnownStreamStartTime = streamStartTime;
        } else if (!lastKnownStreamStartTime) {
            lastKnownStreamStartTime = Date.now();
        }
    } else {
        lastKnownStreamStartTime = null;
    }

    const effectiveStartTime = streamStartTime ?? lastKnownStreamStartTime;

    const [duration, setDuration] = useState<number>(() => {
        if (isStreaming && effectiveStartTime) {
            return Math.max(0, Math.floor((Date.now() - effectiveStartTime) / 1000));
        }
        return 0;
    });

    const activeTasksCount = session.tasks ? session.tasks.filter(t => t.status === "in-progress").length : 0;
    const activeSubAgentsCount = agents.filter(a => a.status === 'running').length;
    const activeShellTasksCount = shellTasks.filter(t => t.status === 'running').length;

    useEffect(() => {
        if (!isStreaming || !effectiveStartTime) {
            setDuration(0);
            return;
        }

        const updateDuration = () => {
            const elapsed = Math.max(0, Math.floor((Date.now() - effectiveStartTime) / 1000));
            setDuration(elapsed);
        };

        updateDuration();

        const intervalId = setInterval(updateDuration, 1000);
        return () => {
            clearInterval(intervalId);
        };
    }, [isStreaming, effectiveStartTime]);

    const isTool = status.startsWith('Running:');
    const isRetry = status.startsWith('Retrying');
    const isAborted = status.toLowerCase() === 'aborted';
    const isFetching = status.toLowerCase().startsWith('fetching');
    const isReady = status.toLowerCase() === 'ready';

    const spinnerGlyph = isRetry ? '☆' : isTool ? 'ƒ' : '★';
    const spinnerColor = isRetry ? 'yellow' : isTool ? 'cyan' : 'green';
    const spinnerInterval = isTool ? 120 : 150;

    const displayStatus = exitHint ?? (isReady ? 'Ready' : status);
    const displayDuration = isStreaming && effectiveStartTime
        ? Math.max(duration, Math.floor((Date.now() - effectiveStartTime) / 1000))
        : duration;

    return (
        <Box width="100%" flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <Box paddingX={1} gap={1}>
                {isStreaming ? (
                    <Spinner glyph={spinnerGlyph} color={spinnerColor} interval={spinnerInterval} />
                ) : isAborted ? (
                    <Text color="yellow" bold>⊘</Text>
                ) : isFetching ? (
                    <Text color="cyan" bold>●</Text>
                ) : (
                    <Text color="green" bold>●</Text>
                )}
                <Text color={exitHint ? "yellow" : isAborted ? "yellow" : "gray"}>{displayStatus}</Text>
                {
                    isStreaming && (
                        <>
                            <Text>
                                {formatDuration(displayDuration)}
                            </Text>
                            <Text color={"gray"}>
                                Press Esc to Interrupt.
                            </Text>
                        </>
                    )
                }

            </Box>
            <Box paddingX={1}>
                <Text color="gray">
                    Tasks: {activeTasksCount} | Shell: {activeShellTasksCount} | Sub-Agents: {activeSubAgentsCount}
                </Text>
            </Box>
        </Box>
    )
}