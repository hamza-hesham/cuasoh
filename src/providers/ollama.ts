import { Ollama } from "ollama";
import type { Config as OllamaConfig } from "ollama";
import type { AIProvider, ChatMessage, ChatChunk, ImageAttachment, ModelInfo, ToolDefinition, ToolChoice, ProviderConnectionConfig, ResponseFormat, ListModelsOptions } from "./types.js";
import { filterModelsByPurpose, inferModelType } from "../helpers/modelTypes.js";
import { getRegistryProviderModelType } from "../helpers/providerRegistry.js";
import { resolveMaxTokens, resolveModelMaxOutputTokens } from "../helpers/models.js";
import { normalizeStopReason } from "./stopReason.js";

export const DEFAULT_OLLAMA_FALLBACK_MAX_TOKENS = 16384;

function mapTools(tools?: ToolDefinition[]) {
    if (!tools || tools.length === 0) return undefined;
    return tools.map((t) => ({
        type: "function" as const,
        function: {
            name: t.function.name,
            description: t.function.description,
            parameters: t.function.parameters,
        },
    }));
}

function buildPendingImagesPrefix(images: ImageAttachment[]): string {
    const labels = images
        .filter((img) => img.filePath)
        .map((img) => `[Image: ${img.filePath}]`)
        .join("\n");
    return labels
        ? `Attached image(s) from the preceding tool result:\n${labels}`
        : "Attached image(s) from the preceding tool result:";
}

export function mapMessages(
    messages: ChatMessage[],
    options?: { preserveReasoning?: boolean }
) {
    let pendingToolImages: ImageAttachment[] = [];
    const result: Array<{
        role: string;
        content: string;
        thinking?: string;
        tool_calls?: ChatMessage["tool_calls"];
        tool_name?: string;
        images?: string[];
    }> = [];

    const filtered = messages.filter((m) => m.role !== "command");
    const preserveReasoning = options?.preserveReasoning !== false;

    const flushPendingToolImagesAsUser = () => {
        if (pendingToolImages.length === 0) return;
        result.push({
            role: "user",
            content: buildPendingImagesPrefix(pendingToolImages),
            images: pendingToolImages.map((img) => img.data),
        });
        pendingToolImages = [];
    };

    for (const m of filtered) {
        if (m.role === "tool") {
            result.push({
                role: "tool",
                content: m.content,
                ...(m.metadata?.tool?.name ? { tool_name: m.metadata.tool.name } : {}),
            });
            if (m.images && m.images.length > 0) {
                pendingToolImages.push(...m.images);
            }
            continue;
        }

        if (m.role === "user") {
            const hasPending = pendingToolImages.length > 0;
            const hasOwnImages = !!(m.images && m.images.length > 0);
            if (hasPending || hasOwnImages) {
                let content = m.content;
                const images: string[] = [];

                if (hasPending) {
                    const prefix = buildPendingImagesPrefix(pendingToolImages);
                    content = m.content ? `${prefix}\n\n${m.content}` : prefix;
                    images.push(...pendingToolImages.map((img) => img.data));
                    pendingToolImages = [];
                }

                if (hasOwnImages) {
                    images.push(...m.images!.map((img) => img.data));
                }

                result.push({
                    role: "user",
                    content,
                    images,
                });
            } else {
                result.push({
                    role: "user",
                    content: m.content,
                });
            }
            continue;
        }

        flushPendingToolImagesAsUser();

        result.push({
            role: m.role,
            content: m.content,
            ...(preserveReasoning && m.role === "assistant" && m.thinking
                ? { thinking: m.thinking }
                : {}),
            ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
        });
    }

    flushPendingToolImagesAsUser();

    return result;
}

function createOllamaConfig(config?: ProviderConnectionConfig, signal?: AbortSignal): Partial<OllamaConfig> {
    const ollamaConfig: Partial<OllamaConfig> = {};

    if (config?.baseUrl) {
        ollamaConfig.host = config.baseUrl;
    }

    const apiKey = config?.apiKey || process.env.OLLAMA_API_KEY;
    if (apiKey) {
        ollamaConfig.headers = {
            Authorization: `Bearer ${apiKey}`,
        };
    }

    ollamaConfig.fetch = async (input, init) => {
        const combinedSignal =
            init?.signal && signal
                ? AbortSignal.any([init.signal, signal])
                : (init?.signal ?? signal);
        const response = await fetch(
            input,
            combinedSignal ? { ...init, signal: combinedSignal } : init,
        );
        if (response.ok) {
            return response;
        }
        let message = `Error ${response.status}: ${response.statusText}`;
        if (response.headers.get("content-type")?.includes("application/json")) {
            try {
                const errorData = await response.json() as { error?: unknown } | null;
                if (typeof errorData?.error === "string" && errorData.error) {
                    message = errorData.error;
                }
            } catch {
                // Keep HTTP status fallback
            }
        } else {
            try {
                const textResponse = await response.text();
                if (textResponse) {
                    message = textResponse;
                }
            } catch {
                // Keep HTTP status fallback
            }
        }
        throw Object.assign(new Error(message), {
            name: "ResponseError",
            status: response.status,
            status_code: response.status,
        });
    };

    return ollamaConfig;
}

