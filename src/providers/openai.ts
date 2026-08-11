import OpenAI from "openai";
import type { AIProvider, ChatMessage, ChatChunk, ModelInfo, ToolDefinition, ProviderConnectionConfig } from "./types.js";
import { CONTEXT_LENGTH } from "../constants/modelContextLength.js";

function mapTools(tools?: ToolDefinition[]): OpenAI.Chat.Completions.ChatCompletionTool[] {
    if (!tools || tools.length === 0) return [];
    return tools.map((t) => ({
        type: "function" as const,
        function: {
            name: t.function.name,
            description: t.function.description,
            parameters: t.function.parameters as any,
        },
    }));
}

function safelyParseJSON(json: string) {
    if (!json) return {};
    try {
        return JSON.parse(json);
    } catch (e) {
        console.warn("Failed to parse tool arguments:", json);
        return {};
    }
}

function mapMessages(messages: ChatMessage[]): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    let pendingToolCallIds: string[] = [];
    let fallbackIdCounter = 0;

    return messages.filter(m => m.role !== "command").map((m) => {
        if (m.role === "tool") {
            if (m.content.startsWith("Agent mode changed to")) {
                return { role: "system" as const, content: `System Notification: ${m.content}` };
            }
            const toolCallId = m.tool_call_id || pendingToolCallIds.shift() || "1";
            return { role: "tool" as const, tool_call_id: toolCallId, content: m.content };
        }
        if (m.role === "assistant" && m.tool_calls) {
            return {
                role: "assistant" as const,
                content: m.content || null,
                tool_calls: m.tool_calls.map((tc) => {
                    const id = tc.id || `call_${fallbackIdCounter++}`;
                    pendingToolCallIds.push(id);
                    return {
                        id: id,
                        type: "function" as const,
                        function: { name: tc.function.name, arguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments) },
                    };
                }),
            };
        }
        return { role: m.role as any, content: m.content };
    });
}

export class OpenAIProvider implements AIProvider {
    name = "openai";
    displayName = "Add another provider (OpenAI compatible)";

    isConfigured(config?: ProviderConnectionConfig): boolean {
        return !!(config?.apiKey || process.env.OPENAI_API_KEY);
    }

    async listModels(config?: ProviderConnectionConfig): Promise<ModelInfo[]> {
        const apiKey = config?.apiKey || process.env.OPENAI_API_KEY || "";
        const baseUrl = config?.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
        const customModelsStr = config?.customModels || process.env.OPENAI_CUSTOM_MODELS || "";
        const client = new OpenAI({ apiKey, baseURL: baseUrl });
        
        try {
            const res = await client.models.list();
            return res.data
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((m) => ({ name: m.id, displayName: m.id }));
        } catch (error) {
            if (customModelsStr) {
                return customModelsStr
                    .split(",")
                    .map((m) => m.trim())
                    .filter(Boolean)
                    .map((m) => ({ name: m, displayName: m }));
            }
            throw error;
        }
    }

    async getModelInfo(model: string, config?: ProviderConnectionConfig): Promise<ModelInfo> {
        const apiKey = config?.apiKey || process.env.OPENAI_API_KEY || "";
        const baseUrl = config?.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
        const client = new OpenAI({ apiKey, baseURL: baseUrl });

        let contextLength: number | undefined = undefined;

        try {
            const res = await client.models.retrieve(model) as any;
            if (res) {
                const possibleKeys = ["context_length", "context_window", "max_context_length", "max_position_embeddings", "max_tokens"];
                for (const key of possibleKeys) {
                    if (res[key] !== undefined && typeof res[key] === "number") {
                        contextLength = res[key];
                        break;
                    }
                }
            }
        } catch (error) {
            // Ignore API retrieve errors and fall back to local model match
        }

        if (contextLength === undefined) {
            contextLength = getClosestModelMatch(model);
        }

        return {
            name: model,
            contextLength,
        };
    }

