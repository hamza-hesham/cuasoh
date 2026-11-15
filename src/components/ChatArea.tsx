import React, { useMemo } from 'react';
import { Box, Text } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { UserMessage, AssistantMessage, CommandMessage, ToolMessage, CompactionMessage, WelcomeMessage } from './message.js';
import { ToolResultLine } from './ToolResultLine.js';
import type { ChatMessage } from '../providers/types.js';
import { useUI } from '../state/UIProvider.js';
import { useSession } from '../state/SessionProvider.js';
import type { CompactionFlag } from '../state/sessions.js';
import { ASCII_ART } from '../constants/asciiArt.js';

interface ChatAreaProps {
    messages: ChatMessage[];
    streamingMessage?: ChatMessage | null | undefined;
    scrollRef: React.RefObject<ScrollViewRef>;
    terminalHeight: number;
    terminalWidth?: number | undefined;
    model?: string | undefined;
    provider?: string | undefined;
    runningTool?: { toolName: string; callId?: string } | null;
}
 
export const ChatArea = React.memo(function ChatArea({
    messages,
    streamingMessage,
    scrollRef,
    terminalHeight,
    terminalWidth,
    model,
    provider,
    runningTool,
}: ChatAreaProps) {
    const { isToolDetailsExpanded } = useUI();
    const { session } = useSession();
    const allMessages = streamingMessage ? [...messages, streamingMessage] : messages;

    // Build display items: inject compaction markers and hide compacted messages
    const displayItems = useMemo(() => {
        const flags = session.flags || [];
        const compactionFlags = flags.filter((f): f is CompactionFlag => f.subtype === "compaction");

        // Find the latest compaction — messages before its messageIndex are summarized
        const latestCompaction = compactionFlags.length > 0
            ? compactionFlags[compactionFlags.length - 1]
            : undefined;

        const items: Array<
            | { kind: 'message'; msg: ChatMessage; originalIndex: number }
            | { kind: 'compaction'; flag: CompactionFlag; compactedCount: number }
        > = [];

        // Determine where to start showing messages
        const startIndex = latestCompaction ? latestCompaction.messageIndex : 0;

        // If there's a compaction, inject the marker at the start
        if (latestCompaction) {
            // Count non-system messages that were compacted
            const compactedCount = allMessages
                .slice(0, latestCompaction.messageIndex)
                .filter(m => m.role !== 'system').length;

            items.push({
                kind: 'compaction',
                flag: latestCompaction,
                compactedCount,
            });
        }

        // Add visible messages (from compaction point onward), skipping non-displayable messages
        for (let i = startIndex; i < allMessages.length; i++) {
            const msg = allMessages[i]!;
            if (msg.role === 'system' || msg.role === 'tool') continue;
            items.push({ kind: 'message', msg, originalIndex: i });
        }

        return items;
    }, [allMessages, session.flags]);

    // O(1) lookup map of tool messages indexed by tool_call_id
    const toolMessagesByCallId = useMemo(() => {
        const map = new Map<string, ChatMessage>();
        for (const msg of allMessages) {
            if (msg.role === 'tool' && msg.tool_call_id) {
                map.set(msg.tool_call_id, msg);
            }
        }
        return map;
    }, [allMessages]);

    const chatAreaHeight = terminalHeight - 7;

    return (
        <Box flexGrow={1} flexShrink={1} flexDirection="column" overflow="hidden">
            <Box flexDirection="column" height="100%" paddingX={1} paddingY={0} overflowY="hidden">
                <ScrollView ref={scrollRef}>
                    {displayItems.map((item, i) => {
                        if (item.kind === 'compaction') {
                            return (
                                <CompactionMessage
                                    key={`compaction-${item.flag.timestamp || item.flag.messageIndex}`}
                                    summary={item.flag.summary}
                                    timestamp={item.flag.timestamp}
                                    compactedCount={item.compactedCount}
                                    {...(item.flag.model ? { model: item.flag.model } : {})}
                                />
                            );
                        }

                        const msg = item.msg;
                        const key = `${msg.role}-${item.originalIndex}`;

                        if (msg.role === 'user') {
                            return <UserMessage key={key} content={msg.content || ''} metadata={msg.metadata} />;
                        }
                        if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
                            return (
                                <Box key={key} flexDirection="column">
                                    {(msg.thinking || msg.content) ? (
                                        <AssistantMessage
                                            key={`${key}-content`}
                                            content={msg.content || ''}
                                            metadata={msg.metadata}
                                            thinking={msg.thinking}
                                            isExpanded={isToolDetailsExpanded}
                                        />
                                    ) : null}
                                    {msg.tool_calls.map((toolCall, toolIndex) => {
                                        const toolName = toolCall.function?.name || '';
                                        const args = toolCall.function?.arguments;
                                        const toolKey = toolCall.id ? `${key}-tool-${toolCall.id}` : `${key}-tool-${toolIndex}`;
                                        const toolMsg = toolCall.id ? toolMessagesByCallId.get(toolCall.id) : undefined;
                                        const toolMeta = toolMsg?.metadata?.tool;
                                        const isRunning = !toolMsg && runningTool?.toolName === toolName && (!runningTool.callId || runningTool.callId === toolCall.id);
                                        return (
                                            <React.Fragment key={toolKey}>
                                                <ToolMessage
                                                    toolName={toolName}
                                                    args={args as Record<string, string>}
                                                    isExpanded={isToolDetailsExpanded}
                                                    status={isRunning ? 'pending' : undefined}
                                                    durationMs={undefined}
                                                />
                                                {toolMeta && (
                                                    <ToolResultLine
                                                        key={`${toolKey}-result`}
                                                        toolName={toolMeta.name || toolName}
                                                        status={toolMeta.status}
                                                        content={toolMsg?.content || ''}
                                                        durationMs={toolMeta.durationMs}
                                                        truncated={Boolean(toolMeta.truncated)}
                                                        originalLength={typeof toolMeta.originalLength === 'number' ? toolMeta.originalLength : undefined}
                                                        spillPath={typeof toolMeta.spillPath === 'string' ? toolMeta.spillPath : undefined}
                                                    />
                                                )}
                                            </React.Fragment>
                                        );
                                    })}
                                </Box>
                            );
                        }
                        if (msg.role === 'assistant') {
                            return (
                                <AssistantMessage
                                    key={key}
                                    content={msg.content || ''}
                                    metadata={msg.metadata}
                                    thinking={msg.thinking}
                                    isExpanded={isToolDetailsExpanded}
                                />
                            );
                        }
                        if (msg.role === 'command') {
                            if (msg.content === ASCII_ART || msg.metadata?.isAsciiArt) {
                                return (
                                    <WelcomeMessage
                                        key={key}
                                        content={msg.content || ASCII_ART}
                                        model={model}
                                        provider={provider}
                                        terminalWidth={terminalWidth}
                                        terminalHeight={terminalHeight}
                                    />
                                );
                            }
                            return <CommandMessage key={key} content={msg.content || ''} metadata={msg.metadata} />;
                        }
                        return null;
                    })}
                </ScrollView>
            </Box>
        </Box>
    );
});
