import type { AgentMode } from "../core/modes.js";

export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export interface ImageAttachment {
    /** Standard IANA media type supported across vision providers. */
    mediaType: ImageMediaType;
    /** Base64-encoded image bytes (without data URI prefix). */
    data: string;
    /** Original file path, if read from disk. */
    filePath?: string | undefined;
    /** Raw file size in bytes. */
    byteLength?: number | undefined;
    /** Image width in pixels, when detectable from headers. */
    width?: number | undefined;
    /** Image height in pixels, when detectable from headers. */
    height?: number | undefined;
}

export interface ToolCall {
    id?: string;
    type?: string;
    function: { name: string; arguments: any };
}

export type OutOfBandReasoningField = "reasoning_content" | "reasoning" | "thought" | (string & {});

export type ReasoningField = OutOfBandReasoningField | "think_tag";

export interface ReasoningDetail {
    type: string;
    id?: string | null | undefined;
    index?: number | undefined;
    format?: string | undefined;
    text?: string | undefined;
    summary?: string | undefined;
    data?: string | undefined;
    signature?: string | undefined;
    [key: string]: unknown;
}

export interface ChatMessage {
    role: "system" | "user" | "assistant" | "tool" | "command";
    content: string;
    /** Optional image attachments (e.g. returned by read_file on an image). */
    images?: ImageAttachment[] | undefined;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
    thinking?: string;
    metadata?: {
        time?: string;
        model?: string;
        duration?: number;
        agentMode?: AgentMode;
        /** On user messages: the mode info appended to the message when sent to the model. */
        modeContext?: { mode: AgentMode; full: boolean };
        isAsciiArt?: boolean;
        reasoningField?: ReasoningField | undefined;
        reasoningDetails?: ReasoningDetail[] | undefined;
        /** Normalized stop reason reported by the provider for this assistant message. */
        stopReason?: string | undefined;
        /** True when this assistant response stopped due to hitting the output token limit. */
        truncated?: boolean | undefined;
        /** Semantic severity and optional source label for role: "command" system messages. */
        commandType?: "info" | "success" | "warning" | "error";
        commandLabel?: string;
        /** Present on role: "tool" messages — structured tool execution data */
        tool?: {
            name: string;
            status: "success" | "error" | "denied";
            durationMs?: number | undefined;
            guardVerdict?: {
                action: string;
                reason?: string | undefined;
                tier?: "static" | "system_one" | "llm" | "skip-permission" | undefined;
                category?: string | undefined;
                probability?: number | undefined;
            } | undefined;
            classifierTier?: "static" | "system_one" | "llm" | "skip-permission" | undefined;
            classifierCategory?: string | undefined;
            filesModified?: string[] | undefined;
            filesRead?: string[] | undefined;
            bytesWritten?: number | undefined;
            bytesRead?: number | undefined;
            editsApplied?: number | undefined;
            linesAdded?: number | undefined;
            linesRemoved?: number | undefined;
            isImage?: boolean | undefined;
            imageMediaType?: ImageMediaType | undefined;
            imageWidth?: number | undefined;
            imageHeight?: number | undefined;
            exitCode?: number | undefined;
            truncated?: boolean | undefined;
            originalLength?: number | undefined;
            spillPath?: string | undefined;
            askUser?: {
                questions: Array<{
                    id: string;
                    header: string;
                    question: string;
                    options?: Array<{ label: string; description?: string | undefined }> | undefined;
                    multiSelect?: boolean | undefined;
                    placeholder?: string | undefined;
                }>;
                answers: Array<{
                    questionId: string;
                    selected: string[];
                    customText?: string | undefined;
                }>;
                cancelled: boolean;
            } | undefined;
            [key: string]: unknown;
        };
    };
}

export interface ToolDefinition {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, any>;
            required?: string[];
        };
    };
}

export interface TokenUsage {
    /** Total input/prompt tokens (uncached + cache_read + cache_write). */
    prompt_tokens: number;
    /** Total completion/output tokens (including reasoning tokens when provider reports them). */
    completion_tokens: number;
    total_tokens: number;
    /** Prompt tokens served from cache (cache read). */
    cached_tokens?: number | undefined;
    /** Prompt tokens written into cache (e.g. Anthropic cache_creation_input_tokens). */
    cache_write_tokens?: number | undefined;
    /** Output tokens spent on reasoning/thinking (OpenAI reasoning_tokens / Gemini thoughtsTokenCount). */
    reasoning_tokens?: number | undefined;
    /** Authoritative USD cost reported directly by provider/gateway (e.g. OpenRouter, System One). */
    provider_cost_usd?: number | undefined;
}

export interface ChatChunk {
    stopReason?: string;
    content?: string;
    tool_calls?: ToolCall[];
    thinking?: string;
    reasoningField?: ReasoningField | undefined;
    reasoningDetails?: ReasoningDetail[] | undefined;
    usage?: TokenUsage | undefined;
}

import type { ReasoningEffortLevel } from "../constants/models.js";

export type { ReasoningEffortLevel };

export interface ResponseFormat {
    type: "json_object" | "text";
}

export interface ChatStreamResponse {
    stream: AsyncIterable<ChatChunk>;
}

export type ModelType =
    | "chat"
    | "decision"
    | "embedding"
    | "image"
    | "video"
    | "audio"
    | "rerank"
    | "other";

export type ModelPurpose = "chat" | "decision" | "all";

export interface ListModelsOptions {
    /** Optional filter hint for callers ('chat', 'decision', or 'all'). */
    purpose?: ModelPurpose;
    /** Optional abort signal for cancelling slow model listing requests. */
    signal?: AbortSignal | undefined;
}

export interface ModelInfo {
    name: string;
    displayName?: string;
    provider?: string | undefined;
    providerDisplayName?: string | undefined;
    contextLength?: number | undefined;
    contextLengthSource?: 'provider' | 'catalog' | undefined;
    maxOutputTokens?: number | undefined;
    maxOutputTokensSource?: 'provider' | 'catalog' | undefined;
    supportedReasoningEfforts?: string[] | undefined;
    defaultReasoningEffort?: string | undefined;
    thinkingSupported?: boolean | undefined;
    modelType?: ModelType | undefined;
    outputModalities?: string[] | undefined;
}

export interface ProviderConnectionConfig {
    apiKey?: string;
    baseUrl?: string;
    customModels?: string;
    defaultHeaders?: Record<string, string>;
    /** Optional per-provider output token limit override. */
    maxTokens?: number;
}

export type ToolChoice = 'auto' | 'none' | 'required';

export interface AIProvider {
    name: string;
    displayName: string;
    isConfigured(config?: ProviderConnectionConfig): boolean;
    listModels(config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]>;
    getModelInfo?(model: string, config?: ProviderConnectionConfig, signal?: AbortSignal): Promise<ModelInfo>;
    chat(options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        toolChoice?: ToolChoice;
        config?: ProviderConnectionConfig;
        signal?: AbortSignal;
        thinking?: boolean;
        reasoningEffort?: ReasoningEffortLevel;
        maxTokens?: number;
        responseFormat?: ResponseFormat;
    }): AsyncIterable<ChatChunk>;
}
