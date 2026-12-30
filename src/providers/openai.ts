import { randomUUID } from "crypto";
import OpenAI from "openai";
import type { AIProvider, ChatMessage, ChatChunk, ImageAttachment, ModelInfo, ToolDefinition, ToolChoice, ProviderConnectionConfig, ToolCall, ResponseFormat, ListModelsOptions } from "./types.js";
import {
    DEFAULT_OPENAI_BASE_URL,
    type ReasoningEffortLevel,
} from "../constants/models.js";
import {
    getInterleavedField,
    resolveModel,
    resolveModelMaxOutputTokens,
    resolveModelReasoning,
    resolveMaxTokens,
    resolveDefaultEffort,
    getEffortOption,
    isOpenAIEndpoint,
    isOpenRouter,
} from "../helpers/models.js";
import { filterModelsByPurpose, inferModelType } from "../helpers/modelTypes.js";
import { getRegistryProviderModelType, resolveProviderBaseUrl } from "../helpers/providerRegistry.js";
import {
    type PreservedReasoningMode,
    StreamReasoningParser,
    attachPreservedReasoning,
    isZhipuEndpoint,
    resolvePreservedReasoningMode,
} from "./reasoning.js";
import { normalizeStopReason } from "./stopReason.js";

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
    } catch {
        return {};
    }
}

function buildImageContentParts(images: ImageAttachment[]): OpenAI.Chat.Completions.ChatCompletionContentPart[] {
    const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
    for (const img of images) {
        if (img.filePath) {
            parts.push({ type: "text", text: `[Image: ${img.filePath}]` });
        }
        parts.push({
            type: "image_url",
            image_url: {
                url: `data:${img.mediaType};base64,${img.data}`,
            },
        });
    }
    return parts;
}

export interface MapMessagesOptions {
    preservedReasoning?: PreservedReasoningMode | undefined;
}

export function mapMessages(
    messages: ChatMessage[],
    options?: MapMessagesOptions
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
    const pendingToolCallIds: string[] = [];
    let fallbackIdCounter = 0;
    let pendingToolImages: ImageAttachment[] = [];
    const result: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];

    const filtered = messages.filter((m) => m.role !== "command");
    const mode = options?.preservedReasoning;
    const assistantMessages = filtered.filter((m) => m.role === "assistant");
    const hasObservedReasoningContent = assistantMessages.some(
        (m) => m.metadata?.reasoningField === "reasoning_content"
    );
    const hasObservedOtherReasoning = assistantMessages.some(
        (m) =>
            (m.metadata?.reasoningDetails && m.metadata.reasoningDetails.length > 0) ||
            (m.metadata?.reasoningField !== undefined && m.metadata.reasoningField !== "reasoning_content")
    );
    const requireReasoningContent =
        mode?.kind === "compat" &&
        (hasObservedReasoningContent || (mode.requireReasoningContentOnToolCalls && !hasObservedOtherReasoning));

    const flushPendingToolImagesAsUser = () => {
        if (pendingToolImages.length === 0) return;
        result.push({
            role: "user" as const,
            content: [
                { type: "text" as const, text: "Attached image(s) from the preceding tool result:" },
                ...buildImageContentParts(pendingToolImages),
            ],
        });
        pendingToolImages = [];
    };

    for (const m of filtered) {

        if (m.role === "tool") {
            const toolCallId = m.tool_call_id || pendingToolCallIds.shift() || "1";
            result.push({ role: "tool" as const, tool_call_id: toolCallId, content: m.content });
            if (m.images && m.images.length > 0) {
                pendingToolImages.push(...m.images);
            }
            continue;
        }

        if (m.role === "user") {
            const hasPending = pendingToolImages.length > 0;
            const hasOwnImages = !!(m.images && m.images.length > 0);
            if (hasPending || hasOwnImages) {
                const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
                if (hasPending) {
                    parts.push({ type: "text" as const, text: "Attached image(s) from the preceding tool result:" });
                    parts.push(...buildImageContentParts(pendingToolImages));
                    pendingToolImages = [];
                }
                if (m.content) {
                    parts.push({ type: "text" as const, text: m.content });
                }
                if (hasOwnImages) {
                    parts.push(...buildImageContentParts(m.images!));
                }
                result.push({ role: "user" as const, content: parts });
            } else {
                result.push({ role: "user" as const, content: m.content });
            }
            continue;
        }

        flushPendingToolImagesAsUser();

        if (m.role === "assistant") {
            const param: Record<string, any> = {
                role: "assistant" as const,
                content: m.tool_calls ? (m.content || null) : m.content,
                ...(m.tool_calls
                    ? {
                        tool_calls: m.tool_calls.map((tc) => {
                            const id = tc.id || `call_${fallbackIdCounter++}`;
                            pendingToolCallIds.push(id);
                            return {
                                id,
                                type: "function" as const,
                                function: {
                                    name: tc.function.name,
                                    arguments: typeof tc.function.arguments === "string"
                                        ? tc.function.arguments
                                        : JSON.stringify(tc.function.arguments),
                                },
                            };
                        }),
                    }
                    : {}),
            };
            if (mode) {
                attachPreservedReasoning(param, m, mode, requireReasoningContent);
            }
            result.push(param as OpenAI.Chat.Completions.ChatCompletionMessageParam);
            continue;
        }

        result.push({ role: m.role as any, content: m.content });
    }

    flushPendingToolImagesAsUser();

    return result;
}

