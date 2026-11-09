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

export default function StatusBar() {
    const { isStreaming, status } = useUI();
    const exitHint = useSyncExternalStore(exitHintStore.subscribe, exitHintStore.getSnapshot, exitHintStore.getSnapshot);
    const agents = useSubAgents();
    const shellTasks = useShellTasks();
    const { session } = useSession();
    const [duration, setDuration] = useState<number>(0);

    const activeTasksCount = session.tasks ? session.tasks.filter(t => t.status === "in-progress").length : 0;
    const activeSubAgentsCount = agents.filter(a => a.status === 'running').length;
    const activeShellTasksCount = shellTasks.filter(t => t.status === 'running').length;

    useEffect(() => {
        let intervalId: ReturnType<typeof setInterval>;
        const now = performance.now()
        if (isStreaming) {

            setDuration(0);

            intervalId = setInterval(() => {
                const elapsedTime = performance.now() - now
                setDuration(Math.floor(elapsedTime / 1000))
            }, 1000)
            return () => {
                if (intervalId) clearInterval(intervalId)
            }
        }

    }, [isStreaming])

    const isTool = status.startsWith('Running:');
    const isRetry = status.startsWith('Retrying');
    const isAborted = status.toLowerCase() === 'aborted';
    const isFetching = status.toLowerCase().startsWith('fetching');
    const isReady = status.toLowerCase() === 'ready';

    const spinnerGlyph = isRetry ? '☆' : isTool ? 'ƒ' : '★';
    const spinnerColor = isRetry ? 'yellow' : isTool ? 'cyan' : 'green';
    const spinnerInterval = isTool ? 120 : 150;

    const displayStatus = exitHint ?? (isReady ? 'Ready' : status);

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
                                {formatDuration(duration)}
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