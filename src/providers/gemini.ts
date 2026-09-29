import { GoogleGenAI } from "@google/genai";
import type { AIProvider, ChatMessage, ChatChunk, ModelInfo, ToolDefinition, ProviderConnectionConfig } from "./types.js";

const GEMINI_MODELS: ModelInfo[] = [
    { name: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash" },
    { name: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
    { name: "gemini-2.0-flash", displayName: "Gemini 2.0 Flash" },
    { name: "gemini-2.0-flash-lite", displayName: "Gemini 2.0 Flash Lite" },
];

function mapMessages(messages: ChatMessage[]): any[] {
    return messages.filter(m => m.role !== "command").map((m) => {
        if (m.role === "system") {
            return { role: "system", parts: [{ text: m.content }] };
        }
        if (m.role === "user") {
            return { role: "user", parts: [{ text: m.content }] };
        }
        if (m.role === "assistant") {
            const parts: any[] = [];
            if (m.content) {
                parts.push({ text: m.content });
            }
            if (m.tool_calls) {
                for (const tc of m.tool_calls) {
                    parts.push({
                        functionCall: {
                            name: tc.function.name,
                            args: tc.function.arguments,
                        },
                    });
                }
            }
            return { role: "model", parts };
        }
        if (m.role === "tool") {
            if (m.content.startsWith("Agent mode changed to")) {
                return { role: "user", parts: [{ text: `[System Notification]: ${m.content}` }] };
            }
            let functionName = "tool_result";
            let functionResponse: any;
            try {
                const parsed = JSON.parse(m.content);
                functionName = parsed.name || "tool_result";
                functionResponse = parsed.response !== undefined ? parsed.response : m.content;
            } catch {
                functionResponse = m.content;
            }
            return {
                role: "function",
                parts: [{
                    functionResponse: {
                        name: functionName,
                        response: { name: functionName, content: functionResponse },
                    },
                }],
            };
        }
        return { role: m.role, parts: [{ text: m.content }] };
    });
}

function mapTools(tools?: ToolDefinition[]): any[] {
    if (!tools || tools.length === 0) return [];
    return [{
        functionDeclarations: tools.map((t) => ({
            name: t.function.name,
            description: t.function.description,
            parameters: t.function.parameters as any,
        })),
    }];
}

export class GeminiProvider implements AIProvider {
    name = "gemini";
    displayName = "Gemini";

    isConfigured(config?: ProviderConnectionConfig): boolean {
        return !!(config?.apiKey || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY);
    }

    async listModels(_config?: ProviderConnectionConfig): Promise<ModelInfo[]> {
        return GEMINI_MODELS;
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
        const apiKey = options.config?.apiKey || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || "";
        const ai = new GoogleGenAI({ apiKey });

        const contents = mapMessages(options.messages);
        const config: any = {};
        if (options.tools && options.tools.length > 0) {
            config.tools = mapTools(options.tools);
        }
        if (options.maxTokens !== undefined) {
            config.maxOutputTokens = options.maxTokens;
        }

        const stream = await ai.models.generateContentStream({
            model: options.model,
            contents,
            config,
        });

        for await (const chunk of stream) {
            const result: ChatChunk = {};

            const text = chunk.text;
            if (text) {
                result.content = text;
            }

            const functionCalls = chunk.functionCalls;
            if (functionCalls && functionCalls.length > 0) {
                result.tool_calls = functionCalls.map((fc: any) => ({
                    function: {
                        name: fc.name,
                        arguments: fc.args || {},
                    },
                }));
            }

            if ((chunk as any).usageMetadata) {
                const u = (chunk as any).usageMetadata;
                result.usage = {
                    prompt_tokens: u.promptTokenCount ?? 0,
                    completion_tokens: u.candidatesTokenCount ?? 0,
                    total_tokens: u.totalTokenCount ?? ((u.promptTokenCount ?? 0) + (u.candidatesTokenCount ?? 0)),
                    cached_tokens: u.cachedContentTokenCount ?? 0,
                };
            }

            if (result.content || result.tool_calls || result.usage) {
                yield result;
            }
        }
    }
}