    async *chat(options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        config?: ProviderConnectionConfig;
        signal?: AbortSignal;
        thinking?: boolean;
        maxTokens?: number;
    }): AsyncIterable<ChatChunk> {
        const apiKey = options.config?.apiKey || process.env.OPENAI_API_KEY || "";
        const baseUrl = options.config?.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
        const client = new OpenAI({ apiKey, baseURL: baseUrl });

        const requestParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
            model: options.model,
            messages: mapMessages(options.messages),
            tools: mapTools(options.tools),
            stream: true,
            // @ts-ignore
            stream_options: { include_usage: true },
        };
        if (options.maxTokens !== undefined) {
            requestParams.max_tokens = options.maxTokens;
        }

        const stream = await client.chat.completions.create(requestParams);

        let currentToolCallIndex = -1;
        let currentToolCallId = "";
        let currentToolCallName = "";
        let currentToolCallArgs = "";
        let toolCallsAccumulated: any[] = [];
        let yieldedToolCalls = false;

        for await (const chunk of stream) {
            const delta = chunk.choices[0]?.delta;
            const result: ChatChunk = {};

            if ((chunk as any).usage) {
                result.usage = (chunk as any).usage;
            }

            if (delta?.content) {
                result.content = delta.content;
            }

            if (delta?.tool_calls) {
                for (const tc of delta.tool_calls) {
                    if (tc.index !== currentToolCallIndex) {
                        if (currentToolCallIndex >= 0) {
                            toolCallsAccumulated.push({
                                id: currentToolCallId || `call_${currentToolCallIndex}`,
                                function: {
                                    name: currentToolCallName,
                                    arguments: safelyParseJSON(currentToolCallArgs),
                                },
                            });
                        }
                        currentToolCallIndex = tc.index;
                        currentToolCallId = tc.id || "";
                        currentToolCallName = tc.function?.name || "";
                        currentToolCallArgs = "";
                    }
                    if (tc.function?.arguments) {
                        currentToolCallArgs += tc.function.arguments;
                    }
                }
            }

            if (chunk.choices[0]?.finish_reason) {
                if (currentToolCallIndex >= 0) {
                    toolCallsAccumulated.push({
                        id: currentToolCallId || `call_${currentToolCallIndex}`,
                        function: {
                            name: currentToolCallName,
                            arguments: safelyParseJSON(currentToolCallArgs),
                        },
                    });
                    currentToolCallIndex = -1;
                }
                if (toolCallsAccumulated.length > 0 && !yieldedToolCalls) {
                    result.tool_calls = toolCallsAccumulated;
                    yieldedToolCalls = true;
                }
            }

            if (result.content || result.tool_calls || result.usage) {
                yield result;
            }
        }

        if (currentToolCallIndex >= 0 && !yieldedToolCalls) {
            toolCallsAccumulated.push({
                id: currentToolCallId || `call_${currentToolCallIndex}`,
                function: {
                    name: currentToolCallName,
                    arguments: safelyParseJSON(currentToolCallArgs),
                },
            });
            currentToolCallIndex = -1;
        }
        if (toolCallsAccumulated.length > 0 && !yieldedToolCalls) {
            yield { tool_calls: toolCallsAccumulated };
        }
    }
}

function normalizeModelName(modelName: string): string {
    if (!modelName) return "";
    return modelName
        .toLowerCase()
        .replace(/[-\/_\s:]/g, "");
}

function getClosestModelMatch(modelName: string): number | undefined {
    if (!modelName) return undefined;
    const normalizedModel = normalizeModelName(modelName);
    if (!normalizedModel) return undefined;

    const keys = Object.keys(CONTEXT_LENGTH) as Array<keyof typeof CONTEXT_LENGTH>;

    // 1. Exact match
    for (const key of keys) {
        if (normalizedModel === normalizeModelName(key)) {
            return CONTEXT_LENGTH[key];
        }
    }

    // 2. Fallback key is a substring of modelName
    let bestKey: keyof typeof CONTEXT_LENGTH | null = null;
    let bestKeyLength = 0;
    for (const key of keys) {
        const normalizedKey = normalizeModelName(key);
        if (normalizedKey && normalizedModel.includes(normalizedKey)) {
            if (normalizedKey.length > bestKeyLength) {
                bestKey = key;
                bestKeyLength = normalizedKey.length;
            }
        }
    }
    if (bestKey) {
        return CONTEXT_LENGTH[bestKey];
    }

    // 3. modelName is a substring of fallback key
    for (const key of keys) {
        const normalizedKey = normalizeModelName(key);
        if (normalizedKey && normalizedKey.includes(normalizedModel)) {
            if (bestKey === null || normalizedKey.length < bestKeyLength) {
                bestKey = key;
                bestKeyLength = normalizedKey.length;
            }
        }
    }
    if (bestKey) {
        return CONTEXT_LENGTH[bestKey];
    }

    return undefined;
}