function generateFallbackToolCallId(): string {
    return `call_${randomUUID().replace(/-/g, "")}`;
}

export class ToolCallAccumulator {
    private toolCalls = new Map<number, { id: string; name: string; args: string }>();
    private emitted = false;

    processDeltas(deltas?: OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta.ToolCall[]) {
        if (!deltas) return;
        for (const tc of deltas) {
            let entry = this.toolCalls.get(tc.index);
            if (!entry) {
                entry = {
                    id: tc.id || generateFallbackToolCallId(),
                    name: tc.function?.name || "",
                    args: "",
                };
                this.toolCalls.set(tc.index, entry);
            } else {
                if (tc.id) {
                    entry.id = tc.id;
                }
                if (tc.function?.name) {
                    entry.name += tc.function.name;
                }
            }
            if (tc.function?.arguments) {
                entry.args += tc.function.arguments;
            }
        }
    }

    finalize(): ToolCall[] | undefined {
        if (this.emitted || this.toolCalls.size === 0) return undefined;
        this.emitted = true;
        return Array.from(this.toolCalls.entries())
            .sort(([a], [b]) => a - b)
            .map(([, tc]) => ({
                id: tc.id || generateFallbackToolCallId(),
                type: "function" as const,
                function: {
                    name: tc.name,
                    arguments: safelyParseJSON(tc.args),
                },
            }));
    }
}

