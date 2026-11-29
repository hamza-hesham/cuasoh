import { GoogleGenAI } from "@google/genai";
import * as path from "path";
import type { AIProvider, ChatMessage, ChatChunk, ModelInfo, ToolDefinition, ToolChoice, ProviderConnectionConfig, ResponseFormat, ListModelsOptions } from "./types.js";
import { filterModelsByPurpose } from "../helpers/modelTypes.js";

const GEMINI_MODELS: ModelInfo[] = [
    { name: "gemini-2.5-flash", displayName: "Gemini 2.5 Flash", modelType: "chat" },
    { name: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", modelType: "chat" },
    { name: "gemini-2.0-flash", displayName: "Gemini 2.0 Flash", modelType: "chat" },
    { name: "gemini-2.0-flash-lite", displayName: "Gemini 2.0 Flash Lite", modelType: "chat" },
];

function makeUniqueDisplayName(filePath: string, seen: Set<string>): string {
    const base = path.basename(filePath);
    if (!seen.has(base)) {
        seen.add(base);
        return base;
    }
    const ext = path.extname(base);
    const stem = ext ? base.slice(0, -ext.length) : base;
    let counter = 2;
    let candidate = `${stem}_${counter}${ext}`;
    while (seen.has(candidate)) {
        counter++;
        candidate = `${stem}_${counter}${ext}`;
    }
    seen.add(candidate);
    return candidate;
}

export function mapMessages(messages: ChatMessage[]): any[] {
    const result: any[] = [];
    const seenDisplayNames = new Set<string>();
    for (const m of messages.filter(m => m.role !== "command")) {
        if (m.role !== "tool") {
            seenDisplayNames.clear();
        }
        let mapped: any;
        if (m.role === "system") {
            mapped = { role: "system", parts: [{ text: m.content }] };
        } else if (m.role === "user") {
            const parts: any[] = [];
            if (m.content || !m.images?.length) {
                parts.push({ text: m.content });
            }
            if (m.images && m.images.length > 0) {
                for (const img of m.images) {
                    parts.push({
                        inlineData: {
                            mimeType: img.mediaType,
                            data: img.data,
                        },
                    });
                }
            }
            mapped = { role: "user", parts };
        } else if (m.role === "assistant") {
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
            mapped = { role: "model", parts };
        } else if (m.role === "tool") {
            let functionName = m.metadata?.tool?.name || "tool_result";
            let functionResponse: any;
            try {
                const parsed = JSON.parse(m.content);
                if (parsed && typeof parsed === "object") {
                    functionName = parsed.name || functionName;
                    functionResponse = parsed.response !== undefined ? parsed.response : m.content;
                } else {
                    functionResponse = m.content;
                }
            } catch {
                functionResponse = m.content;
            }
            const fnResponse: any = {
                name: functionName,
                response: { name: functionName, content: functionResponse },
            };
            if (m.images && m.images.length > 0) {
                fnResponse.parts = m.images.map((img) => ({
                    inlineData: {
                        mimeType: img.mediaType,
                        data: img.data,
                        ...(img.filePath ? { displayName: makeUniqueDisplayName(img.filePath, seenDisplayNames) } : {}),
                    },
                }));
            }
            mapped = {
                role: "function",
                parts: [{
                    functionResponse: fnResponse,
                }],
            };
        } else {
            mapped = { role: m.role, parts: [{ text: m.content }] };
        }

        if (
            (mapped.role === "user" || mapped.role === "function") &&
            result.length > 0 &&
            result[result.length - 1].role === mapped.role
        ) {
            result[result.length - 1].parts.push(...mapped.parts);
        } else {
            result.push(mapped);
        }
    }
    return result;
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

    async listModels(_config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]> {
        return filterModelsByPurpose(GEMINI_MODELS, options?.purpose);
    }

    async *chat(options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        toolChoice?: ToolChoice;
        config?: ProviderConnectionConfig;
        signal?: AbortSignal;
        thinking?: boolean;
        maxTokens?: number;
        responseFormat?: ResponseFormat;
    }): AsyncIterable<ChatChunk> {
        const apiKey = options.config?.apiKey || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || "";
        const ai = new GoogleGenAI({ apiKey });

        const contents = mapMessages(options.messages);
        const config: any = {};
        if (options.tools && options.tools.length > 0) {
            config.tools = mapTools(options.tools);
            if (options.toolChoice === "none") {
                config.toolConfig = { functionCallingConfig: { mode: "NONE" } };
            } else if (options.toolChoice === "auto") {
                config.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
            } else if (options.toolChoice === "required") {
                config.toolConfig = { functionCallingConfig: { mode: "ANY" } };
            }
        }
        if (options.maxTokens !== undefined) {
            config.maxOutputTokens = options.maxTokens;
        }
        if (options.responseFormat?.type === "json_object") {
            config.responseMimeType = "application/json";
        }
        if (options.signal) {
            config.abortSignal = options.signal;
        }

        const stream = await ai.models.generateContentStream({
            model: options.model,
            contents,
            config,
        });

        for await (const chunk of stream) {
            if (options.signal?.aborted) break;
            const result: ChatChunk = {};
            const finishReason = chunk.candidates?.[0]?.finishReason;
            if (typeof finishReason === "string") {
                result.stopReason = finishReason === "STOP" ? "end_turn" : finishReason;
            }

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
                const promptTokens = u.promptTokenCount ?? 0;
                const candidatesTokens = u.candidatesTokenCount ?? 0;
                const thoughtsTokens = u.thoughtsTokenCount ?? 0;
                const totalTokens = u.totalTokenCount ?? (promptTokens + candidatesTokens + thoughtsTokens);
                const completionTokens =
                    thoughtsTokens > 0 &&
                    (u.totalTokenCount === undefined || promptTokens + candidatesTokens < u.totalTokenCount)
                        ? candidatesTokens + thoughtsTokens
                        : candidatesTokens;
                result.usage = {
                    prompt_tokens: promptTokens,
                    completion_tokens: completionTokens,
                    total_tokens: totalTokens,
                    cached_tokens: u.cachedContentTokenCount ?? 0,
                    ...(thoughtsTokens > 0 ? { reasoning_tokens: thoughtsTokens } : {}),
                };
            }

            if (result.content || result.tool_calls || result.usage || result.stopReason !== undefined) {
                yield result;
            }
        }
    }
}
