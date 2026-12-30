import {
    MODEL_REASONING,
    CONTEXT_LENGTH,
    DEFAULT_OPENAI_BASE_URL,
    DEFAULT_REASONING_EFFORT,
    type ModelInterleavedSpec,
    type ModelReasoningSpec,
    type ReasoningOption,
    type ReasoningEffortLevel,
} from "../constants/models.js";
import { DEFAULT_MAX_OUTPUT_TOKENS_CAP } from "../constants/defaults.js";

export {
    DEFAULT_MAX_OUTPUT_TOKENS_CAP,
    DEFAULT_OPENAI_BASE_URL,
    DEFAULT_REASONING_EFFORT,
    type ModelInterleavedSpec,
    type ModelReasoningSpec,
    type ReasoningOption,
    type ReasoningEffortLevel,
};

/**
 * Cost rates (USD per 1M tokens) from models.dev.
 */
export interface ModelCostTier {
    input: number;
    output: number;
    cache_read?: number | undefined;
    cache_write?: number | undefined;
}

export interface ModelCostSpec extends ModelCostTier {
    reasoning?: number | undefined;
    context_over_200k?: ModelCostTier | undefined;
}

/**
 * Unified model specification representing both context window and reasoning capabilities.
 */
export interface ResolvedModel {
    name: string;
    contextLength?: number | undefined;
    maxOutputTokens?: number | undefined;
    reasoning: boolean;
    reasoningOptions: readonly ReasoningOption[];
    supportsEffort: boolean;
    supportedEfforts: readonly string[];
    defaultEffort?: string | undefined;
    supportsNoneEffort: boolean;
    modernTokenParam: boolean;
    interleaved?: ModelInterleavedSpec | undefined;
}

export interface ResolveMaxTokensOptions {
    /** Model identifier used for catalog lookup when no explicit override is set. */
    model: string;
    /** Optional provider name hint (e.g. "openai", "anthropic", "gemini", "ollama"). */
    provider?: string | undefined;
    /** Explicit per-turn, CLI, or settings override. Honored without applying defaultCap. */
    explicitMaxTokens?: number | undefined;
    /** Provider connection config override (e.g. config.providers[name].maxTokens). */
    providerMaxTokens?: number | undefined;
    /** Provider-reported model max output limit (e.g. from provider.getModelInfo). */
    modelMaxOutputTokens?: number | undefined;
    /** Upper cap applied only to automatic model-derived defaults (default: 65536). */
    defaultCap?: number | undefined;
}

function parsePositiveTokenLimit(raw: unknown): number | undefined {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return undefined;
    return Math.floor(raw);
}

export function getInterleavedField(interleaved?: ModelInterleavedSpec): string | undefined {
    return interleaved && typeof interleaved === "object" ? interleaved.field : undefined;
}

/**
 * Normalizes model names for fuzzy matching by stripping delimiters and casing.
 */
export function normalizeModelName(modelName: string): string {
    if (!modelName) return "";
    return modelName.toLowerCase().replace(/[-\/_\s:]/g, "");
}

/**
 * Pre-normalized static indexes built once at module load time for O(1) lookups.
 */
const NORMALIZED_MODEL_REASONING: Map<string, ModelReasoningSpec> = new Map();
for (const [key, spec] of Object.entries(MODEL_REASONING)) {
    const norm = normalizeModelName(key);
    if (norm) {
        const existing = NORMALIZED_MODEL_REASONING.get(norm);
        if (
            !existing ||
            (!existing.contextLength && spec.contextLength) ||
            (!existing.maxOutputTokens && spec.maxOutputTokens)
        ) {
            NORMALIZED_MODEL_REASONING.set(norm, existing ? { ...existing, ...spec } : spec);
        }
    }
}

const NORMALIZED_CONTEXT_LENGTH: Map<string, number> = new Map();
for (const [key, length] of Object.entries(CONTEXT_LENGTH)) {
    const norm = normalizeModelName(key);
    if (norm && !NORMALIZED_CONTEXT_LENGTH.has(norm)) {
        NORMALIZED_CONTEXT_LENGTH.set(norm, length);
    }
}

