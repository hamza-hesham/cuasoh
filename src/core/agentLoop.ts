import type { ChatMessage, AIProvider, ToolDefinition, ToolCall, ProviderConnectionConfig, ReasoningEffortLevel, TokenUsage, ReasoningField, ReasoningDetail } from '../providers/types.js';
import type { SessionFlag, CompactionFlag } from '../state/sessions.js';
import { coalesceTokenUsage } from '../state/usageStore.js';
import { toolRegistry, type ToolContext, type ConfirmationCallback, type AskUserCallback, type ToolResult } from '../tools/registry.js';
import { applyModeContext, type AgentMode } from './modes.js';
import {
    MAX_RETRY_AFTER_MS,
    abortableDelay,
    extractRetryAfterMs,
    formatRetryAfterExceededError,
    isRetryableError,
} from './retryErrors.js';
import { prepareEffectiveMessages, getHighestContextTokens, maybeCreateContextLevelFlag } from './compaction.js';
import { COMPACTION_BUDGET, COMPACTION_THRESHOLD } from '../constants/defaults.js';
import { resolveMaxTokens } from '../helpers/models.js';
import { isLengthStopReason } from '../providers/stopReason.js';
import { truncate } from '../tools/output/truncate.js';

export interface AgentChunkDelta {
    content?: string | undefined;
    thinking?: string | undefined;
}

export type AgentEvent =
    | { type: 'chunk', message: ChatMessage, delta?: AgentChunkDelta | undefined }
    | { type: 'history_update', messages: ChatMessage[] }
    | { type: 'loading' }
    | { type: 'thinking' }
    | { type: 'generating' }
    | { type: 'tool_start', toolName: string, toolCallId?: string | undefined, args?: Record<string, any> | undefined }
    | { type: 'tool_complete', toolName: string, toolCallId?: string | undefined, args?: Record<string, any> | undefined, result: ToolResult }
    | {
        type: 'usage';
        usage: TokenUsage;
        durationMs: number;
        ttftMs?: number | undefined;
        stopReason?: string | undefined;
        model: string;
        provider: string;
    }
    | { type: 'retry', attempt: number, maxRetries: number, error: string, delayMs: number }
    | { type: 'done', messages: ChatMessage[] }
    | { type: 'error', error: string, messages: ChatMessage[] }
    | { type: 'flag', flag: SessionFlag };

export interface RunAgentLoopOptions {
    provider: AIProvider;
    providerConfig?: any;
    model: string;
    messages: ChatMessage[];
    flags?: SessionFlag[] | undefined;
    tools: ToolDefinition[];
    signal: AbortSignal;
    agentMode?: AgentMode | undefined;
    thinking?: boolean | undefined;
    reasoningEffort?: ReasoningEffortLevel | undefined;
    lastUsageTokens?: number | undefined;
    contextLength?: number | undefined;
    /** Context usage ratio that triggers automatic compaction. */
    compactionThreshold?: number | undefined;
    /** Tokens preserved after compaction. */
    compactionBudget?: number | undefined;
    /** When false, automatic compaction is skipped. */
    autoCompact?: boolean | undefined;
    /** Resolved context window override (session → global → default). */
    contextWindow?: number | undefined;
    /** Optional explicit per-turn output token limit override. */
    maxTokens?: number | undefined;
    /** Optional model-advertised maximum output token limit (e.g. from provider.getModelInfo). */
    maxOutputTokens?: number | undefined;
    /** Optional cap on LLM iteration steps before aborting with an error event. */
    maxSteps?: number | undefined;

    // Tool Context
    dispatchContext?: ToolContext;
    requestToolConfirmation?: ConfirmationCallback;
    requestUserInput?: AskUserCallback | undefined;
    onStatus?: ((status: string) => void) | undefined;
}

const MAX_RETRIES = 5;
const INITIAL_DELAY_MS = 1000;
const MAX_DELAY_MS = 60000;
export const MAX_TRUNCATION_RECOVERIES = 2;

