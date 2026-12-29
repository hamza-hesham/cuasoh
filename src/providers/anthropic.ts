import Anthropic from "@anthropic-ai/sdk";
import type { AIProvider, ChatMessage, ChatChunk, ImageAttachment, ModelInfo, ToolDefinition, ToolChoice, ProviderConnectionConfig, ResponseFormat, ListModelsOptions } from "./types.js";
import { filterModelsByPurpose } from "../helpers/modelTypes.js";

const ANTHROPIC_MODELS: ModelInfo[] = [
    { name: "claude-sonnet-4-20250514", displayName: "Claude Sonnet 4", modelType: "chat" },
    { name: "claude-opus-4-20250514", displayName: "Claude Opus 4", modelType: "chat" },
    { name: "claude-3-5-sonnet-latest", displayName: "Claude 3.5 Sonnet", modelType: "chat" },
    { name: "claude-3-5-haiku-latest", displayName: "Claude 3.5 Haiku", modelType: "chat" },
];

function buildImageBlocks(images: ImageAttachment[]): Anthropic.ImageBlockParam[] {
    return images.map((img) => ({
        type: "image" as const,
        source: {
            type: "base64" as const,
            media_type: img.mediaType,
            data: img.data,
        },
    }));
}

export function mapMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
    const filtered = messages.filter((m) => m.role !== "system" && m.role !== "command");
    const result: Anthropic.MessageParam[] = [];
    const pendingToolCallIds: string[] = [];
    let fallbackIdCounter = 0;

    for (const m of filtered) {
        let param: Anthropic.MessageParam;
        if (m.role === "user") {
            if (m.images && m.images.length > 0) {
                const content: Anthropic.ContentBlockParam[] = [];
                if (m.content) {
                    content.push({ type: "text", text: m.content });
                }
                content.push(...buildImageBlocks(m.images));
                param = { role: "user", content };
            } else {
                param = { role: "user", content: m.content };
            }
        } else if (m.role === "assistant") {
            if (m.tool_calls && m.tool_calls.length > 0) {
                const content: Anthropic.ContentBlockParam[] = [];
                if (m.content) {
                    content.push({ type: "text", text: m.content });
                }
                for (const tc of m.tool_calls) {
                    const id = tc.id || `call_${tc.function.name}_${fallbackIdCounter++}`;
                    pendingToolCallIds.push(id);
                    content.push({
                        type: "tool_use",
                        id,
                        name: tc.function.name,
                        input: tc.function.arguments,
                    });
                }
                param = { role: "assistant", content };
            } else {
                param = { role: "assistant", content: m.content };
            }
        } else if (m.role === "tool") {
            let toolName = m.metadata?.tool?.name || "tool_result";
            let toolContent: string = m.content;
            try {
                const parsed = JSON.parse(m.content);
                if (parsed && typeof parsed === "object") {
                    toolName = parsed.name || toolName;
                    if (parsed.response !== undefined) {
                        toolContent = typeof parsed.response === "string"
                            ? parsed.response
                            : JSON.stringify(parsed.response);
                    }
                }
            } catch {
                // use as-is
            }
            const toolUseId = m.tool_call_id || pendingToolCallIds.shift() || `call_${toolName}`;
            let blockContent: string | Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> = toolContent;
            if (m.images && m.images.length > 0) {
                const blocks: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> = [];
                if (toolContent) {
                    blocks.push({ type: "text", text: toolContent });
                }
                blocks.push(...buildImageBlocks(m.images));
                blockContent = blocks;
            }
            param = {
                role: "user",
                content: [
                    {
                        type: "tool_result",
                        tool_use_id: toolUseId,
                        content: blockContent,
                    },
                ],
            };
        } else {
            param = { role: "user" as const, content: m.content };
        }

        if (param.role === "user" && result.length > 0 && result[result.length - 1]!.role === "user") {
            const prev = result[result.length - 1]!;
            const prevContent = typeof prev.content === "string"
                ? [{ type: "text" as const, text: prev.content }]
                : [...prev.content];
            const newContent = typeof param.content === "string"
                ? [{ type: "text" as const, text: param.content }]
                : [...param.content];
            prev.content = [...prevContent, ...newContent];
        } else {
            result.push(param);
        }
    }
    return result;
}

function mapTools(tools?: ToolDefinition[]): Anthropic.Tool[] {
    if (!tools || tools.length === 0) return [];
    return tools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters as any,
    }));
}

export class AnthropicProvider implements AIProvider {
    name = "anthropic";
    displayName = "Anthropic";

    isConfigured(config?: ProviderConnectionConfig): boolean {
        return !!(config?.apiKey || process.env.ANTHROPIC_API_KEY);
    }

