import React, { useState, useEffect } from "react";
import { Box, Text } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import Spinner from "ink-spinner";
import { useSubAgents } from "../hooks/useSubAgents.js";
import { useTerminalSize } from "../hooks/useTerminalSize.js";
import { formatTokenCount } from "./Footer.js";
import { formatCost } from "../helpers/pricing.js";
import type { SubAgentInfo, SubAgentUsage } from "../tools/subagent/types.js";
import { BRAND } from "../constants/theme.js";

function formatDuration(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

function formatCacheTokens(cacheRead: number, cacheWrite: number): string {
    if (cacheRead > 0 && cacheWrite > 0) {
        return ` (C: ${formatTokenCount(cacheRead)} / W: ${formatTokenCount(cacheWrite)})`;
    }
    if (cacheRead > 0) return ` (C: ${formatTokenCount(cacheRead)})`;
    if (cacheWrite > 0) return ` (W: ${formatTokenCount(cacheWrite)})`;
    return '';
}

function formatUsage(usage: SubAgentUsage): string {
    const total = usage.tokensIn + usage.tokensOut;
    const cached = formatCacheTokens(usage.tokensCache, usage.tokensCacheWrite ?? 0);
    return `${formatTokenCount(total)}${cached}`;
}

function clipLine(text: string, maxWidth: number): string {
    const singleLine = text.replace(/[\r\n]+/g, ' ').trim();
    if (maxWidth <= 3) return singleLine.slice(0, Math.max(1, maxWidth));
    return singleLine.length > maxWidth ? singleLine.slice(0, maxWidth - 1) + '…' : singleLine;
}

function StatusIcon({ status }: { status: SubAgentInfo['status'] }) {
    switch (status) {
        case 'running': return <Text color={BRAND.gold}><Spinner type="dots" /></Text>;
        case 'done': return <Text color={BRAND.baked}>✓</Text>;
        case 'error': return <Text color={BRAND.danger}>✗</Text>;
        case 'aborted': return <Text color={BRAND.butter}>⊘</Text>;
    }
}

function AgentRow({ agent, terminalWidth }: { agent: SubAgentInfo; terminalWidth: number }) {
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        if (agent.status !== 'running') return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [agent.status]);

    const elapsed = (agent.endTime ?? now) - agent.startTime;
    const isNarrow = terminalWidth < 70;
    const isVeryNarrow = terminalWidth < 55;
    // paddingX(2) + paddingLeft(2) + "└ "(2) + safety margin(2)
    const maxDetailWidth = Math.max(16, terminalWidth - 8);
    const maxRoleWidth = Math.max(10, terminalWidth - agent.id.length - (isNarrow ? 16 : 36));
    const agentCacheSegment = agent.usage
        ? formatCacheTokens(agent.usage.tokensCache, agent.usage.tokensCacheWrite ?? 0)
        : '';

    return (
        <Box flexDirection="column" marginBottom={1} width="100%">
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" gap={1} flexShrink={1}>
                    <Box flexShrink={0}>
                        <StatusIcon status={agent.status} />
                    </Box>
                    <Text bold>{agent.id}</Text>
                    <Text color={BRAND.gold} wrap="truncate-end">{clipLine(agent.role, maxRoleWidth)}</Text>
                    {!isNarrow && (
                        <Text color="gray">[{agent.permissions}]</Text>
                    )}
                </Box>
                <Box flexDirection="row" gap={1} flexShrink={0} marginLeft={1}>
                    <Text color="gray">{formatDuration(elapsed)}</Text>
                    {terminalWidth >= 85 && agent.usage && (
                        <Text color="gray">{formatUsage(agent.usage)}</Text>
                    )}
                </Box>
            </Box>
            <Box flexDirection="column" paddingLeft={2} width="100%">
                {agent.status === 'running' && agent.currentTool && (
                    <Box flexDirection="row" width="100%">
                        <Box flexShrink={0}><Text color="gray">└ </Text></Box>
                        <Box flexShrink={1}>
                            <Text color="gray" wrap="truncate-end">
                                {isVeryNarrow ? clipLine(agent.currentTool, maxDetailWidth) : `Executing: ${clipLine(agent.currentTool, maxDetailWidth - 11)}`}
                            </Text>
                        </Box>
                    </Box>
                )}
                {agent.lastMessage && (
                    <Box flexDirection="row" width="100%">
                        <Box flexShrink={0}><Text color="gray">└ </Text></Box>
                        <Box flexShrink={1}>
                            <Text color="gray" wrap="truncate-end">{clipLine(agent.lastMessage, maxDetailWidth)}</Text>
                        </Box>
                    </Box>
                )}
                {agent.status === 'error' && agent.error && (
                    <Box flexDirection="row" width="100%">
                        <Box flexShrink={0}><Text color={BRAND.danger}>└ </Text></Box>
                        <Box flexShrink={1}>
                            <Text color={BRAND.danger} wrap="truncate-end">Error: {clipLine(agent.error, maxDetailWidth - 7)}</Text>
                        </Box>
                    </Box>
                )}
                {agent.usage && (
                    <Box flexDirection="row" width="100%">
                        <Box flexShrink={0}><Text color="gray">└ </Text></Box>
                        <Box flexShrink={1}>
                            <Text color="gray" wrap="truncate-end">
                                {!isVeryNarrow && 'Tokens: '}
                                <Text color={BRAND.butter}>↑ {formatTokenCount(agent.usage.tokensIn)}</Text>
                                <Text color={BRAND.baked}> ↓ {formatTokenCount(agent.usage.tokensOut)}</Text>
                                {!isVeryNarrow && agentCacheSegment && (
                                    <Text color={BRAND.gold}>{agentCacheSegment}</Text>
                                )}
                                <Text color="gray"> · {agent.usage.turns}t</Text>
                                {(agent.usage.costUsd ?? 0) > 0 && !isVeryNarrow && (
                                    <Text color={BRAND.berry}> · {formatCost(agent.usage.costUsd, { compact: true })}</Text>
                                )}
                                {isNarrow && <Text color="gray"> · [{agent.permissions}]</Text>}
                            </Text>
                        </Box>
                    </Box>
                )}
            </Box>
        </Box>
    );
}

