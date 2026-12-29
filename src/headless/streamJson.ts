import type { AgentChunkDelta, AgentEvent } from "../core/agentLoop.js";
import type { ImageAttachment, TokenUsage } from "../providers/types.js";
import type { SessionFlag } from "../state/sessions.js";
import type { ToolResult } from "../tools/types.js";
import type {
    HeadlessRunResult,
    RecordedClassifierVerdict,
    RecordedConfirmation,
    RecordedUserQuestion,
} from "./types.js";

export interface StreamJsonImageSummary {
    mediaType: ImageAttachment["mediaType"];
    filePath?: string | undefined;
    byteLength?: number | undefined;
    width?: number | undefined;
    height?: number | undefined;
}

export type StreamJsonToolResult = Omit<ToolResult, "images"> & {
    images?: StreamJsonImageSummary[] | undefined;
};

export interface StreamJsonRunResult {
    sessionId: string;
    status: HeadlessRunResult["status"];
    prompt: string;
    finalText: string;
    finalThinking?: string | undefined;
    messageCount: number;
    turnMessageCount: number;
    toolCallCount: number;
    toolResultCount: number;
    confirmations: RecordedConfirmation[];
    userQuestions: RecordedUserQuestion[];
    classifierVerdicts: RecordedClassifierVerdict[];
    usage?: HeadlessRunResult["usage"];
    error?: string | undefined;
}

export type StreamJsonResultEvent = {
    type: "result";
    result: StreamJsonRunResult;
};

export type StreamJsonEvent =
    | { type: "loading" }
    | { type: "thinking" }
    | { type: "generating" }
    | { type: "chunk"; delta: AgentChunkDelta }
    | {
          type: "tool_start";
          toolName: string;
          toolCallId?: string | undefined;
          args?: Record<string, any> | undefined;
      }
    | {
          type: "tool_complete";
          toolName: string;
          toolCallId?: string | undefined;
          args?: Record<string, any> | undefined;
          result: StreamJsonToolResult;
      }
    | {
          type: "usage";
          usage: TokenUsage;
          durationMs: number;
          ttftMs?: number | undefined;
          stopReason?: string | undefined;
          model: string;
          provider: string;
      }
    | {
          type: "retry";
          attempt: number;
          maxRetries: number;
          error: string;
          delayMs: number;
      }
    | { type: "flag"; flag: SessionFlag }
    | { type: "done"; messageCount: number }
    | { type: "error"; error: string; messageCount: number }
    | StreamJsonResultEvent;

export interface StreamJsonSerializer {
    serializeEvent(event: AgentEvent): StreamJsonEvent | null;
}

function summarizeImageAttachment(image: ImageAttachment): StreamJsonImageSummary {
    return {
        mediaType: image.mediaType,
        ...(image.filePath !== undefined ? { filePath: image.filePath } : {}),
        ...(image.byteLength !== undefined ? { byteLength: image.byteLength } : {}),
        ...(image.width !== undefined ? { width: image.width } : {}),
        ...(image.height !== undefined ? { height: image.height } : {}),
    };
}

function sanitizeToolResultForStream(result: ToolResult): StreamJsonToolResult {
    if (!result.images || result.images.length === 0) {
        return result;
    }
    const { images, ...rest } = result;
    return {
        ...rest,
        images: images.map(summarizeImageAttachment),
    };
}

/**
 * Creates a stateful serializer that converts in-memory `AgentEvent`s into compact
 * `--stream-json` NDJSON wire events:
 * - Emits incremental `delta` payloads for `chunk` events (never the accumulated message).
 * - Drops internal `history_update` full-history snapshots.
 * - Strips full `messages` arrays from `done` and `error` events.
 * - Strips base64 image payloads from `tool_complete` results while keeping metadata.
 */
