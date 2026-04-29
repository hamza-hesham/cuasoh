import { Box, Text } from "ink";
import { useUI } from "../state/UIProvider.js";
import { useEffect, useState } from "react";
import Spinner from "ink-spinner";
import { start } from "node:repl";

export default function StatusBar() {
    const { isStreaming, status } = useUI();
    const [duration, setDuration] = useState<number>(0)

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

    return (
        <Box width="100%" flexDirection="row">
            <Box paddingX={1} gap={1}>
                <Text color={isStreaming ? 'yellow' : 'green'} bold>
                    {isStreaming ? <Spinner type="dots" /> : ' READY '}
                </Text>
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
        </Box>
    )
}