function buildTruncationRecoveryNudge(attempt: number, hadThinking: boolean): string {
    if (attempt <= 1) {
        return hadThinking
            ? 'Your previous response hit the output token limit while reasoning and produced no visible answer or tool call. Do not re-derive from scratch; briefly conclude and immediately emit your next tool call or final answer.'
            : 'Your previous response hit the output token limit and produced no visible answer or tool call. Immediately emit your next tool call or a concise final answer.';
    }
    return hadThinking
        ? 'Your response again hit the output token limit while reasoning before producing any visible output or tool call. Keep reasoning minimal and immediately emit a single tool call or a concise final answer now.'
        : 'Your response again hit the output token limit with no visible output or tool call. Immediately emit a single tool call or a concise final answer now.';
}

/**
 * Computes an exponential backoff delay with random jitter for retry attempts.
 *
 * @param attempt - Current 1-based retry attempt number.
 * @returns Delay duration in milliseconds.
 */
function computeDelay(attempt: number): number {
    const delay = INITIAL_DELAY_MS * Math.pow(2, attempt - 1);
    const capped = Math.min(delay, MAX_DELAY_MS);
    // Add jitter (50-100%)
    return Math.round(capped * (0.5 + Math.random() * 0.5));
}

/** Binary-search for the largest cap where Σ min(sᵢ, cap) <= budget */
function findFittingCap(sizes: number[], budget: number): number {
    let lo = 0, hi = Math.max(...sizes, 0);
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const total = sizes.reduce((s, x) => s + Math.min(x, mid), 0);
        if (total <= budget) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

function parseToolCallArgs(raw: unknown): Record<string, any> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, any>;
    }
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, any>;
            }
        } catch {
            // Fall back to empty args when tool call arguments are malformed JSON
        }
    }
    return {};
}

/**
 * Core agent loop generator that handles LLM interaction, streaming, tool execution, retries, and compaction.
 *
 * Streams intermediate chunk updates, coalesces token usage reports until completion,
 * executes requested tools in plan or build mode, and tracks context token thresholds.
 *
 * @param options - Execution options including model, messages, tools, and signals.
 * @yields `AgentEvent` objects representing streaming chunks, usage, tool execution, and flags.
 */