export function createStreamJsonSerializer(): StreamJsonSerializer {
    let streamedContentLen = 0;
    let streamedThinkingLen = 0;

    const resetStreamTracking = () => {
        streamedContentLen = 0;
        streamedThinkingLen = 0;
    };

    return {
        serializeEvent(event: AgentEvent): StreamJsonEvent | null {
            switch (event.type) {
                case "loading":
                    resetStreamTracking();
                    return { type: "loading" };

                case "thinking":
                    return { type: "thinking" };

                case "generating":
                    return { type: "generating" };

                case "chunk": {
                    let contentDelta = "";
                    let thinkingDelta = "";

                    if (event.delta !== undefined) {
                        contentDelta = event.delta.content ?? "";
                        thinkingDelta = event.delta.thinking ?? "";
                        streamedContentLen =
                            event.message.content !== undefined
                                ? event.message.content.length
                                : streamedContentLen + contentDelta.length;
                        streamedThinkingLen =
                            event.message.thinking !== undefined
                                ? event.message.thinking.length
                                : streamedThinkingLen + thinkingDelta.length;
                    } else {
                        const content = event.message.content ?? "";
                        const thinking = event.message.thinking ?? "";
                        if (content.length > streamedContentLen) {
                            contentDelta = content.slice(streamedContentLen);
                            streamedContentLen = content.length;
                        }
                        if (thinking.length > streamedThinkingLen) {
                            thinkingDelta = thinking.slice(streamedThinkingLen);
                            streamedThinkingLen = thinking.length;
                        }
                    }

                    if (!contentDelta && !thinkingDelta) {
                        return null;
                    }

                    const delta: AgentChunkDelta = {};
                    if (contentDelta) delta.content = contentDelta;
                    if (thinkingDelta) delta.thinking = thinkingDelta;
                    return { type: "chunk", delta };
                }

                case "history_update":
                    resetStreamTracking();
                    return null;

                case "tool_start":
                    resetStreamTracking();
                    return {
                        type: "tool_start",
                        toolName: event.toolName,
                        ...(event.toolCallId !== undefined ? { toolCallId: event.toolCallId } : {}),
                        ...(event.args !== undefined ? { args: event.args } : {}),
                    };

                case "tool_complete":
                    return {
                        type: "tool_complete",
                        toolName: event.toolName,
                        ...(event.toolCallId !== undefined ? { toolCallId: event.toolCallId } : {}),
                        ...(event.args !== undefined ? { args: event.args } : {}),
                        result: sanitizeToolResultForStream(event.result),
                    };

                case "usage":
                    return {
                        type: "usage",
                        usage: event.usage,
                        durationMs: event.durationMs,
                        ...(event.ttftMs !== undefined ? { ttftMs: event.ttftMs } : {}),
                        ...(event.stopReason !== undefined ? { stopReason: event.stopReason } : {}),
                        model: event.model,
                        provider: event.provider,
                    };

                case "retry":
                    resetStreamTracking();
                    return {
                        type: "retry",
                        attempt: event.attempt,
                        maxRetries: event.maxRetries,
                        error: event.error,
                        delayMs: event.delayMs,
                    };

                case "flag":
                    return {
                        type: "flag",
                        flag: event.flag,
                    };

                case "done":
                    resetStreamTracking();
                    return {
                        type: "done",
                        messageCount: event.messages.length,
                    };

                case "error":
                    resetStreamTracking();
                    return {
                        type: "error",
                        error: event.error,
                        messageCount: event.messages.length,
                    };

                default: {
                    const _exhaustive: never = event;
                    return _exhaustive;
                }
            }
        },
    };
}

/**
 * Formats the terminal `result` NDJSON line for `--stream-json`.
 * Omits `messages`, `turnMessages`, `toolCalls`, and `toolResults` arrays because
 * all assistant chunks and tool calls/results were already streamed incrementally.
 */
export function formatStreamJsonResult(result: HeadlessRunResult): StreamJsonResultEvent {
    return {
        type: "result",
        result: {
            sessionId: result.sessionId,
            status: result.status,
            prompt: result.prompt,
            finalText: result.finalText,
            ...(result.finalThinking !== undefined ? { finalThinking: result.finalThinking } : {}),
            messageCount: result.messages.length,
            turnMessageCount: result.turnMessages.length,
            toolCallCount: result.toolCalls.length,
            toolResultCount: result.toolResults.length,
            confirmations: result.confirmations,
            userQuestions: result.userQuestions,
            classifierVerdicts: result.classifierVerdicts,
            ...(result.usage !== undefined ? { usage: result.usage } : {}),
            ...(result.error !== undefined ? { error: result.error } : {}),
        },
    };
}
