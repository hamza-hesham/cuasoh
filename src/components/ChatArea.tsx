import React, { useMemo } from 'react';
import { Box, Text } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { UserMessage, AssistantMessage, CommandMessage, ToolMessage, CompactionMessage, WelcomeMessage } from './message.js';
import { ToolResultLine } from './ToolResultLine.js';
import { TaskResultLine } from './TaskResultLine.js';
import { TaskListBlock } from './TaskListBlock.js';
import { isTaskToolName } from './taskFormat.js';
import type { ChatMessage } from '../providers/types.js';
import type { Task, TaskStatus } from '../helpers/types.js';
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

    // Build display items: inject compaction markers, hide compacted/legacy-welcome messages,
    // and show WelcomeMessage only as an empty state before the first conversation turn.
    const { displayItems, showWelcome } = useMemo(() => {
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
                .filter(m => m.role !== 'system' && !m.metadata?.isAsciiArt).length;

            items.push({
                kind: 'compaction',
                flag: latestCompaction,
                compactedCount,
            });
        }

        let hasConversation = Boolean(latestCompaction);

        // Add visible messages (from compaction point onward), skipping non-displayable messages
        for (let i = startIndex; i < allMessages.length; i++) {
            const msg = allMessages[i]!;
            if (msg.role === 'system' || msg.role === 'tool') continue;
            if (msg.role === 'command' && (msg.content === ASCII_ART || msg.metadata?.isAsciiArt)) continue;
            if (msg.role === 'user' || msg.role === 'assistant') {
                hasConversation = true;
            }
            items.push({ kind: 'message', msg, originalIndex: i });
        }

        return { displayItems: items, showWelcome: !hasConversation };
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
                    {showWelcome && (
                        <WelcomeMessage
                            key="welcome-empty-state"
                            model={model}
                            provider={provider}
                            rootPath={session.rootPath}
                            terminalWidth={terminalWidth}
                            terminalHeight={terminalHeight}
                        />
                    )}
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
                                        const isTaskTool = isTaskToolName(toolName);
                                        const task = isTaskTool ? (toolMeta?.task as Task | undefined) : undefined;
                                        const tasks = isTaskTool ? (toolMeta?.tasks as Task[] | undefined) : undefined;
                                        const created = isTaskTool ? (toolMeta?.created as Task[] | undefined) : undefined;
                                        const updated = isTaskTool ? (toolMeta?.updated as Task[] | undefined) : undefined;
                                        const deleted = isTaskTool ? (toolMeta?.deleted as Task[] | undefined) : undefined;
                                        const batch = created ?? updated ?? deleted;
                                        const singleTask = task ?? (batch && batch.length === 1 ? batch[0] : undefined);
                                        const multiBatch = batch && batch.length > 1 ? batch : undefined;
                                        const previousStatus = isTaskTool ? (toolMeta?.previousStatus as TaskStatus | undefined) : undefined;
                                        const hasStructuredTaskResult =
                                            toolMeta?.status === 'success' &&
                                            (toolName === 'get_tasks' ? Array.isArray(tasks) : Boolean(singleTask || multiBatch));
                                        return (
                                            <React.Fragment key={toolKey}>
                                                <ToolMessage
                                                    toolName={toolName}
                                                    args={args as Record<string, string>}
                                                    isExpanded={isToolDetailsExpanded}
                                                    status={isRunning ? 'pending' : undefined}
                                                    durationMs={undefined}
                                                    task={singleTask}
                                                    tasks={tasks}
                                                    batch={multiBatch}
                                                />
                                                {toolMeta && isTaskTool && hasStructuredTaskResult && (
                                                    <TaskResultLine
                                                        key={`${toolKey}-result`}
                                                        toolName={toolMeta.name || toolName}
                                                        status={toolMeta.status}
                                                        task={singleTask}
                                                        tasks={tasks}
                                                        batch={multiBatch}
                                                        previousStatus={previousStatus}
                                                        content={toolMsg?.content || ''}
                                                        durationMs={toolMeta.durationMs}
                                                    />
                                                )}
                                                {toolMeta && isTaskTool && hasStructuredTaskResult && tasks && (
                                                    <TaskListBlock
                                                        key={`${toolKey}-tasks`}
                                                        tasks={tasks}
                                                        title={toolName === 'get_tasks' ? 'Tasks' : 'All tasks'}
                                                        width={terminalWidth ? Math.max(1, terminalWidth - 2) : undefined}
                                                    />
                                                )}
                                                {toolMeta && (!isTaskTool || !hasStructuredTaskResult) && (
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
                            return <CommandMessage key={key} content={msg.content || ''} metadata={msg.metadata} />;
                        }
                        return null;
                    })}
                </ScrollView>
            </Box>
        </Box>
    );
});