const PRECOMPUTED_CONTEXT_KEYS: Array<{ norm: string; key: keyof typeof CONTEXT_LENGTH }> = [];
for (const key of Object.keys(CONTEXT_LENGTH) as Array<keyof typeof CONTEXT_LENGTH>) {
    const norm = normalizeModelName(key);
    if (norm) {
        PRECOMPUTED_CONTEXT_KEYS.push({ norm, key });
    }
}

/**
 * Determines whether a model uses the modern OpenAI max_completion_tokens parameter.
 * Legacy models (gpt-3.5, gpt-4, gpt-4-turbo) and non-OpenAI reasoning models (DeepSeek)
 * require max_tokens instead.
 */
export function isModernTokenModelName(modelId: string, hasReasoning = false, providerKey?: string): boolean {
    const lower = modelId.toLowerCase();
    // Exclude legacy gpt-3.5 and gpt-4 (excluding 4o / 4.1) models
    if (/gpt-3\.5|gpt-4(?!o|\.1)/.test(lower)) {
        return false;
    }
    // DeepSeek and generic reasoning models use max_tokens, not max_completion_tokens
    if (/deepseek|qwq|thinking/.test(lower)) {
        return false;
    }
    // Modern OpenAI families (o1, o3, o4, gpt-5, gpt-4o, gpt-4.1)
    if (/(?:^|[\/_\s:])(?:gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4)(?:-|\b)/.test(lower)) {
        return true;
    }
    // Explicitly under openai provider with reasoning capability
    if (providerKey === 'openai' && hasReasoning) {
        return true;
    }
    return false;
}

/**
 * Merges specifications when multiple providers define the same model ID,
 * prioritizing canonical first-party providers and preserving richer metadata.
 */
