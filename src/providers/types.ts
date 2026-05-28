export interface ToolCall {
    id?: string;
    function: { name: string; arguments: any };
}

export interface ChatMessage {
    role: "system" | "user" | "assistant" | "tool" | "command";
    content: string;
    tool_calls?: ToolCall[];
    metadata?: {
        time?: string;
        model?: string;
        duration?: number;
        agentMode?: "plan" | "build";
    };
}

export interface ToolDefinition {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, { type: string; description: string }>;
            required?: string[];
        };
    };
}

export interface ChatChunk {
    content?: string;
    tool_calls?: ToolCall[];
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
    };
}

export interface ChatStreamResponse {
    stream: AsyncIterable<ChatChunk>;
}

export interface ModelInfo {
    name: string;
    displayName?: string;
    contextLength?: number | undefined;
}

export interface ProviderConnectionConfig {
    apiKey?: string;
    baseUrl?: string;
    customModels?: string;
}

export interface AIProvider {
    name: string;
    displayName: string;
    isConfigured(config?: ProviderConnectionConfig): boolean;
    listModels(config?: ProviderConnectionConfig): Promise<ModelInfo[]>;
    getModelInfo?(model: string, config?: ProviderConnectionConfig): Promise<ModelInfo>;
    chat(options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        config?: ProviderConnectionConfig;
        signal?: AbortSignal;
    }): AsyncIterable<ChatChunk>;
}