    async listModels(_config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]> {
        return filterModelsByPurpose(ANTHROPIC_MODELS, options?.purpose);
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
        const apiKey = options.config?.apiKey || process.env.ANTHROPIC_API_KEY || "";
        const client = new Anthropic({ apiKey, maxRetries: 0 });

        const systemMessage = options.messages.find((m) => m.role === "system");

        const params: any = {
            model: options.model,
            messages: mapMessages(options.messages),
            max_tokens: options.maxTokens ?? 4096,
            stream: true,
        };
        const mappedTools = mapTools(options.tools);
        if (mappedTools.length > 0) {
            params.tools = mappedTools;
            if (options.toolChoice === "none") {
                params.tool_choice = { type: "none" };
            } else if (options.toolChoice === "auto") {
                params.tool_choice = { type: "auto" };
            } else if (options.toolChoice === "required") {
                params.tool_choice = { type: "any" };
            }
        }
        if (systemMessage?.content) {
            params.system = systemMessage.content;
        }

        const stream = (options.signal
            ? await client.messages.create(params, { signal: options.signal })
            : await client.messages.create(params)) as any;

        let currentToolId = "";
        let currentToolName = "";
        let currentToolInput = "";
        let toolCallsAccumulated: any[] = [];
        let uncachedInputTokens = 0;
        let promptTokens = 0;
        let completionTokens = 0;
        let cachedTokens = 0;
        let cacheWriteTokens = 0;
        let hasUsage = false;

        for await (const event of stream) {
            if (options.signal?.aborted) break;
            const result: ChatChunk = {};

            if (event.type === "message_start" && event.message?.usage) {
                const u = event.message.usage;
                const cacheRead = u.cache_read_input_tokens ?? 0;
                const cacheWrite = u.cache_creation_input_tokens ?? 0;
                const uncachedInput = u.input_tokens ?? 0;
                uncachedInputTokens = uncachedInput;
                cachedTokens = cacheRead;
                cacheWriteTokens = cacheWrite;
                promptTokens = uncachedInput + cacheRead + cacheWrite;
                completionTokens = u.output_tokens ?? 0;
                hasUsage = true;
            }

            if (event.type === "message_delta" && typeof event.delta?.stop_reason === "string") {
                result.stopReason = event.delta.stop_reason;
            }

            if (event.type === "message_delta" && event.usage) {
                if (typeof event.usage.output_tokens === "number") {
                    completionTokens = event.usage.output_tokens;
                    hasUsage = true;
                }
                if (
                    typeof event.usage.input_tokens === "number" ||
                    typeof event.usage.cache_read_input_tokens === "number" ||
                    typeof event.usage.cache_creation_input_tokens === "number"
                ) {
                    if (typeof event.usage.input_tokens === "number") {
                        uncachedInputTokens = event.usage.input_tokens;
                    }
                    if (typeof event.usage.cache_read_input_tokens === "number") {
                        cachedTokens = event.usage.cache_read_input_tokens;
                    }
                    if (typeof event.usage.cache_creation_input_tokens === "number") {
                        cacheWriteTokens = event.usage.cache_creation_input_tokens;
                    }
                    promptTokens = uncachedInputTokens + cachedTokens + cacheWriteTokens;
                    hasUsage = true;
                }
            }

            if (event.type === "content_block_delta") {
                if (event.delta.type === "text_delta") {
                    result.content = event.delta.text;
                }
                if (event.delta.type === "input_json_delta") {
                    currentToolInput += event.delta.partial_json;
                }
            }

            if (event.type === "content_block_start") {
                if (event.content_block?.type === "tool_use") {
                    currentToolId = event.content_block.id || "";
                    currentToolName = event.content_block.name;
                    currentToolInput = "";
                }
            }

            if (event.type === "content_block_stop") {
                if (currentToolName) {
                    let parsedArgs: any = {};
                    try {
                        parsedArgs = currentToolInput ? JSON.parse(currentToolInput) : {};
                    } catch {
                        parsedArgs = {};
                    }
                    toolCallsAccumulated.push({
                        ...(currentToolId ? { id: currentToolId } : {}),
                        function: {
                            name: currentToolName,
                            arguments: parsedArgs,
                        },
                    });
                    currentToolId = "";
                    currentToolName = "";
                    currentToolInput = "";
                }
            }

            if (event.type === "message_stop") {
                if (toolCallsAccumulated.length > 0) {
                    result.tool_calls = toolCallsAccumulated;
                }
                if (hasUsage) {
                    result.usage = {
                        prompt_tokens: promptTokens,
                        completion_tokens: completionTokens,
                        total_tokens: promptTokens + completionTokens,
                        cached_tokens: cachedTokens,
                        ...(cacheWriteTokens > 0 ? { cache_write_tokens: cacheWriteTokens } : {}),
                    };
                }
            }

            if (result.content || result.tool_calls || result.usage || result.stopReason !== undefined) {
                yield result;
            }
        }
    }
}