function mergeSpec(existing: ModelReasoningSpec | undefined, incoming: ModelReasoningSpec, isCanonical: boolean): ModelReasoningSpec {
    if (!existing) return incoming;
    const contextLength = incoming.contextLength ?? existing.contextLength;
    if (isCanonical) {
        const maxOutputTokens = incoming.maxOutputTokens ?? existing.maxOutputTokens;
        return {
            ...incoming,
            ...(contextLength !== undefined ? { contextLength } : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        };
    }
    const maxOutputTokens = existing.maxOutputTokens ?? incoming.maxOutputTokens;
    const reasoning_options = (existing.reasoning_options && existing.reasoning_options.length > 0)
        ? existing.reasoning_options
        : incoming.reasoning_options;
    const modernTokenParam = existing.modernTokenParam ?? incoming.modernTokenParam;
    const interleaved =
        existing.interleaved && typeof existing.interleaved === 'object'
            ? existing.interleaved
            : incoming.interleaved && typeof incoming.interleaved === 'object'
                ? incoming.interleaved
                : (existing.interleaved ?? incoming.interleaved);

    return {
        reasoning: existing.reasoning || incoming.reasoning,
        ...(reasoning_options !== undefined ? { reasoning_options } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(modernTokenParam !== undefined ? { modernTokenParam } : {}),
        ...(interleaved !== undefined ? { interleaved } : {}),
    };
}

/**
 * In-memory dynamic catalog populated from ~/.lite-code/cache/models-dev.json
 * and hot-updated by background sync.
 */
let DYNAMIC_MODELS_CATALOG: Record<string, ModelReasoningSpec> = {};
let NORMALIZED_DYNAMIC_CATALOG: Map<string, ModelReasoningSpec> = new Map();
let DYNAMIC_MODEL_COSTS: Record<string, ModelCostSpec> = {};
let NORMALIZED_DYNAMIC_COSTS: Map<string, ModelCostSpec> = new Map();
let dynamicCatalogVersion = 0;
const catalogListeners = new Set<() => void>();

function notifyModelCatalogListeners(): void {
    dynamicCatalogVersion += 1;
    for (const listener of catalogListeners) {
        listener();
    }
}

export function getModelCatalogVersion(): number {
    return dynamicCatalogVersion;
}

export function subscribeModelCatalog(listener: () => void): () => void {
    catalogListeners.add(listener);
    return () => {
        catalogListeners.delete(listener);
    };
}

function parseCostTier(raw: any): ModelCostTier | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const input = raw.input;
    const output = raw.output;
    if (typeof input !== 'number' || !Number.isFinite(input) || typeof output !== 'number' || !Number.isFinite(output)) {
        return undefined;
    }
    return {
        input,
        output,
        ...(typeof raw.cache_read === 'number' && Number.isFinite(raw.cache_read) ? { cache_read: raw.cache_read } : {}),
        ...(typeof raw.cache_write === 'number' && Number.isFinite(raw.cache_write) ? { cache_write: raw.cache_write } : {}),
    };
}

function parseModelCost(raw: any): ModelCostSpec | undefined {
    const base = parseCostTier(raw);
    if (!base) return undefined;
    const over200k = parseCostTier(raw.context_over_200k);
    return {
        ...base,
        ...(typeof raw.reasoning === 'number' && Number.isFinite(raw.reasoning) ? { reasoning: raw.reasoning } : {}),
        ...(over200k ? { context_over_200k: over200k } : {}),
    };
}

function parseInterleavedSpec(raw: unknown): ModelInterleavedSpec | undefined {
    if (raw === true) return true;
    if (raw && typeof raw === 'object' && 'field' in raw && typeof raw.field === 'string') {
        const field = raw.field.trim();
        if (field) return { field };
    }
    return undefined;
}

function mergeCostSpec(existing: ModelCostSpec | undefined, incoming: ModelCostSpec, isCanonical: boolean): ModelCostSpec {
    if (!existing) return incoming;
    return isCanonical ? incoming : existing;
}

const CANONICAL_COST_PROVIDERS = new Set([
    'openai',
    'anthropic',
    'google',
    'deepseek',
    'xai',
    'mistral',
    'cohere',
]);

const COST_PROVIDER_ALIASES: Record<string, string> = {
    gemini: 'google',
    together: 'togetherai',
    fireworks: 'fireworks-ai',
    grok: 'xai',
};

/**
 * Populates or updates the in-memory catalog from models.dev api.json data structure.
 * Indexes reasoning capabilities, context limits, and cost metadata for all models.
 */
export function updateDynamicModelCatalog(apiJson: Record<string, any>): void {
    if (!apiJson || typeof apiJson !== 'object') return;
    const nextCatalog: Record<string, ModelReasoningSpec> = {};
    const nextNormalized: Map<string, ModelReasoningSpec> = new Map();
    const nextCosts: Record<string, ModelCostSpec> = {};
    const nextNormalizedCosts: Map<string, ModelCostSpec> = new Map();

    for (const [providerKey, providerData] of Object.entries(apiJson)) {
        if (!providerData?.models) continue;
        const isCanonical = providerKey === 'openai' || providerKey === 'anthropic' || providerKey === 'google';
        const isCostCanonical = CANONICAL_COST_PROVIDERS.has(providerKey);

        for (const [modelId, modelMeta] of Object.entries(providerData.models as Record<string, any>)) {
            const hasReasoning = !!modelMeta.reasoning || (Array.isArray(modelMeta.reasoning_options) && modelMeta.reasoning_options.length > 0);
            const contextLength = parsePositiveTokenLimit(modelMeta.limit?.context);
            const maxOutputTokens = parsePositiveTokenLimit(modelMeta.limit?.output);

            if (hasReasoning || contextLength || maxOutputTokens) {
                const modernToken = isModernTokenModelName(modelId, hasReasoning, providerKey);
                const interleaved = parseInterleavedSpec(modelMeta.interleaved);
                const spec: ModelReasoningSpec = {
                    reasoning: hasReasoning,
                    reasoning_options: modelMeta.reasoning_options || [],
                    ...(interleaved ? { interleaved } : {}),
                    ...(contextLength ? { contextLength } : {}),
                    ...(maxOutputTokens ? { maxOutputTokens } : {}),
                    ...(modernToken ? { modernTokenParam: true } : {}),
                };
                nextCatalog[modelId] = mergeSpec(nextCatalog[modelId], spec, isCanonical);
                nextCatalog[`${providerKey}/${modelId}`] = spec;

                const normModelId = normalizeModelName(modelId);
                if (normModelId) {
                    nextNormalized.set(normModelId, mergeSpec(nextNormalized.get(normModelId), spec, isCanonical));
                }
                const normPrefixed = normalizeModelName(`${providerKey}/${modelId}`);
                if (normPrefixed) {
                    nextNormalized.set(normPrefixed, mergeSpec(nextNormalized.get(normPrefixed), spec, isCanonical));
                }
            }

            const costSpec = parseModelCost(modelMeta.cost);
            if (costSpec) {
                nextCosts[`${providerKey}/${modelId}`] = costSpec;
                nextCosts[modelId] = mergeCostSpec(nextCosts[modelId], costSpec, isCostCanonical);

                const normModelId = normalizeModelName(modelId);
                if (normModelId) {
                    nextNormalizedCosts.set(normModelId, mergeCostSpec(nextNormalizedCosts.get(normModelId), costSpec, isCostCanonical));
                }
                const normPrefixed = normalizeModelName(`${providerKey}/${modelId}`);
                if (normPrefixed) {
                    nextNormalizedCosts.set(normPrefixed, costSpec);
                }
            }
        }
    }

    DYNAMIC_MODELS_CATALOG = nextCatalog;
    NORMALIZED_DYNAMIC_CATALOG = nextNormalized;
    DYNAMIC_MODEL_COSTS = nextCosts;
    NORMALIZED_DYNAMIC_COSTS = nextNormalizedCosts;
    notifyModelCatalogListeners();
}

/**
 * Resolves pricing metadata (USD per 1M tokens) for a model and optional provider.
 */
export function resolveModelCost(model: string, provider?: string): ModelCostSpec | undefined {
    if (!model) return undefined;

    const rawProvider = provider?.toLowerCase().trim();
    const mappedProvider = rawProvider ? (COST_PROVIDER_ALIASES[rawProvider] ?? rawProvider) : undefined;

    if (mappedProvider) {
        const byProviderExact = DYNAMIC_MODEL_COSTS[`${mappedProvider}/${model}`];
        if (byProviderExact) return byProviderExact;
    }

    if (DYNAMIC_MODEL_COSTS[model]) {
        return DYNAMIC_MODEL_COSTS[model];
    }

    const slashIndex = model.indexOf('/');
    const unprefixed = slashIndex > 0 ? model.slice(slashIndex + 1) : undefined;
    if (unprefixed && DYNAMIC_MODEL_COSTS[unprefixed]) {
        return DYNAMIC_MODEL_COSTS[unprefixed];
    }

    if (mappedProvider) {
        const normByProvider = normalizeModelName(`${mappedProvider}/${model}`);
        if (normByProvider && NORMALIZED_DYNAMIC_COSTS.has(normByProvider)) {
            return NORMALIZED_DYNAMIC_COSTS.get(normByProvider);
        }
    }

    const normModel = normalizeModelName(model);
    if (normModel && NORMALIZED_DYNAMIC_COSTS.has(normModel)) {
        return NORMALIZED_DYNAMIC_COSTS.get(normModel);
    }

    if (unprefixed) {
        const normSuffix = normalizeModelName(unprefixed);
        if (normSuffix && NORMALIZED_DYNAMIC_COSTS.has(normSuffix)) {
            return NORMALIZED_DYNAMIC_COSTS.get(normSuffix);
        }
    }

    return undefined;
}

/**
 * Clears the dynamic catalog (primarily used for unit tests).
 */
export function clearDynamicModelCatalog(): void {
    DYNAMIC_MODELS_CATALOG = {};
    NORMALIZED_DYNAMIC_CATALOG.clear();
    DYNAMIC_MODEL_COSTS = {};
    NORMALIZED_DYNAMIC_COSTS.clear();
    notifyModelCatalogListeners();
}

/**
 * Returns the current dynamic catalog size.
 */
export function getDynamicModelCatalogSize(): number {
    return Object.keys(DYNAMIC_MODELS_CATALOG).length;
}

/**
 * Resolves context length for any model using:
 * 1. In-memory dynamic catalog (from models.dev cache)
 * 2. Bundled MODEL_REASONING (from models.dev baseline)
 * 3. Bundled CONTEXT_LENGTH table (exact match)
 * 4. Normalized match in dynamic catalog or MODEL_REASONING
 * 5. Normalized match in CONTEXT_LENGTH table
 * 6. Substring matching in CONTEXT_LENGTH fallback table
 */
export function resolveModelContextLength(model: string): number | undefined {
    if (!model) return undefined;

    // 1. Exact match in dynamic catalog
    if (DYNAMIC_MODELS_CATALOG[model]?.contextLength) {
        return DYNAMIC_MODELS_CATALOG[model]!.contextLength;
    }

    // 2. Exact match in bundled MODEL_REASONING
    if (MODEL_REASONING[model]?.contextLength) {
        return MODEL_REASONING[model]!.contextLength;
    }

    // 3. Exact match in CONTEXT_LENGTH
    if (CONTEXT_LENGTH[model as keyof typeof CONTEXT_LENGTH]) {
        return CONTEXT_LENGTH[model as keyof typeof CONTEXT_LENGTH];
    }

    const normalizedModel = normalizeModelName(model);
    if (!normalizedModel) return undefined;

    // 4. Normalized match in dynamic catalog (O(1))
    const dynamicSpec = NORMALIZED_DYNAMIC_CATALOG.get(normalizedModel);
    if (dynamicSpec?.contextLength) {
        return dynamicSpec.contextLength;
    }

    // 5. Normalized match in bundled baseline (O(1))
    const bundledSpec = NORMALIZED_MODEL_REASONING.get(normalizedModel);
    if (bundledSpec?.contextLength) {
        return bundledSpec.contextLength;
    }

    // 6. Normalized match in CONTEXT_LENGTH (O(1))
    const contextLengthMatch = NORMALIZED_CONTEXT_LENGTH.get(normalizedModel);
    if (contextLengthMatch !== undefined) {
        return contextLengthMatch;
    }

    // 7. Substring matching in CONTEXT_LENGTH: fallback key is a substring of model
    let bestKey: keyof typeof CONTEXT_LENGTH | null = null;
    let bestKeyLength = 0;
    for (const { norm, key } of PRECOMPUTED_CONTEXT_KEYS) {
        if (norm && normalizedModel.includes(norm)) {
            if (norm.length > bestKeyLength) {
                bestKey = key;
                bestKeyLength = norm.length;
            }
        }
    }
    if (bestKey) {
        return CONTEXT_LENGTH[bestKey];
    }

    // 8. Substring matching in CONTEXT_LENGTH: model is a substring of fallback key
    for (const { norm, key } of PRECOMPUTED_CONTEXT_KEYS) {
        if (norm && norm.includes(normalizedModel)) {
            if (bestKey === null || norm.length < bestKeyLength) {
                bestKey = key;
                bestKeyLength = norm.length;
            }
        }
    }
    if (bestKey) {
        return CONTEXT_LENGTH[bestKey];
    }

    return undefined;
}

/**
 * Convenient helper to get context length.
 */
export function getModelContextLength(model: string): number | undefined {
    return resolveModelContextLength(model);
}

/**
 * Resolves the model's advertised maximum output token limit from:
 * 1. Provider-qualified exact match in dynamic catalog or bundled baseline
 * 2. Exact match in dynamic catalog or bundled baseline
 * 3. Normalized match (provider-qualified, then unqualified)
 * 4. Progressive stripping of leading provider prefixes (e.g. gateway/org/model)
 */
export function resolveModelMaxOutputTokens(model: string, provider?: string): number | undefined {
    if (!model) return undefined;

    const rawProvider = provider?.toLowerCase().trim();
    const mappedProvider = rawProvider ? (COST_PROVIDER_ALIASES[rawProvider] ?? rawProvider) : undefined;

    const lookupExact = (key: string): number | undefined =>
        parsePositiveTokenLimit(DYNAMIC_MODELS_CATALOG[key]?.maxOutputTokens) ??
        parsePositiveTokenLimit(MODEL_REASONING[key]?.maxOutputTokens);

    const lookupNormalized = (key: string): number | undefined => {
        const norm = normalizeModelName(key);
        if (!norm) return undefined;
        return (
            parsePositiveTokenLimit(NORMALIZED_DYNAMIC_CATALOG.get(norm)?.maxOutputTokens) ??
            parsePositiveTokenLimit(NORMALIZED_MODEL_REASONING.get(norm)?.maxOutputTokens)
        );
    };

    if (mappedProvider) {
        const byProvider = lookupExact(`${mappedProvider}/${model}`);
        if (byProvider !== undefined) return byProvider;
    }

    const exact = lookupExact(model);
    if (exact !== undefined) return exact;

    if (mappedProvider) {
        const byProviderNorm = lookupNormalized(`${mappedProvider}/${model}`);
        if (byProviderNorm !== undefined) return byProviderNorm;
    }

    const norm = lookupNormalized(model);
    if (norm !== undefined) return norm;

    let slashIdx = model.indexOf('/');
    while (slashIdx > 0 && slashIdx < model.length - 1) {
        const suffix = model.slice(slashIdx + 1);
        const suffixExact = lookupExact(suffix);
        if (suffixExact !== undefined) return suffixExact;
        const suffixNorm = lookupNormalized(suffix);
        if (suffixNorm !== undefined) return suffixNorm;
        const nextSlash = suffix.indexOf('/');
        if (nextSlash <= 0) break;
        slashIdx += nextSlash + 1;
    }

    return undefined;
}

/**
 * Convenient helper to get a model's advertised maximum output tokens.
 */
export function getModelMaxOutputTokens(model: string, provider?: string): number | undefined {
    return resolveModelMaxOutputTokens(model, provider);
}

/**
 * Resolves the effective maxTokens value for a model request with precedence:
 * 1. Explicit override (turn / CLI / session / global settings) — uncapped
 * 2. Provider connection config override — uncapped
 * 3. Known model maxOutputTokens (provider-reported or catalog), capped at
 *    `defaultCap` (65,536 by default) so reasoning models get ample output
 *    budget without exceeding smaller models' limits or over-reserving TPM
 * 4. `undefined` when unknown so callers/providers keep their safe fallback
 */
export function resolveMaxTokens(options: ResolveMaxTokensOptions): number | undefined {
    const explicit = parsePositiveTokenLimit(options.explicitMaxTokens);
    if (explicit !== undefined) return explicit;

    const providerOverride = parsePositiveTokenLimit(options.providerMaxTokens);
    if (providerOverride !== undefined) return providerOverride;

    const modelMax =
        parsePositiveTokenLimit(options.modelMaxOutputTokens) ??
        resolveModelMaxOutputTokens(options.model, options.provider);
    if (modelMax === undefined) return undefined;

    const cap = parsePositiveTokenLimit(options.defaultCap) ?? DEFAULT_MAX_OUTPUT_TOKENS_CAP;
    return Math.min(modelMax, cap);
}

/**
 * Resolves reasoning capabilities for any model using:
 * 1. In-memory dynamic catalog (from models.dev cache)
 * 2. Bundled MODEL_REASONING database (extracted from models.dev)
 * 3. Normalized fuzzy matching
 * 4. Generic regex heuristics for custom / local models
 */
export function resolveModelReasoning(model: string): ModelReasoningSpec {
    if (!model) return { reasoning: false };

    // 1. Exact match in dynamic catalog
    if (DYNAMIC_MODELS_CATALOG[model]) {
        return DYNAMIC_MODELS_CATALOG[model]!;
    }

    // 2. Exact match in bundled baseline
    if (MODEL_REASONING[model]) {
        return MODEL_REASONING[model]!;
    }

    const normalized = normalizeModelName(model);
    if (!normalized) return { reasoning: false };

    // 3. Normalized match in dynamic catalog (O(1))
    const dynamicSpec = NORMALIZED_DYNAMIC_CATALOG.get(normalized);
    if (dynamicSpec) {
        return dynamicSpec;
    }

    // 4. Normalized match in bundled baseline (O(1))
    const bundledSpec = NORMALIZED_MODEL_REASONING.get(normalized);
    if (bundledSpec) {
        return bundledSpec;
    }

    // 5. Fallback heuristics for unlisted or fine-tuned models
    const lower = model.toLowerCase();

    // GPT-5 Pro models
    if (/gpt-5.*-pro\b/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['high'] }],
            modernTokenParam: true,
        };
    }

    // GPT-5.2+ and Codex-Max models
    if (/(?:gpt-5\.[2-9]|gpt-5\.1-codex-max\b)/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] }],
            modernTokenParam: true,
        };
    }

    // GPT-5.1 models
    if (/gpt-5\.1\b/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high'] }],
            modernTokenParam: true,
        };
    }

    // Base GPT-5 models
    if (/gpt-5\b/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['minimal', 'low', 'medium', 'high'] }],
            modernTokenParam: true,
        };
    }

    // Early o1 models (o1-mini, o1-preview) - do NOT support reasoning_effort parameter!
    if (/(?:^|[\/_\s:])(?:o1-mini|o1-preview)(?:-|\b)/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [],
            modernTokenParam: true,
        };
    }

    // o-series reasoning models (o1, o3, o4-mini)
    if (/(?:^|[\/_\s:])(?:o1|o3|o4)(?:-|\b)/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
            modernTokenParam: true,
        };
    }

    // Intrinsic reasoning models (DeepSeek-R1, QwQ, thinking tags) - NO request effort param!
    if (/(?:deepseek.*(?:r1|reasoner)|qwq|thinking)/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [],
            interleaved: { field: 'reasoning_content' },
            modernTokenParam: false,
        };
    }

    // MiniMax M3.1 models (always-on adaptive thinking with tunable effort and interleaved reasoning_content)
    if (/minimax.*m3\.1/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }],
            interleaved: { field: 'reasoning_content' },
            contextLength: 1_000_000,
            modernTokenParam: false,
        };
    }

    // MiniMax M3 / M2.5 / M2.7 models with interleaved reasoning_content
    if (/minimax.*(?:m3|m2\.[57])/.test(lower)) {
        return {
            reasoning: true,
            reasoning_options: [],
            interleaved: { field: 'reasoning_content' },
            modernTokenParam: false,
        };
    }

    // Modern non-reasoning models (GPT-4o, GPT-4.1)
    if (/(?:gpt-4o|gpt-4\.1)/.test(lower)) {
        return {
            reasoning: false,
            modernTokenParam: true,
        };
    }

    return { reasoning: false, modernTokenParam: false };
}

