import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { useUI } from "../state/UIProvider.js";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import Spinner from "ink-spinner";

export function SubAgentsView({ terminalHeight, scrollRef }: { terminalHeight: number, scrollRef: React.RefObject<ScrollViewRef> }) {
    const { subAgent } = useUI();
    const [uptime, setUptime] = useState(0);

    useEffect(() => {
        let intervalId: ReturnType<typeof setInterval>;
        if (subAgent && subAgent.isRunning && subAgent.startTime) {
            setUptime(0);
            intervalId = setInterval(() => {
                const elapsed = Date.now() - subAgent.startTime!;
                setUptime(Math.floor(elapsed / 1000));
            }, 1000);
        }
        return () => {
            if (intervalId) clearInterval(intervalId);
        };
    }, [subAgent?.isRunning, subAgent?.startTime]);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    
    const formattedUptime = `${Math.floor(uptime / 60).toString().padStart(2, '0')}:${(uptime % 60).toString().padStart(2, '0')}`;

    return (
        <Box flexDirection="column" paddingX={1} borderStyle="single" borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color="cyan">Active Sub-Agents</Text>
                <Text color="gray"> (Esc to exit, arrows to scroll)</Text>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES}>
                <ScrollView ref={scrollRef}>
                    {subAgent && subAgent.isRunning ? (
                        <Box flexDirection="column" marginTop={1}>
                            <Text bold>• {subAgent.type}</Text>
                            <Text color="cyan">  <Spinner type="dots" /> Running</Text>
                            <Text color="gray">  Uptime: {formattedUptime}</Text>
                            {subAgent.currentTool && <Text color="gray">  Action: Executing {subAgent.currentTool}...</Text>}
                            <Text color="gray">  Last Message: {subAgent.messages?.content.split("\n")[0]}</Text>
                        </Box>
                    ) : (
                        <Text color="gray">No active sub-agents.</Text>
                    )}
                </ScrollView>
            </Box>
        </Box>
    );
}
