import React, { useMemo } from 'react';
import { Box, Text } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { UserMessage, AssistantMessage, CommandMessage, ToolMessage, CompactionMessage } from './message.js';
import type { ChatMessage } from '../providers/types.js';
import { useUI } from '../state/UIProvider.js';
import { useSession } from '../state/SessionProvider.js';
import type { CompactionFlag } from '../state/sessions.js';
import WaveText from './ui/WaveText.js';

interface ChatAreaProps {
    messages: ChatMessage[];
    streamingMessage?: ChatMessage | null;
    scrollRef: React.RefObject<ScrollViewRef>;
    terminalHeight: number;
}

const LITE_CODE_LOGO = ` /$$       /$$   /$$                      /$$$$$$                  /$$          
| $$      |__/  | $$                     /$$__  $$                | $$          
| $$       /$$ /$$$$$$    /$$$$$$       | $$  \__/  /$$$$$$   /$$$$$$$  /$$$$$$ 
| $$      | $$|_  $$_/   /$$__  $$      | $$       /$$__  $$ /$$__  $$ /$$__  $$
| $$      | $$  | $$    | $$$$$$$$      | $$      | $$  \ $$| $$  | $$| $$$$$$$$
| $$      | $$  | $$ /$$| $$_____/      | $$    $$| $$  | $$| $$  | $$| $$_____/
| $$$$$$$$| $$  |  $$$$/|  $$$$$$$      |  $$$$$$/|  $$$$$$/|  $$$$$$$|  $$$$$$$
|________/|__/   \___/   \_______/       \______/  \______/  \_______/ \_______/
                                                                                
                                                                                
                                                                                `;


export const ChatArea = React.memo(function ChatArea({ messages, streamingMessage, scrollRef, terminalHeight }: ChatAreaProps) {
    const { isStreaming, isToolDetailsExpanded } = useUI();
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

    const chatAreaHeight = terminalHeight - 7;

    return (
        displayItems.length > 0 ? (
            <Box flexGrow={1} flexShrink={1} flexDirection="column">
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
                                                isStreaming={isStreaming && i === displayItems.length - 1}
                                            />
                                        ) : null}
                                        {msg.tool_calls.map((toolCall, toolIndex) => {
                                            const toolName = toolCall.function?.name || '';
                                            const args = toolCall.function?.arguments;
                                            const toolKey = toolCall.id ? `${key}-tool-${toolCall.id}` : `${key}-tool-${toolIndex}`;
                                            return (
                                                <ToolMessage
                                                    key={toolKey}
                                                    toolName={toolName}
                                                    args={args as Record<string, string>}
                                                    isExpanded={isToolDetailsExpanded}
                                                />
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
                                        isStreaming={isStreaming && i === displayItems.length - 1}
                                    />
                                );
                            }
                            if (msg.role === 'command') {
                                return <CommandMessage key={key} content={msg.content || ''} metadata={msg.metadata} />;
                            }
                            return null;
                        })}
                    </ScrollView>
                </Box>
            </Box>
        ) : (
            <Box flexGrow={1} flexShrink={1} backgroundColor='#1e1e1e' padding={1} alignItems='center' flexDirection="column">
                <Box flexDirection='column' alignItems='center'>
                    <Box height={1} />
                    <Text>Welcome to</Text>
                    <Box height={1} />
                    <WaveText text={LITE_CODE_LOGO} options={{ color: 'cyan', frequency: 1, intensity: 2, speed: 1, minBrightness: 30 }} />
                    <Box height={1} />
                    <Text>Type "/help" for a list of commands.</Text>
                </Box>
            </Box>
        )
    );
});
