import OpenAI from "openai";
import type { AIProvider, ChatMessage, ChatChunk, ModelInfo, ToolDefinition, ProviderConnectionConfig } from "./types.js";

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

function mapMessages(messages: ChatMessage[]): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    return messages.filter(m => m.role !== "command").map((m) => {
        if (m.role === "tool") {
            if (m.content.startsWith("Agent mode changed to")) {
                return { role: "system" as const, content: `System Notification: ${m.content}` };
            }
            return { role: "tool" as const, tool_call_id: "1", content: m.content };
        }
        if (m.role === "assistant" && m.tool_calls) {
            return {
                role: "assistant" as const,
                content: m.content || null,
                tool_calls: m.tool_calls.map((tc, i) => ({
                    id: `call_${i}`,
                    type: "function" as const,
                    function: { name: tc.function.name, arguments: JSON.stringify(tc.function.arguments) },
                })),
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

    async *chat(options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        config?: ProviderConnectionConfig;
    }): AsyncIterable<ChatChunk> {
        const apiKey = options.config?.apiKey || process.env.OPENAI_API_KEY || "";
        const baseUrl = options.config?.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
        const client = new OpenAI({ apiKey, baseURL: baseUrl });

        const stream = await client.chat.completions.create({
            model: options.model,
            messages: mapMessages(options.messages),
            tools: mapTools(options.tools),
            stream: true,
            // @ts-ignore
            stream_options: { include_usage: true },
        });

        let currentToolCallIndex = -1;
        let currentToolCallName = "";
        let currentToolCallArgs = "";
        let toolCallsAccumulated: any[] = [];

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
                                function: {
                                    name: currentToolCallName,
                                    arguments: JSON.parse(currentToolCallArgs || "{}"),
                                },
                            });
                        }
                        currentToolCallIndex = tc.index;
                        currentToolCallName = tc.function?.name || "";
                        currentToolCallArgs = "";
                    }
                    if (tc.function?.arguments) {
                        currentToolCallArgs += tc.function.arguments;
                    }
                }
            }

            if (chunk.choices[0]?.finish_reason === "tool_calls") {
                if (currentToolCallIndex >= 0) {
                    toolCallsAccumulated.push({
                        function: {
                            name: currentToolCallName,
                            arguments: JSON.parse(currentToolCallArgs || "{}"),
                        },
                    });
                }
                result.tool_calls = toolCallsAccumulated;
            }

            if (result.content || result.tool_calls || result.usage) {
                yield result;
            }
        }
    }
}
