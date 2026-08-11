import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import Spinner from "ink-spinner";
import { useSubAgents } from "../hooks/useSubAgents.js";
import type { SubAgentInfo } from "../tools/subagent/types.js";

function formatDuration(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

function StatusIcon({ status }: { status: SubAgentInfo['status'] }) {
    switch (status) {
        case 'running': return <Text color="cyan"><Spinner type="dots" /></Text>;
        case 'done': return <Text color="green">✓</Text>;
        case 'error': return <Text color="red">✗</Text>;
        case 'aborted': return <Text color="yellow">⊘</Text>;
    }
}

function AgentRow({ agent }: { agent: SubAgentInfo }) {
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        if (agent.status !== 'running') return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [agent.status]);

    const elapsed = (agent.endTime ?? now) - agent.startTime;

    return (
        <Box flexDirection="column" marginBottom={1}>
            <Box gap={1}>
                <StatusIcon status={agent.status} />
                <Text bold color="white">{agent.id}</Text>
                <Text color="cyan">{agent.role}</Text>
                <Text color="gray">[{agent.permissions}]</Text>
                <Text color="gray">{formatDuration(elapsed)}</Text>
            </Box>
            {agent.status === 'running' && agent.currentTool && (
                <Text color="gray">    └ Executing: {agent.currentTool}</Text>
            )}
            {agent.lastMessage && (
                <Text color="gray" wrap="truncate">    └ {agent.lastMessage}</Text>
            )}
            {agent.status === 'error' && agent.error && (
                <Text color="red">    └ Error: {agent.error}</Text>
            )}
        </Box>
    );
}

export function SubAgentsView({ terminalHeight, scrollRef }: { terminalHeight: number, scrollRef: React.RefObject<ScrollViewRef> }) {
    const agents = useSubAgents();
    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;

    const running = agents.filter(a => a.status === 'running').length;
    const total = agents.length;

    return (
        <Box flexDirection="column" paddingX={1} borderStyle="single" borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color="cyan">Sub-Agents ({running} running / {total} total)</Text>
                <Text color="gray"> (Esc to exit)</Text>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES}>
                <ScrollView ref={scrollRef}>
                    {agents.length > 0 ? (
                        <Box flexDirection="column" marginTop={1}>
                            {agents.map(agent => (
                                <AgentRow key={agent.id} agent={agent} />
                            ))}
                        </Box>
                    ) : (
                        <Text color="gray">No sub-agents dispatched yet.</Text>
                    )}
                </ScrollView>
            </Box>
        </Box>
    );
}