export function SubAgentsView({
    terminalHeight,
    terminalWidth,
    scrollRef,
}: {
    terminalHeight: number;
    terminalWidth?: number;
    scrollRef: React.RefObject<ScrollViewRef>;
}) {
    const agents = useSubAgents();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;
    const isNarrow = effectiveWidth < 75;

    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);

    useEffect(() => {
        scrollRef.current?.remeasure();
    }, [effectiveWidth, terminalHeight, agents.length, scrollRef]);

    const viewHeight = Math.max(10, Math.floor(terminalHeight * 0.4));
    const VISIBLE_LINES = viewHeight - 4;
    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > viewportHeight;

    const running = agents.filter(a => a.status === 'running').length;
    const total = agents.length;

    const tokensIn = agents.reduce((sum, a) => sum + (a.usage?.tokensIn ?? 0), 0);
    const tokensOut = agents.reduce((sum, a) => sum + (a.usage?.tokensOut ?? 0), 0);
    const tokensCache = agents.reduce((sum, a) => sum + (a.usage?.tokensCache ?? 0), 0);
    const tokensCacheWrite = agents.reduce((sum, a) => sum + (a.usage?.tokensCacheWrite ?? 0), 0);
    const headerCacheSegment = formatCacheTokens(tokensCache, tokensCacheWrite);
    const totalCost = agents.reduce((sum, a) => sum + (a.usage?.costUsd ?? 0), 0);
    const hasUsage = agents.some(a => a.usage);

    return (
        <Box flexDirection="column" width="100%" paddingX={1} borderStyle="single" borderColor={BRAND.amber} borderLeft={false} borderRight={false} borderTop={true} height={viewHeight + 1}>
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexShrink={1}>
                    <Text bold color={BRAND.gold} wrap="truncate-end">
                        {isNarrow ? `Agents (${running}/${total})` : `Sub-Agents (${running} running / ${total} total)`}
                    </Text>
                </Box>
                <Box flexShrink={0} marginLeft={1}>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                    {hasUsage && (
                        <Text color="gray">
                            {formatTokenCount(tokensIn + tokensOut)} {isNarrow ? 'tok' : 'tokens'}
                            {!isNarrow && headerCacheSegment}
                            {!isNarrow && totalCost > 0 && (
                                <Text color={BRAND.berry}> · {formatCost(totalCost, { compact: true })}</Text>
                            )}
                        </Text>
                    )}
                    <Text color="gray"> {isNarrow ? '(Esc)' : '(Esc to exit, ↑↓ scroll)'}</Text>
                </Box>
            </Box>
            <Box flexDirection="column" overflow="hidden" height={VISIBLE_LINES} width="100%">
                <ScrollView
                    ref={scrollRef}
                    onScroll={setScrollOffset}
                    onContentHeightChange={setContentHeight}
                    onViewportSizeChange={(s) => setViewportHeight(s.height)}
                >
                    {agents.length > 0 ? (
                        <Box flexDirection="column" marginTop={1} width="100%">
                            {agents.map(agent => (
                                <AgentRow key={agent.id} agent={agent} terminalWidth={effectiveWidth} />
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