/**
 * Extracts the effort option from a model specification if present.
 */
export function getEffortOption(spec: ModelReasoningSpec): { type: 'effort'; values: readonly string[] } | undefined {
    return spec.reasoning_options?.find(
        (opt): opt is { type: 'effort'; values: readonly string[] } => opt.type === 'effort'
    );
}

/**
 * Extracts the token budget option from a model specification if present.
 */
export function getBudgetOption(spec: ModelReasoningSpec): { type: 'budget_tokens'; min?: number; max?: number } | undefined {
    return spec.reasoning_options?.find(
        (opt): opt is { type: 'budget_tokens'; min?: number; max?: number } => opt.type === 'budget_tokens'
    );
}

/**
 * Resolves the default reasoning effort for a model based on its supported effort values.
 * Returns undefined if the model does not support effort levels.
 */
export function resolveDefaultEffort(effortOption?: { values: readonly string[] }): string | undefined {
    if (!effortOption || effortOption.values.length === 0) return undefined;
    const activeValues = effortOption.values.filter(v => v !== 'none');
    if (activeValues.length === 0) return undefined;
    if (activeValues.includes('medium')) return 'medium';
    return activeValues[0];
}

/**
 * Resolves the effort to use for a model, keeping `stored` when the model supports
 * it and otherwise falling back to the model's own default.
 * Returns undefined if the model does not support effort levels.
 */
