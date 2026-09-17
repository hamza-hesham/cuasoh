import { Box, Text } from "ink";
import { useUI } from "../state/UIProvider.js";
import { useSession } from "../state/SessionProvider.js";
import { useEffect, useState } from "react";
import Spinner from "./ui/Spinner.js";
import { useSubAgents } from "../hooks/useSubAgents.js";

export default function StatusBar() {
    const { isStreaming, status } = useUI();
    const agents = useSubAgents();
    const { session } = useSession();
    const [duration, setDuration] = useState<number>(0);

    const activeTasksCount = session.tasks ? session.tasks.filter(t => t.status === "in-progress").length : 0;
    const activeSubAgentsCount = agents.filter(a => a.status === 'running').length;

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
    const spinnerGlyph = isRetry ? '☆' : isTool ? 'ƒ' : '★';
    const spinnerColor = isRetry ? 'yellow' : isTool ? 'cyan' : 'green';
    const spinnerInterval = isTool ? 120 : 150;

    return (
        <Box width="100%" flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <Box paddingX={1} gap={1}>
                {isStreaming ? (
                    <Spinner glyph={spinnerGlyph} color={spinnerColor} interval={spinnerInterval} />
                ) : (
                    <Text color="green" bold>
                        {' READY '}
                    </Text>
                )}
                <Text color="gray">  {status}</Text>
                {
                    isStreaming && (
                        <>
                            <Text>
                                {
                                    `${Math.floor(duration / 3600)}h ${Math.floor((duration % 3600) / 60)}m ${duration % 60}s`
                                }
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
                    Tasks: {activeTasksCount} | Sub-Agents: {activeSubAgentsCount}
                </Text>
            </Box>
        </Box>
    )
}