export function buildChatParams(
    options: {
        model: string;
        messages: ChatMessage[];
        tools?: ToolDefinition[];
        toolChoice?: ToolChoice;
        thinking?: boolean;
        reasoningEffort?: ReasoningEffortLevel;
        maxTokens?: number;
        providerMaxTokens?: number;
        responseFormat?: ResponseFormat;
    },
    baseUrl: string,
    providerName?: string
): OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming {
    const spec = resolveModelReasoning(options.model);
    const isOpenRouterEndpoint = isOpenRouter(baseUrl, providerName);
    const isOpenAI = isOpenAIEndpoint(baseUrl);
    const isZhipu = isZhipuEndpoint(baseUrl, providerName);
    const preservedReasoning = resolvePreservedReasoningMode({
        baseUrl,
        providerName,
        spec,
        thinking: options.thinking,
    });

    const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
        model: options.model,
        messages: mapMessages(
            options.messages,
            preservedReasoning ? { preservedReasoning } : undefined
        ),
        stream: true,
        // @ts-ignore
        stream_options: { include_usage: true },
    };

    const mappedTools = mapTools(options.tools);
    if (mappedTools.length > 0) {
        params.tools = mappedTools;
        if (options.toolChoice) {
            params.tool_choice = options.toolChoice;
        }
    }

    if (options.responseFormat) {
        params.response_format = options.responseFormat;
    }

    const effectiveMaxTokens = resolveMaxTokens({
        model: options.model,
        provider: providerName,
        explicitMaxTokens: options.maxTokens,
        providerMaxTokens: options.providerMaxTokens,
    });
    if (effectiveMaxTokens !== undefined) {
        if (spec.modernTokenParam) {
            params.max_completion_tokens = effectiveMaxTokens;
        } else {
            params.max_tokens = effectiveMaxTokens;
        }
    }

    const effortOption = getEffortOption(spec);

    // Configure reasoning_effort whenever the resolved model spec defines effort levels
    // (official OpenAI/Azure, OpenRouter, and OpenAI-compatible inference gateways).
    if (effortOption) {
        const thinkingEnabled = options.thinking !== false;
        if (!thinkingEnabled) {
            if (effortOption.values.includes("none")) {
                params.reasoning_effort = "none";
            }
            // If "none" is not supported (e.g. o1, o3, o4-mini), omit the parameter
        } else {
            const requested = options.reasoningEffort;
            if (requested) {
                if (effortOption.values.includes(requested)) {
                    params.reasoning_effort = requested as any;
                } else {
                    const fallback = resolveDefaultEffort(effortOption);
                    if (fallback) {
                        params.reasoning_effort = fallback as any;
                    }
                }
            } else {
                const defaultEffort = resolveDefaultEffort(effortOption);
                if (defaultEffort) {
                    params.reasoning_effort = defaultEffort as any;
                }
            }
        }
    }

    if (isOpenRouterEndpoint) {
        if (options.thinking !== false) {
            (params as any).include_reasoning = true;
            const routerEffort = options.reasoningEffort || params.reasoning_effort;
            if (routerEffort) {
                (params as any).reasoning = { effort: routerEffort };
            }
        } else {
            if (params.reasoning_effort === "none") {
                (params as any).reasoning = { effort: "none" };
            }
        }
    } else if (isZhipu) {
        if (options.thinking === false) {
            (params as any).thinking = { type: "disabled" };
        } else if (spec.reasoning || /\bglm-?(?:4\.[5-9]|5)/i.test(options.model)) {
            (params as any).thinking = { type: "enabled", clear_thinking: false };
        }
    } else if (!isOpenAI && options.thinking === false) {
        // For OpenAI-compatible gateways/proxies (e.g. SenseNova, vLLM, SGLang, DashScope)
        // explicitly disable reasoning when requested so non-thinking utility calls (like the shell classifier)
        // do not exhaust max_tokens inside <think> / reasoning_content.
        (params as any).chat_template_kwargs = { enable_thinking: false };
    }

    return params;
}

export class OpenAIProvider implements AIProvider {
    name = "openai";
    displayName = "OpenAI";

    isConfigured(config?: ProviderConnectionConfig): boolean {
        const baseUrl = this.resolveBaseUrl(config);
        return !!this.resolveApiKey(config, baseUrl);
    }

    private resolveBaseUrl(config?: ProviderConnectionConfig): string {
        if (config?.baseUrl) return config.baseUrl;
        if (this.name !== "openai") {
            const known = resolveProviderBaseUrl(this.name);
            if (known) return known;
        }
        return process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL;
    }

    private resolveApiKey(config?: ProviderConnectionConfig, baseUrl?: string): string {
        if (config?.apiKey) return config.apiKey;
        const resolvedBaseUrl = baseUrl ?? this.resolveBaseUrl(config);
        if (this.name === "openai" && isOpenAIEndpoint(resolvedBaseUrl)) {
            return process.env.OPENAI_API_KEY || "";
        }
        return "";
    }

    private createClient(config?: ProviderConnectionConfig): OpenAI {
        const baseUrl = this.resolveBaseUrl(config);
        const apiKey = this.resolveApiKey(config, baseUrl);
        const defaultHeaders = config?.defaultHeaders && Object.keys(config.defaultHeaders).length > 0
            ? config.defaultHeaders
            : undefined;
        return new OpenAI({
            apiKey,
            baseURL: baseUrl,
            maxRetries: 0,
            ...(defaultHeaders ? { defaultHeaders } : {}),
        });
    }