export function reconcileEffort(supportedEfforts: readonly string[], stored?: string): string | undefined {
    if (!supportedEfforts || supportedEfforts.length === 0) return undefined;
    if (stored && supportedEfforts.includes(stored)) return stored;
    return resolveDefaultEffort({ values: supportedEfforts });
}

/**
 * Cycles to the next effort level in the supported efforts list.
 * Returns undefined if no efforts are supported.
 */
export function getNextEffort(supportedEfforts: readonly string[], currentEffort?: string): string | undefined {
    if (!supportedEfforts || supportedEfforts.length === 0) return undefined;
    const currentIndex = currentEffort ? supportedEfforts.indexOf(currentEffort) : -1;
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % supportedEfforts.length;
    return supportedEfforts[nextIndex];
}

/**
 * Unified model resolution function returning complete model information:
 * context length, reasoning status, supported effort options, token parameters, etc.
 */
export function resolveModel(model: string): ResolvedModel {
    const spec = resolveModelReasoning(model);
    const contextLength = spec.contextLength ?? resolveModelContextLength(model);
    const maxOutputTokens = parsePositiveTokenLimit(spec.maxOutputTokens) ?? resolveModelMaxOutputTokens(model);
    const effortOption = getEffortOption(spec);
    const supportedEfforts = effortOption ? [...effortOption.values] : [];
    const defaultEffort = resolveDefaultEffort(effortOption);

    return {
        name: model,
        contextLength,
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        reasoning: spec.reasoning,
        reasoningOptions: spec.reasoning_options ?? [],
        supportsEffort: supportedEfforts.length > 0,
        supportedEfforts,
        defaultEffort,
        supportsNoneEffort: supportedEfforts.includes("none"),
        modernTokenParam: spec.modernTokenParam ?? false,
        ...(spec.interleaved ? { interleaved: spec.interleaved } : {}),
    };
}

