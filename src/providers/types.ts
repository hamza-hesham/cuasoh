import type { AgentMode } from "../agents/modes.js";

export interface ToolCall {
    id?: string;
    type?: string;
    function: { name: string; arguments: any };
}

export interface ChatMessage {
    role: "system" | "user" | "assistant" | "tool" | "command";
    content: string;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
    thinking?: string
    metadata?: {
        time?: string;
        model?: string;
        duration?: number;
        agentMode?: AgentMode;
        /** On user messages: the mode info appended to the message when sent to the model. */
        modeContext?: { mode: AgentMode; full: boolean };
        isAsciiArt?: boolean;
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
            exitCode?: number | undefined;
            truncated?: boolean | undefined;
            originalLength?: number | undefined;
            spillPath?: string | undefined;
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

export interface ChatChunk {
    stopReason?: string;
    content?: string;
    tool_calls?: ToolCall[];
    thinking?: string;
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        cached_tokens?: number;
    };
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
}

export interface ModelInfo {
    name: string;
    displayName?: string;
    contextLength?: number | undefined;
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
}

export type ToolChoice = 'auto' | 'none' | 'required';

export interface AIProvider {
    name: string;
    displayName: string;
    isConfigured(config?: ProviderConnectionConfig): boolean;
    listModels(config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]>;
    getModelInfo?(model: string, config?: ProviderConnectionConfig): Promise<ModelInfo>;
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