    async listModels(config?: ProviderConnectionConfig, options?: ListModelsOptions): Promise<ModelInfo[]> {
        const client = this.createClient(config);
        const baseUrl = this.resolveBaseUrl(config);
        const customModelsStr = config?.customModels || process.env.OPENAI_CUSTOM_MODELS || "";
        const purpose = options?.purpose;

        try {
            const requestOptions: {
                maxRetries: number;
                signal?: AbortSignal;
                query?: Record<string, string>;
            } = {
                maxRetries: 0,
                ...(options?.signal ? { signal: options.signal } : {}),
                ...(isOpenRouter(baseUrl, this.name) && (purpose === "decision" || purpose === "all")
                    ? { query: { output_modalities: purpose === "decision" ? "decisions" : "all" } }
                    : {}),
            };
            const res = await client.models.list(requestOptions);

            const mapped: ModelInfo[] = res.data
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((m) => {
                    const { modelType: inferredType, outputModalities } = inferModelType(m);
                    const registryType = getRegistryProviderModelType(this.name, m.id);
                    const modelType = inferredType === "decision" || registryType === "decision"
                        ? "decision"
                        : (inferredType ?? registryType);
                    return {
                        name: m.id,
                        displayName: m.id,
                        ...(modelType ? { modelType } : {}),
                        ...(outputModalities ? { outputModalities } : {}),
                    };
                });

            return filterModelsByPurpose(mapped, purpose);
        } catch (error) {
            if (options?.signal?.aborted) {
                throw error;
            }
            if (customModelsStr) {
                const customList: ModelInfo[] = customModelsStr
                    .split(",")
                    .map((m) => m.trim())
                    .filter(Boolean)
                    .map((m) => {
                        const modelType = getRegistryProviderModelType(this.name, m);
                        return {
                            name: m,
                            displayName: m,
                            ...(modelType ? { modelType } : {}),
                        };
                    });
                return filterModelsByPurpose(customList, purpose);
            }
            throw error;
        }
    }