/**
 * Checks if a model produces reasoning / thinking.
 */
export function supportsThinking(model: string): boolean {
    const spec = resolveModelReasoning(model);
    return spec.reasoning;
}

/**
 * Checks if a model supports the reasoning_effort request parameter.
 */
export function supportsReasoningEffort(model: string): boolean {
    const spec = resolveModelReasoning(model);
    const effort = getEffortOption(spec);
    return !!effort && effort.values.length > 0;
}

/**
 * Checks if a model supports reasoning_effort: "none" (dual-mode reasoning).
 */
export function supportsNoneReasoningEffort(model: string): boolean {
    const spec = resolveModelReasoning(model);
    const effort = getEffortOption(spec);
    return effort?.values.includes("none") ?? false;
}

/**
 * Checks if a model requires modern token parameter naming (max_completion_tokens).
 */
export function isModernTokenModel(model: string): boolean {
    const spec = resolveModelReasoning(model);
    return spec.modernTokenParam ?? false;
}

/**
 * Checks if a baseUrl points to official OpenAI or Azure endpoints.
 */
export function isOpenAIEndpoint(baseUrl?: string): boolean {
    if (!baseUrl) return true;
    const lower = baseUrl.toLowerCase();
    return lower.includes("api.openai.com") || lower.includes(".openai.azure.com");
}

/**
 * Checks if a baseUrl or providerName targets OpenRouter.
 */
export function isOpenRouter(baseUrl?: string, providerName?: string): boolean {
    if (providerName?.toLowerCase().includes("openrouter")) return true;
    if (!baseUrl) return false;
    return baseUrl.toLowerCase().includes("openrouter.ai");
}
