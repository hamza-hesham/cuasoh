import { useState, useCallback, useRef, useEffect } from 'react';
import type { ChatMessage, ToolDefinition, ToolCall } from '../providers/types.js';
import type { AIProvider } from '../providers/types.js';
import { dispatchTool, getTools } from '../tools/registry.js';
import { useUI, type SubAgentState } from '../state/UIProvider.js';
import { sessionStore } from '../state/SessionProvider.js';

interface UseChatOptions {
    provider: AIProvider;
    providerConfig?: { apiKey?: string; baseUrl?: string };
    model: string;
    messages: ChatMessage[];
    onMessagesChange: (messages: ChatMessage[]) => void;
    agentMode?: "plan" | "build";
    onTokenUsage?: (usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }) => void;
}

export function useChat({ provider, providerConfig, model, messages, onMessagesChange, agentMode, onTokenUsage }: UseChatOptions) {
    const { isStreaming, status, setStatus, setIsStreaming, requestToolConfirmation, setSubAgent } = useUI();
    const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
    const abortControllerRef = useRef<AbortController | null>(null)
    const abort = useCallback(() => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
            setStatus('Aborted');
            setIsStreaming(false);
        }
    }, [])

    const sendMessage = useCallback(async (content: string) => {
        if (isStreaming || !content.trim()) return;

        setIsStreaming(true);
        setStatus('Thinking...');

        const userMessage: ChatMessage = { role: 'user', content: content.trim(), metadata: { time: new Date().toISOString() } };
        const newHistory = [...messages, userMessage];
        onMessagesChange([...newHistory]);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
            let keepLooping = true;
            while (keepLooping && !controller.signal.aborted) {
                const startTime = Date.now();
                const chatOptions: any = {
                    model,
                    messages: newHistory,
                    tools: await getTools(),
                    config: providerConfig,
                    signal: controller.signal
                };
                const stream = provider.chat(chatOptions);

                let finalResponse = '';
                let finalThinking = '';
                let toolCalls: ToolCall[] = [];

                let assistantMessage: ChatMessage = { role: 'assistant', content: '', metadata: { time: new Date().toISOString(), model, ...(agentMode ? { agentMode } : {}) } };
                newHistory.push(assistantMessage);
                setStreamingMessage(assistantMessage);

                let currentUsage: any = null;
                let lastUpdateTime = Date.now();

                for await (const chunk of stream) {
                    if (controller.signal.aborted) break;

                    if (chunk.usage) {
                        currentUsage = chunk.usage;
                    }

                    if (chunk.content) {
                        finalResponse += chunk.content;
                        assistantMessage = { ...assistantMessage, content: finalResponse };
                        newHistory[newHistory.length - 1] = assistantMessage;
                    }
                    if (chunk.thinking) {
                        finalThinking += chunk.thinking;
                        assistantMessage = { ...assistantMessage, thinking: finalThinking };
                        newHistory[newHistory.length - 1] = assistantMessage;
                    }
                    if (chunk.tool_calls) {
                        toolCalls.push(...chunk.tool_calls);
                    }

                    const now = Date.now();
                    if (now - lastUpdateTime > 100) {
                        setStreamingMessage(assistantMessage);
                        lastUpdateTime = now;
                    }
                }
                
                // Final update after stream finishes or is aborted
                setStreamingMessage(assistantMessage);

                if (toolCalls.length > 0) {
                    setStreamingMessage(null);
                    assistantMessage = { ...assistantMessage, content: finalResponse, tool_calls: toolCalls, metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime } };
                    newHistory[newHistory.length - 1] = assistantMessage;
                    onMessagesChange([...newHistory]);

                    for (const toolCall of toolCalls) {
                        setStatus(`Running: ${toolCall.function.name}`);
                        const result = await dispatchTool(
                            toolCall.function.name,
                            toolCall.function.arguments,
                            {
                                subAgentState: (state: SubAgentState | ((prev: SubAgentState) => SubAgentState)) => {
                                    setSubAgent(state as any)
                                }
                            },
                            requestToolConfirmation
                        );
                        const toolMessage: ChatMessage = { role: 'tool', content: result, ...(toolCall.id ? { tool_call_id: toolCall.id } : {}), metadata: { time: new Date().toISOString() } };
                        newHistory.push(toolMessage);
                        onMessagesChange([...newHistory]);
                    }
                } else {
                    setStreamingMessage(null);
                    if (!finalResponse.trim()) {
                        // If the response is entirely empty (e.g. aborted before text, or empty response), remove it
                        newHistory.pop();
                    } else {
                        assistantMessage = { ...assistantMessage, content: finalResponse, metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime } };
                        newHistory[newHistory.length - 1] = assistantMessage;
                    }
                    onMessagesChange([...newHistory]);
                    keepLooping = false;
                }

                if (currentUsage && onTokenUsage) {
                    onTokenUsage(currentUsage);
                }
            }
        } catch (error: any) {
            if (error.name === "AbortError") {
                console.log("request aborted")
            }
            const errorMessage: ChatMessage = {
                role: 'command',
                content: `Error: ${error.message}`,
                metadata: { time: new Date().toISOString() }
            };
            const updated = [...newHistory, errorMessage];
            onMessagesChange(updated);
        } finally {
            setStreamingMessage(null);
            setIsStreaming(false);
            setStatus("ready")
            abortControllerRef.current = null;
        }

    }, [isStreaming, messages, provider, model, providerConfig, agentMode, onTokenUsage, onMessagesChange, setIsStreaming, setStatus]);

    const handleCommandResult = useCallback((content: string, role: "system" | "user" | "assistant" | "tool" | "command" = 'command') => {
        const msg: ChatMessage = { role, content, metadata: { time: new Date().toISOString() } };
        const latestMessages = sessionStore.getSnapshot()?.messages || messages;
        const updated = [...latestMessages, msg];
        onMessagesChange(updated);
    }, [messages, onMessagesChange]);

    return { isStreaming, status, messages, streamingMessage, abort, sendMessage, handleCommandResult };
}