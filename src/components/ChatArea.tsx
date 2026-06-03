import React from 'react';
import { Box, Text } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { UserMessage, AssistantMessage, CommandMessage, ToolMessage } from './message.js';
import type { ChatMessage } from '../providers/types.js';

interface ChatAreaProps {
    messages: ChatMessage[];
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


export function ChatArea({ messages, scrollRef, terminalHeight }: ChatAreaProps) {
    const displayMessages = messages.filter((m) => m.role !== 'system');
    const chatAreaHeight = terminalHeight - 7;

    return (
        displayMessages.length > 0 ? (
            <Box height={chatAreaHeight} flexDirection="column">
                <Box flexDirection="column" height="100%" paddingX={1} paddingY={0} overflowY="hidden">
                    <ScrollView ref={scrollRef}>
                        {displayMessages.map((msg, i) => {
                            const key = `${msg.role}-${i}-${msg.content.slice(0, 20)}`;
                            if (msg.role === 'user') {
                                return <UserMessage key={key} content={msg.content} metadata={msg.metadata} />;
                            }
                            if (msg.role === 'assistant' && msg.tool_calls) {
                                return (
                                    <Box key={key} flexDirection="column">
                                        {msg.content ? <AssistantMessage content={msg.content} metadata={msg.metadata} /> : null}
                                        {msg.tool_calls.map((toolCall, toolIndex) => {
                                            const toolName = toolCall.function.name;
                                            const args = toolCall.function.arguments;
                                            return <ToolMessage key={`${key}-${toolIndex}`} toolName={toolName!} args={args as Record<string, string>} />;
                                        })}
                                    </Box>
                                );
                            }
                            if (msg.role === 'assistant') {
                                return <AssistantMessage key={key} content={msg.content} metadata={msg.metadata} thinking={msg.thinking} />;
                            }
                            if (msg.role === 'command') {
                                return <CommandMessage key={key} content={msg.content} metadata={msg.metadata} />;
                            }
                            // if (msg.role === 'tool') {
                            //     return <Text key={key} color="cyan">{msg.content}</Text>;
                            // }
                            return null;
                        })}
                    </ScrollView>
                </Box>
            </Box>
        ) : (
            <Box height={chatAreaHeight} backgroundColor='#1e1e1e' padding={1} alignItems='center' flexDirection="column">
                <Box flexDirection='column' alignItems='center'>
                    <Box height={1} />
                    <Text>Welcome to</Text>
                    <Box height={1} />
                    <Text color="cyan">{LITE_CODE_LOGO}</Text>
                    <Box height={1} />
                    <Text>Type "/help" for a list of commands.</Text>
                </Box>
            </Box>
        )
    );
}
