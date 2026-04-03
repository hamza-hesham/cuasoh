#!/usr/bin/env node
import React, { useState, useCallback, useRef } from 'react';
import { render, Box, Text, useInput, useStdout } from 'ink';
import { TextInput } from '@inkjs/ui';
import { Ollama } from 'ollama';
import { appState } from './state.js';
import { tools, dispatchTool } from './tools/registry.js';
import handleCommand, { commands } from './commands.js';
import { UserMessage, AssistantMessage } from './components/message.js';
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";

interface ToolCall {
    function: { name: string; arguments: any };
}




function App() {
    const [isStreaming, setIsStreaming] = useState(false);
    const [status, setStatus] = useState('Ready');
    const [messages, setMessages] = useState([...appState.conversationHistory]);
    const [resetKey, setResetKey] = useState(0);
    const abortRef = useRef(false);
    const { stdout } = useStdout();
    const terminalHeight = stdout.rows ?? 24;
    const terminalWidth = stdout.columns ?? 80;
    const scrollRef = useRef<ScrollViewRef>(null);
    const [input, setInput] = useState('');

    const [showCommand, setShowCommand] = useState(false);

    const onInputChange = useCallback((value: string) => {
        if (value.startsWith('/')) {
            setShowCommand(true);
        } else {
            setShowCommand(false);
        }
    }, []);

    const ollama = new Ollama();

    useInput((input, key) => {
        if (key.escape) {
            abortRef.current = true;
            process.exit(0);
        }
        if (key.upArrow || key.pageUp) {
            scrollRef.current?.scrollBy(-1)
        }
        if (key.downArrow || key.pageDown) {
            scrollRef.current?.scrollBy(1)
        }
    });

    const handleSubmit = useCallback(async (value: string) => {
        if (isStreaming || !value.trim()) return;

        setResetKey((prev) => prev + 1);
        setShowCommand(false);

        const trimmed = value.trim();

        if (trimmed.startsWith('/')) {
            const result = await handleCommand(trimmed);
            if (result.type === 'exit') {
                abortRef.current = true;
                process.exit(0);
            }
            appState.conversationHistory.push({ role: 'assistant', content: result.message });
            setMessages([...appState.conversationHistory]);
            return;
        }

        setIsStreaming(true);
        setStatus('Thinking...');

        appState.conversationHistory.push({ role: 'user', content: trimmed });
        setMessages([...appState.conversationHistory]);

        try {
            let keepLooping = true;
            while (keepLooping && !abortRef.current) {
                const response = await ollama.chat({
                    model: appState.model,
                    messages: [...appState.conversationHistory],
                    tools: tools,
                    stream: true,
                });

                let finalResponse = '';
                let toolCalls: ToolCall[] = [];

                for await (const part of response) {
                    if (abortRef.current) break;
                    if (part.message.content) {
                        finalResponse += part.message.content;
                    }
                    if (part.message.tool_calls) {
                        toolCalls.push(...part.message.tool_calls);
                    }
                }

                if (toolCalls.length > 0) {
                    appState.conversationHistory.push({
                        role: 'assistant',
                        content: finalResponse,
                        tool_calls: toolCalls,
                    });

                    for (const toolCall of toolCalls) {
                        setStatus(`Running: ${toolCall.function.name}`);
                        setMessages([...appState.conversationHistory]);
                        const result = await dispatchTool(toolCall.function.name, toolCall.function.arguments);
                        appState.conversationHistory.push({ role: 'tool', content: result });
                        setMessages([...appState.conversationHistory]);
                    }
                } else {
                    appState.conversationHistory.push({ role: 'assistant', content: finalResponse });
                    setMessages([...appState.conversationHistory]);
                    keepLooping = false;
                }
            }
        } catch (error: any) {
            appState.conversationHistory.push({
                role: 'assistant',
                content: `Error: ${error.message}`,
            });
            setMessages([...appState.conversationHistory]);
        }

        setIsStreaming(false);
        setStatus('Ready');
    }, [isStreaming]);

    const displayMessages = messages.filter((m) => m.role !== 'system');
    const chatAreaHeight = terminalHeight - 7;
    const maxScroll = Math.max(0, displayMessages.length - chatAreaHeight);
    const showScrollbar = displayMessages.length > chatAreaHeight;

    return (
        <Box flexDirection="column" height={terminalHeight - 1} width={terminalWidth - 1}>
            {/* Status Bar */}
            <Box borderStyle="single" borderColor="cyan" width="100%">
                <Box paddingX={1} flexGrow={1}>
                    <Text color={isStreaming ? 'yellow' : 'green'} bold>
                        {isStreaming ? ' BUSY ' : ' READY '}
                    </Text>
                    <Text color="gray"> · {status}</Text>
                </Box>
                <Box paddingX={1}>
                    <Text color="cyan" bold>lite-code</Text>
                    <Text color="gray"> · {appState.model}</Text>
                </Box>
            </Box>

            {/* Chat Area */}
            <Box borderStyle="single" borderColor="cyan" flexGrow={1} flexDirection="column">
                <Box flexDirection="column" flexGrow={1} paddingX={1} paddingY={0}>
                    <ScrollView ref={scrollRef}>
                        {displayMessages.map((msg, i) => {
                            const key = `${msg.role}-${i}-${msg.content.slice(0, 20)}`;
                            if (msg.role === 'user') {
                                return <UserMessage key={key} content={msg.content} />;
                            }
                            if (msg.role === 'assistant') {
                                return <AssistantMessage key={key} content={msg.content} />;
                            }
                            if (msg.role === 'tool') {
                                return <Text key={key} color="cyan">[tool result]</Text>;
                            }
                            return null;
                        })}
                    </ScrollView>
                </Box>

                {/* Input Bar */}
                <Box borderStyle="single" borderColor="cyan" width="100%" paddingX={1}>
                    <Text color="green" bold>{'> '}</Text>
                    <TextInput
                        key={resetKey}
                        onSubmit={handleSubmit}
                        onChange={onInputChange}
                        placeholder="Type a message or /help..."
                    />
                </Box>
                {showCommand && (
                    <Box borderStyle="single" flexDirection='column' borderColor="cyan" width="100%" paddingX={1}>
                        <Text color="green" bold>Available commands:</Text>
                        {commands.map((cmd) => (
                            <Text key={cmd.name} color="yellow">{cmd.name} - {cmd.description}</Text>
                        ))}
                    </Box>
                )}
            </Box>
        </Box>
    );
}

const enterAltScreenCommand = '\x1b[?1049h';
const leaveAltScreenCommand = '\x1b[?1049l';
process.stdout.write(enterAltScreenCommand);
process.on('exit', () => {
    process.stdout.write(leaveAltScreenCommand);
});

render(<App />, {
    patchConsole: true,
});