export class OllamaProvider implements AIProvider {
    name = "ollama";
    displayName = "Ollama";

    isConfigured(_config?: ProviderConnectionConfig): boolean {
        return true;
    }

    async listModels(config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]> {
        const ollama = new Ollama(createOllamaConfig(config, options?.signal));
        const res = await ollama.list();
        const mapped: ModelInfo[] = res.models.map((m: any) => {
            const { modelType: inferredType, outputModalities } = inferModelType(m);
            const registryType = getRegistryProviderModelType("ollama", m.name);
            const modelType = inferredType === "decision" || registryType === "decision"
                ? "decision"
                : (inferredType ?? registryType);
            return {
                name: m.name,
                displayName: m.name,
                ...(modelType ? { modelType } : {}),
                ...(outputModalities ? { outputModalities } : {}),
            };
        });
        return filterModelsByPurpose(mapped, options?.purpose);
    }

    async getModelInfo(model: string, config?: ProviderConnectionConfig, signal?: AbortSignal): Promise<ModelInfo> {
        const timeoutSignal = AbortSignal.timeout(6000);
        const effectiveSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        const ollama = new Ollama(createOllamaConfig(config, effectiveSignal));
        const res = await ollama.show({ model }) as any;

        let contextLength: number | undefined = undefined;
        if (res.model_info) {
            const ctxKey = Object.keys(res.model_info).find(k => k.endsWith('.context_length'));
            if (ctxKey) {
                contextLength = res.model_info[ctxKey];
            }
        }

        const maxOutputTokens = resolveModelMaxOutputTokens(model, this.name);

        return {
            name: res.model_info?.name || model,
            contextLength: contextLength,
            ...(contextLength !== undefined ? { contextLengthSource: 'provider' as const } : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens, maxOutputTokensSource: 'catalog' as const } : {}),
        };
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
        const ollama = new Ollama(createOllamaConfig(options.config, options.signal));
        const mappedTools = options.toolChoice === "none" ? undefined : mapTools(options.tools);

        let numCtx = 131_072;
        let modelMaxOutputTokens: number | undefined = undefined;
        try {
            const info = await this.getModelInfo(options.model, options.config, options.signal);
            if (info.contextLength) {
                numCtx = info.contextLength;
            }
            if (info.maxOutputTokens !== undefined && info.maxOutputTokensSource !== 'catalog') {
                modelMaxOutputTokens = info.maxOutputTokens;
            }
        } catch (e) {
            // Ignore
        }

        if (options.signal?.aborted) {
            return;
        }

        const numPredict =
            resolveMaxTokens({
                model: options.model,
                provider: this.name,
                explicitMaxTokens: options.maxTokens,
                providerMaxTokens: options.config?.maxTokens,
                modelMaxOutputTokens,
            }) ?? DEFAULT_OLLAMA_FALLBACK_MAX_TOKENS;

        const chatOptions: any = {
            model: options.model,
            messages: mapMessages(options.messages, {
                preserveReasoning: options.thinking !== false,
            }),
            stream: true,
            // thinking: true,
            options: {
                num_ctx: numCtx,
                num_predict: numPredict
            }
        };
        if (options.responseFormat?.type === "json_object") {
            chatOptions.format = "json";
        }
        if (mappedTools) {
            chatOptions.tools = mappedTools;
        }
        const response = await ollama.chat(chatOptions);

        const onAbort = () => {
            (response as any)?.abort?.();
            (ollama as any)?.abort?.();
        };
        if (options.signal?.aborted) {
            onAbort();
            return;
        }
        options.signal?.addEventListener("abort", onAbort, { once: true });

        try {
            for await (const part of response) {
                if (options.signal?.aborted) break;
                const chunk: ChatChunk = {};
                if (part.done && typeof part.done_reason === "string" && part.done_reason.length > 0) {
                    chunk.stopReason = normalizeStopReason(part.done_reason);
                }
                if (part.message.thinking) {
                    chunk.thinking = part.message.thinking;
                }
                if (part.message.content) {
                    chunk.content = part.message.content;
                }
                if (part.message?.tool_calls && part.message.tool_calls.length > 0) {
                    chunk.tool_calls = part.message.tool_calls as any;
                }
                if (part.done && (part.eval_count !== undefined || part.prompt_eval_count !== undefined)) {
                    chunk.usage = {
                        prompt_tokens: part.prompt_eval_count || 0,
                        completion_tokens: part.eval_count || 0,
                        total_tokens: (part.prompt_eval_count || 0) + (part.eval_count || 0),
                        cached_tokens: (part as any).prompt_tokens_details?.cached_tokens ?? (part as any).cached_tokens ?? 0,
                    };
                }
                if (chunk.content || chunk.thinking || chunk.tool_calls || chunk.usage || chunk.stopReason !== undefined) {
                    yield chunk;
                }
            }
        } finally {
            options.signal?.removeEventListener("abort", onAbort);
        }
    }
}
