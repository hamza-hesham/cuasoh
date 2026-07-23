import type { ChatMessage, AIProvider, ToolDefinition, ToolCall, ProviderConnectionConfig } from '../providers/types.js';
import { dispatchTool, type ToolContext, type ConfirmationCallback } from '../tools/registry.js';
import { isRetryableError } from './retryErrors.js';

export type AgentEvent =
    | { type: 'chunk', message: ChatMessage }
    | { type: 'history_update', messages: ChatMessage[] }
    | { type: 'tool_start', toolName: string }
    | { type: 'usage', usage: any }
    | { type: 'retry', attempt: number, maxRetries: number, error: string, delayMs: number }
    | { type: 'done', messages: ChatMessage[] }
    | { type: 'error', error: string, messages: ChatMessage[] };

export interface RunAgentLoopOptions {
    provider: AIProvider;
    providerConfig?: any;
    model: string;
    messages: ChatMessage[];
    tools: ToolDefinition[];
    signal: AbortSignal;
    agentMode?: "plan" | "build" | undefined;

    // Tool Context
    dispatchContext?: ToolContext;
    requestToolConfirmation?: ConfirmationCallback;
}

const MAX_RETRIES = 5;
const INITIAL_DELAY_MS = 1000;
const MAX_DELAY_MS = 60000;

function computeDelay(attempt: number): number {
    const delay = INITIAL_DELAY_MS * Math.pow(2, attempt - 1);
    const capped = Math.min(delay, MAX_DELAY_MS);
    // Add jitter (50-100%)
    return Math.round(capped * (0.5 + Math.random() * 0.5));
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
            return;
        }
        const timer = setTimeout(resolve, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export async function* runAgentLoop({
    provider,
    providerConfig,
    model,
    messages,
    tools,
    signal,
    agentMode,
    dispatchContext = {},
    requestToolConfirmation,
}: RunAgentLoopOptions): AsyncGenerator<AgentEvent, void, unknown> {
    let newHistory = [...messages];
    let keepLooping = true;
    let retryCount = 0;

    while (keepLooping && !signal.aborted) {
        const startTime = Date.now();
        const chatOptions: any = {
            model,
            messages: newHistory,
            tools,
            signal
        };
        if (providerConfig) chatOptions.config = providerConfig;

        try {
            const stream = provider.chat(chatOptions);

            let finalResponse = '';
            let finalThinking = '';
            let toolCalls: ToolCall[] = [];

            let assistantMessage: ChatMessage = {
                role: 'assistant',
                content: '',
                metadata: { time: new Date().toISOString(), model, ...(agentMode ? { agentMode } : {}) }
            };
            
            newHistory.push(assistantMessage);
            yield { type: 'chunk', message: assistantMessage };

            let currentUsage: any = null;

            for await (const chunk of stream) {
                if (signal.aborted) break;

                if (chunk.usage) {
                    currentUsage = chunk.usage;
                    yield { type: 'usage', usage: currentUsage };
                }

                let updated = false;
                if (chunk.content) {
                    finalResponse += chunk.content;
                    updated = true;
                }
                if (chunk.thinking) {
                    finalThinking += chunk.thinking;
                    updated = true;
                }
                if (updated) {
                    assistantMessage = { ...assistantMessage, content: finalResponse, thinking: finalThinking };
                    newHistory[newHistory.length - 1] = assistantMessage;
                    yield { type: 'chunk', message: assistantMessage };
                }
                
                if (chunk.tool_calls) {
                    toolCalls.push(...chunk.tool_calls);
                }
            }

            if (toolCalls.length > 0) {
                assistantMessage = {
                    ...assistantMessage,
                    content: finalResponse,
                    tool_calls: toolCalls,
                    metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime }
                };
                newHistory[newHistory.length - 1] = assistantMessage;
                yield { type: 'history_update', messages: [...newHistory] };

                for (const toolCall of toolCalls) {
                    yield { type: 'tool_start', toolName: toolCall.function.name };
                    const result = await dispatchTool(
                        toolCall.function.name,
                        toolCall.function.arguments,
                        dispatchContext,
                        requestToolConfirmation
                    );
                    const toolMessage: ChatMessage = {
                        role: 'tool',
                        content: result,
                        ...(toolCall.id ? { tool_call_id: toolCall.id } : {}),
                        metadata: { time: new Date().toISOString() }
                    };
                    newHistory.push(toolMessage);
                    yield { type: 'history_update', messages: [...newHistory] };
                }
            } else {
                if (!finalResponse.trim()) {
                    newHistory.pop();
                } else {
                    assistantMessage = {
                        ...assistantMessage,
                        content: finalResponse,
                        metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime }
                    };
                    newHistory[newHistory.length - 1] = assistantMessage;
                }
                keepLooping = false;
                yield { type: 'done', messages: [...newHistory] };
            }

            // Successful iteration — reset retry count
            retryCount = 0;

        } catch (error: any) {
            // Pop the speculative assistant message we pushed before streaming
            if (newHistory.length > 0 && newHistory[newHistory.length - 1]!.role === 'assistant') {
                newHistory.pop();
            }

            if (error.name === "AbortError" || signal.aborted) {
                console.log("request aborted");
                return;
            }

            if (isRetryableError(error) && retryCount < MAX_RETRIES) {
                retryCount++;
                const delayMs = computeDelay(retryCount);
                console.warn(`Provider error, retrying (${retryCount}/${MAX_RETRIES}): ${error.message}`);
                yield { type: 'retry', attempt: retryCount, maxRetries: MAX_RETRIES, error: error.message, delayMs };
                await abortableDelay(delayMs, signal).catch(() => {});
                continue;
            }

            // Non-retryable or retries exhausted
            const errorMessage: ChatMessage = {
                role: 'command',
                content: `Error: ${error.message}`,
                metadata: { time: new Date().toISOString() }
            };
            newHistory.push(errorMessage);
            yield { type: 'error', error: error.message, messages: [...newHistory] };
            return;
        }
    }
}