    async getModelInfo(model: string, config?: ProviderConnectionConfig, signal?: AbortSignal): Promise<ModelInfo> {
        const client = this.createClient(config);

        let contextLength: number | undefined = undefined;
        let contextLengthSource: 'provider' | 'catalog' | undefined = undefined;
        let maxOutputTokens: number | undefined = undefined;
        let maxOutputTokensSource: 'provider' | 'catalog' | undefined = undefined;
        let supportedReasoningEfforts: string[] | undefined = undefined;
        let defaultReasoningEffort: string | undefined = undefined;
        let thinkingSupported: boolean | undefined = undefined;

        try {
            const res = await client.models.retrieve(model, {
                timeout: 6000,
                maxRetries: 0,
                ...(signal ? { signal } : {}),
            }) as any;
            if (res) {
                const possibleKeys = ["context_length", "context_window", "max_context_length", "max_position_embeddings", "max_tokens"];
                for (const key of possibleKeys) {
                    if (res[key] !== undefined && typeof res[key] === "number") {
                        contextLength = res[key];
                        contextLengthSource = 'provider';
                        break;
                    }
                }

                const possibleOutputValues = [
                    res.max_output_tokens,
                    res.max_completion_tokens,
                    res.output_token_limit,
                    res.top_provider?.max_completion_tokens,
                ];
                for (const rawOutput of possibleOutputValues) {
                    if (typeof rawOutput === "number" && Number.isFinite(rawOutput) && rawOutput > 0) {
                        maxOutputTokens = Math.floor(rawOutput);
                        maxOutputTokensSource = 'provider';
                        break;
                    }
                }

                // Dynamic API discovery of reasoning capabilities (e.g. OpenRouter or extended proxies)
                if (res.reasoning) {
                    thinkingSupported = true;
                    if (Array.isArray(res.reasoning.supported_efforts)) {
                        supportedReasoningEfforts = res.reasoning.supported_efforts;
                    }
                    if (typeof res.reasoning.default_effort === 'string') {
                        defaultReasoningEffort = res.reasoning.default_effort;
                    }
                } else if (Array.isArray(res.supported_parameters) && res.supported_parameters.includes("reasoning")) {
                    thinkingSupported = true;
                }
            }
        } catch {
            // Ignore API retrieve errors and fall back to local models.dev metadata
        }

        const resolved = resolveModel(model);

        if (contextLength === undefined && resolved.contextLength !== undefined) {
            contextLength = resolved.contextLength;
            contextLengthSource = 'catalog';
        }

        if (maxOutputTokens === undefined) {
            const catalogMaxOutputTokens = resolveModelMaxOutputTokens(model, this.name);
            if (catalogMaxOutputTokens !== undefined) {
                maxOutputTokens = catalogMaxOutputTokens;
                maxOutputTokensSource = 'catalog';
            }
        }

        if (thinkingSupported === undefined) {
            thinkingSupported = resolved.reasoning;
        }

        if (!supportedReasoningEfforts && resolved.supportedEfforts.length > 0) {
            supportedReasoningEfforts = [...resolved.supportedEfforts];
        }

        if (!defaultReasoningEffort) {
            defaultReasoningEffort = resolved.defaultEffort;
        }

        return {
            name: model,
            contextLength,
            ...(contextLengthSource ? { contextLengthSource } : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(maxOutputTokensSource ? { maxOutputTokensSource } : {}),
            supportedReasoningEfforts,
            defaultReasoningEffort,
            thinkingSupported,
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
        reasoningEffort?: ReasoningEffortLevel;
        maxTokens?: number;
        responseFormat?: ResponseFormat;
    }): AsyncIterable<ChatChunk> {
        const client = this.createClient(options.config);
        const baseUrl = this.resolveBaseUrl(options.config);
        const requestParams = buildChatParams(
            {
                ...options,
                ...(options.config?.maxTokens !== undefined
                    ? { providerMaxTokens: options.config.maxTokens }
                    : {}),
            },
            baseUrl,
            this.name
        );
        const spec = resolveModelReasoning(options.model);

        const stream = options.signal
            ? await client.chat.completions.create(requestParams, { signal: options.signal })
            : await client.chat.completions.create(requestParams);

        const accumulator = new ToolCallAccumulator();
        const preferredReasoningField = isOpenRouter(baseUrl, this.name)
            ? "reasoning"
            : getInterleavedField(spec.interleaved);
        const reasoningParser = new StreamReasoningParser(preferredReasoningField);

        for await (const chunk of stream) {
            if (options.signal?.aborted) break;
            const delta = chunk.choices[0]?.delta as any;
            const result: ChatChunk = {};

            if ((chunk as any).usage) {
                const u = (chunk as any).usage;
                const promptTokens = u.prompt_tokens ?? 0;
                const completionTokens = u.completion_tokens ?? 0;
                const cachedTokens = u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0;
                const cacheWriteTokens = u.prompt_tokens_details?.cache_write_tokens ?? u.cache_creation_input_tokens ?? 0;
                const reasoningTokens = u.completion_tokens_details?.reasoning_tokens ?? 0;
                const providerCost = typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : undefined;
                result.usage = {
                    prompt_tokens: promptTokens,
                    completion_tokens: completionTokens,
                    total_tokens: u.total_tokens ?? (promptTokens + completionTokens),
                    cached_tokens: cachedTokens,
                    ...(cacheWriteTokens > 0 ? { cache_write_tokens: cacheWriteTokens } : {}),
                    ...(reasoningTokens > 0 ? { reasoning_tokens: reasoningTokens } : {}),
                    ...(providerCost !== undefined ? { provider_cost_usd: providerCost } : {}),
                };
            }

            Object.assign(result, reasoningParser.processDelta(delta));
            accumulator.processDeltas(delta?.tool_calls);

            const finishReason = chunk.choices[0]?.finish_reason;
            if (typeof finishReason === "string" && finishReason.length > 0) {
                result.stopReason = normalizeStopReason(finishReason);
                const toolCalls = accumulator.finalize();
                if (toolCalls) {
                    result.tool_calls = toolCalls;
                }
                const reasoningDetails = reasoningParser.finalizeDetails();
                if (reasoningDetails) {
                    result.reasoningDetails = reasoningDetails;
                }
            }

            if (
                result.content ||
                result.thinking ||
                result.tool_calls ||
                result.reasoningDetails ||
                result.usage ||
                result.stopReason !== undefined
            ) {
                yield result;
            }
        }

        const flushedThinkTags = reasoningParser.flushThinkTags();
        if (flushedThinkTags) {
            yield flushedThinkTags;
        }

        const remainingTools = accumulator.finalize();
        const remainingReasoningDetails = reasoningParser.finalizeDetails();
        if (remainingTools || remainingReasoningDetails) {
            yield {
                ...(remainingTools ? { tool_calls: remainingTools } : {}),
                ...(remainingReasoningDetails ? { reasoningDetails: remainingReasoningDetails } : {}),
            };
        }
    }
}