export async function* runAgentLoop({
    provider,
    providerConfig,
    model,
    messages,
    flags,
    tools,
    signal,
    agentMode,
    thinking,
    reasoningEffort,
    lastUsageTokens,
    contextLength,
    compactionThreshold,
    compactionBudget,
    autoCompact,
    contextWindow,
    maxTokens,
    maxOutputTokens,
    maxSteps,
    dispatchContext = {},
    requestToolConfirmation,
    requestUserInput,
    onStatus,
}: RunAgentLoopOptions): AsyncGenerator<AgentEvent, void, unknown> {
    let newHistory = [...messages];
    let keepLooping = true;
    let retryCount = 0;
    let stepCount = 0;
    let truncationRecoveryCount = 0;
    let pendingTruncationNudge: ChatMessage | null = null;
    
    let effectiveFlags = [...(flags || [])];
    let currentUsageTokens = lastUsageTokens ?? 0;
    const resolvedContextLength = contextWindow ?? contextLength ?? 131_072;
    const resolvedCompactionThreshold = compactionThreshold ?? COMPACTION_THRESHOLD;
    const resolvedCompactionBudget = compactionBudget ?? COMPACTION_BUDGET;
    
    let highestContextTokens = getHighestContextTokens(effectiveFlags);

    let effectiveMessages: ChatMessage[] = [];

    const clearPendingTruncationNudge = () => {
        if (!pendingTruncationNudge) return;
        const idx = effectiveMessages.lastIndexOf(pendingTruncationNudge);
        if (idx !== -1) {
            effectiveMessages.splice(idx, 1);
        }
        pendingTruncationNudge = null;
    };

    const compactionSessionId = dispatchContext.agentId && dispatchContext.agentId !== 'main'
        ? `${dispatchContext.sessionId ?? 'default'}:${dispatchContext.agentId}`
        : dispatchContext.sessionId;

    async function* checkAndApplyCompaction(): AsyncGenerator<AgentEvent, void, unknown> {
        const usageRatio = currentUsageTokens / resolvedContextLength;
        const prepResult = await prepareEffectiveMessages({
            history: [...newHistory],
            flags: effectiveFlags,
            usageRatio,
            currentTokens: currentUsageTokens,
            provider,
            model,
            providerConfig,
            signal,
            tools,
            compactionThreshold: resolvedCompactionThreshold,
            compactionBudget: resolvedCompactionBudget,
            autoCompact,
            ...(compactionSessionId ? { sessionId: compactionSessionId } : {}),
            ...(onStatus ? { onStatus } : {}),
        });

        effectiveMessages = applyModeContext(prepResult.effectiveMessages);
        if (signal?.aborted) return;
        if (prepResult.newCompactionFlag) {
            effectiveFlags.push(prepResult.newCompactionFlag);
            if (prepResult.compactedTokens != null) {
                currentUsageTokens = prepResult.compactedTokens;
            }
            highestContextTokens = getHighestContextTokens(effectiveFlags) || currentUsageTokens;
            yield { type: 'flag', flag: prepResult.newCompactionFlag };
        }
    }

    // Run compaction check before the user message is sent to the model
    yield* checkAndApplyCompaction();

    while (keepLooping && !signal?.aborted) {
        if (maxSteps !== undefined && maxSteps > 0 && stepCount >= maxSteps) {
            const errorMsg = `Maximum agent loop steps (${maxSteps}) exceeded.`;
            const errorMessage: ChatMessage = {
                role: 'command',
                content: `Error: ${errorMsg}`,
                metadata: { time: new Date().toISOString(), commandType: 'error' }
            };
            newHistory.push(errorMessage);
            effectiveMessages.push(errorMessage);
            yield { type: 'error', error: errorMsg, messages: [...newHistory] };
            return;
        }

        yield { type: 'loading' };
        const startTime = Date.now();
        const chatOptions: any = {
            model,
            messages: [...effectiveMessages],
            tools,
            signal
        };
        if (providerConfig) chatOptions.config = providerConfig;
        if (thinking !== undefined) chatOptions.thinking = thinking;
        if (reasoningEffort !== undefined) chatOptions.reasoningEffort = reasoningEffort;
        const resolvedMaxTokens = resolveMaxTokens({
            model,
            provider: provider.name,
            explicitMaxTokens: maxTokens,
            providerMaxTokens: providerConfig?.maxTokens,
            modelMaxOutputTokens: maxOutputTokens,
        });
        if (resolvedMaxTokens !== undefined) chatOptions.maxTokens = resolvedMaxTokens;

        try {
            const stream = provider.chat(chatOptions);

            let finalResponse = '';
            let finalThinking = '';
            let finalReasoningField: ReasoningField | undefined = undefined;
            let finalReasoningDetails: ReasoningDetail[] | undefined = undefined;
            let toolCalls: ToolCall[] = [];
            let currentStreamPhase: 'loading' | 'thinking' | 'generating' = 'loading';
            let firstTokenTime: number | null = null;
            let lastStopReason: string | undefined = undefined;

            let assistantMessage: ChatMessage = {
                role: 'assistant',
                content: '',
                metadata: { time: new Date().toISOString(), model, ...(agentMode ? { agentMode } : {}) }
            };
            
            newHistory.push(assistantMessage);
            effectiveMessages.push(assistantMessage);
            yield { type: 'chunk', message: assistantMessage };

            let iterationUsage: TokenUsage | null = null;

            for await (const chunk of stream) {
                if (signal?.aborted) break;

                if (firstTokenTime === null && (chunk.thinking || chunk.content)) {
                    firstTokenTime = Date.now();
                }

                if (chunk.stopReason) {
                    lastStopReason = chunk.stopReason;
                }

                if (chunk.thinking && currentStreamPhase !== 'thinking') {
                    currentStreamPhase = 'thinking';
                    yield { type: 'thinking' };
                } else if (chunk.content && currentStreamPhase !== 'generating') {
                    currentStreamPhase = 'generating';
                    yield { type: 'generating' };
                }

                if (chunk.usage) {
                    iterationUsage = coalesceTokenUsage(iterationUsage, chunk.usage);
                }

                let updated = false;
                const delta: AgentChunkDelta = {};
                if (chunk.content) {
                    finalResponse += chunk.content;
                    delta.content = chunk.content;
                    updated = true;
                }
                if (chunk.thinking) {
                    finalThinking += chunk.thinking;
                    delta.thinking = chunk.thinking;
                    updated = true;
                }
                if (chunk.reasoningField && !finalReasoningField) {
                    finalReasoningField = chunk.reasoningField;
                }
                if (chunk.reasoningDetails && chunk.reasoningDetails.length > 0) {
                    finalReasoningDetails = chunk.reasoningDetails;
                }
                if (updated) {
                    assistantMessage = { ...assistantMessage, content: finalResponse, thinking: finalThinking };
                    newHistory[newHistory.length - 1] = assistantMessage;
                    effectiveMessages[effectiveMessages.length - 1] = assistantMessage;
                    yield { type: 'chunk', message: assistantMessage, delta };
                }
                
                if (chunk.tool_calls) {
                    toolCalls.push(...chunk.tool_calls);
                }
            }

            if (signal?.aborted) {
                return;
            }

            if (iterationUsage) {
                const durationMs = Date.now() - startTime;
                const ttftMs = firstTokenTime !== null ? Math.max(0, firstTokenTime - startTime) : undefined;
                const providerName = provider.name || 'unknown';

                currentUsageTokens = iterationUsage.prompt_tokens + (iterationUsage.completion_tokens || 0);
                yield {
                    type: 'usage',
                    usage: iterationUsage,
                    durationMs,
                    ...(ttftMs !== undefined ? { ttftMs } : {}),
                    ...(lastStopReason !== undefined ? { stopReason: lastStopReason } : {}),
                    model,
                    provider: providerName,
                };

                const contextResult = maybeCreateContextLevelFlag({
                    currentUsageTokens,
                    highestContextTokens,
                    resolvedContextLength,
                    messageCount: newHistory.length,
                    compactionBudget: resolvedCompactionBudget,
                });
                highestContextTokens = contextResult.highestContextTokens;
                if (contextResult.flag) {
                    effectiveFlags.push(contextResult.flag);
                    yield { type: 'flag', flag: contextResult.flag };
                }
            }

            if (signal?.aborted) {
                return;
            }

            const isLengthTruncated = isLengthStopReason(lastStopReason);

            const finalizeAssistantMessage = (extra?: Partial<ChatMessage>): ChatMessage => ({
                ...assistantMessage,
                content: finalResponse,
                ...extra,
                metadata: {
                    ...assistantMessage.metadata,
                    duration: Date.now() - startTime,
                    ...(finalReasoningField ? { reasoningField: finalReasoningField } : {}),
                    ...(finalReasoningDetails ? { reasoningDetails: finalReasoningDetails } : {}),
                    ...(lastStopReason ? { stopReason: lastStopReason } : {}),
                    ...(isLengthTruncated ? { truncated: true } : {}),
                },
            });

            if (toolCalls.length > 0) {
                clearPendingTruncationNudge();
                truncationRecoveryCount = 0;
                assistantMessage = finalizeAssistantMessage({ tool_calls: toolCalls });
                newHistory[newHistory.length - 1] = assistantMessage;
                effectiveMessages[effectiveMessages.length - 1] = assistantMessage;
                yield { type: 'history_update', messages: [...newHistory] };

                for (const toolCall of toolCalls) {
                    if (signal?.aborted) break;

                    // Run compaction check before every agent-tool
                    yield* checkAndApplyCompaction();
                    if (signal?.aborted) break;

                    const parsedArgs = parseToolCallArgs(toolCall.function.arguments);
                    yield {
                        type: 'tool_start',
                        toolName: toolCall.function.name,
                        ...(toolCall.id ? { toolCallId: toolCall.id } : {}),
                        args: parsedArgs,
                    };
                    const effectiveRuntimeOverrides =
                        requestToolConfirmation && !dispatchContext.runtimeOverrides?.requestToolConfirmation
                            ? { ...dispatchContext.runtimeOverrides, requestToolConfirmation }
                            : dispatchContext.runtimeOverrides;
                    const result = await toolRegistry.dispatch(
                        toolCall.function.name,
                        parsedArgs,
                        {
                            ...dispatchContext,
                            ...(effectiveRuntimeOverrides ? { runtimeOverrides: effectiveRuntimeOverrides } : {}),
                            ...(requestUserInput && !dispatchContext.requestUserInput ? { requestUserInput } : {}),
                            signal,
                            messages: newHistory,
                        },
                        requestToolConfirmation
                    );
                    if (signal?.aborted) break;
                    yield {
                        type: 'tool_complete',
                        toolName: toolCall.function.name,
                        ...(toolCall.id ? { toolCallId: toolCall.id } : {}),
                        args: parsedArgs,
                        result,
                    };

                    const toolMessage: ChatMessage = {
                        role: 'tool',
                        content: result.content,
                        ...(result.images && result.images.length > 0 ? { images: result.images } : {}),
                        ...(toolCall.id ? { tool_call_id: toolCall.id } : {}),
                        metadata: {
                            time: new Date().toISOString(),
                            tool: {
                                name: toolCall.function.name,
                                status: result.status,
                                ...result.metadata,
                            },
                        },
                    };
                    newHistory.push(toolMessage);
                    effectiveMessages.push(toolMessage);
                    yield { type: 'history_update', messages: [...newHistory] };
                }

                if (signal?.aborted) {
                    return;
                }

                // Enforce multi-tool per-turn budget ONLY when context approaches compaction threshold
                const approachingCompaction = (currentUsageTokens / resolvedContextLength) >= Math.max(0, resolvedCompactionThreshold - 0.1);
                if (approachingCompaction && toolCalls.length > 1) {
                    const turnToolMessages = newHistory.slice(-toolCalls.length);
                    const turnTotalChars = turnToolMessages.reduce(
                        (sum, m) => sum + (m.content?.length ?? 0), 0
                    );
                    const PER_TURN_BUDGET = Math.floor(resolvedContextLength * 0.1 * 3); // ~10% of context in chars
                    if (turnTotalChars > PER_TURN_BUDGET) {
                        const sizes = turnToolMessages.map(m => m.content?.length ?? 0);
                        const cap = findFittingCap(sizes, PER_TURN_BUDGET);
                        let modified = false;
                        for (const msg of turnToolMessages) {
                            if (msg.content && msg.content.length > cap) {
                                const { text } = truncate(msg.content, {
                                    maxChars: cap,
                                    strategy: 'head-tail',
                                    hint: 'Truncated to fit per-turn budget when approaching context limit.',
                                });
                                msg.content = text;
                                modified = true;
                            }
                        }
                        if (modified) {
                            yield { type: 'history_update', messages: [...newHistory] };
                        }
                    }
                }
            } else {
                if (!finalResponse.trim()) {
                    newHistory.pop();
                    effectiveMessages.pop();
                    clearPendingTruncationNudge();

                    if (isLengthTruncated) {
                        if (truncationRecoveryCount < MAX_TRUNCATION_RECOVERIES) {
                            truncationRecoveryCount++;
                            const nudge: ChatMessage = {
                                role: 'user',
                                content: buildTruncationRecoveryNudge(
                                    truncationRecoveryCount,
                                    Boolean(finalThinking.trim())
                                ),
                                metadata: { time: new Date().toISOString() },
                            };
                            effectiveMessages.push(nudge);
                            pendingTruncationNudge = nudge;
                            onStatus?.(
                                `Output limit reached; continuing (${truncationRecoveryCount}/${MAX_TRUNCATION_RECOVERIES})...`
                            );
                            yield { type: 'history_update', messages: [...newHistory] };
                            stepCount++;
                            retryCount = 0;
                            continue;
                        }

                        const errorMsg = finalThinking.trim()
                            ? `Model hit the output token limit (${lastStopReason}) while reasoning without producing a response or tool call after ${MAX_TRUNCATION_RECOVERIES} recovery attempts.`
                            : `Model hit the output token limit (${lastStopReason}) without producing a response or tool call after ${MAX_TRUNCATION_RECOVERIES} recovery attempts.`;
                        const errorMessage: ChatMessage = {
                            role: 'command',
                            content: `Error: ${errorMsg}`,
                            metadata: { time: new Date().toISOString(), commandType: 'error' },
                        };
                        newHistory.push(errorMessage);
                        effectiveMessages.push(errorMessage);
                        yield { type: 'error', error: errorMsg, messages: [...newHistory] };
                        return;
                    }

                    truncationRecoveryCount = 0;
                    keepLooping = false;
                    yield { type: 'done', messages: [...newHistory] };
                } else {
                    clearPendingTruncationNudge();
                    truncationRecoveryCount = 0;
                    assistantMessage = finalizeAssistantMessage();
                    newHistory[newHistory.length - 1] = assistantMessage;
                    effectiveMessages[effectiveMessages.length - 1] = assistantMessage;
                    if (isLengthTruncated) {
                        const warningMessage: ChatMessage = {
                            role: 'command',
                            content: 'Response truncated: output token limit reached.',
                            metadata: { time: new Date().toISOString(), commandType: 'warning' },
                        };
                        newHistory.push(warningMessage);
                    }
                    keepLooping = false;
                    yield { type: 'done', messages: [...newHistory] };
                }
            }

            // Successful iteration — count completed step and reset retry count
            stepCount++;
            retryCount = 0;

        } catch (error: any) {
            // Pop the speculative assistant message we pushed before streaming
            if (newHistory.length > 0 && newHistory[newHistory.length - 1]!.role === 'assistant') {
                newHistory.pop();
                effectiveMessages.pop();
            }

            if (error.name === "AbortError" || signal?.aborted) {
                return;
            }

            if (isRetryableError(error)) {
                const retryAfterMs = extractRetryAfterMs(error);
                if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS) {
                    const failFastMsg = formatRetryAfterExceededError(error, retryAfterMs, MAX_RETRY_AFTER_MS);
                    const errorMessage: ChatMessage = {
                        role: 'command',
                        content: `Error: ${failFastMsg}`,
                        metadata: { time: new Date().toISOString(), commandType: 'error' }
                    };
                    newHistory.push(errorMessage);
                    effectiveMessages.push(errorMessage);
                    yield { type: 'error', error: failFastMsg, messages: [...newHistory] };
                    return;
                }

                if (retryCount < MAX_RETRIES) {
                    retryCount++;
                    const delayMs = retryAfterMs !== undefined
                        ? Math.max(0, retryAfterMs)
                        : computeDelay(retryCount);
                    yield { type: 'retry', attempt: retryCount, maxRetries: MAX_RETRIES, error: error.message, delayMs };
                    await abortableDelay(delayMs, signal).catch(() => {});
                    continue;
                }
            }

            // Non-retryable or retries exhausted
            const errorMessage: ChatMessage = {
                role: 'command',
                content: `Error: ${error.message}`,
                metadata: { time: new Date().toISOString(), commandType: 'error' }
            };
            newHistory.push(errorMessage);
            effectiveMessages.push(errorMessage);
            yield { type: 'error', error: error.message, messages: [...newHistory] };
            return;
        }
    }
}
