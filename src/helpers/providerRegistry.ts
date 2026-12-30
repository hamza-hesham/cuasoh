import * as path from 'path';
import * as fsSync from 'fs';
import { getCacheDir } from '../state/paths.js';
import type { ModelPurpose, ModelType } from '../providers/types.js';
import { filterModelsByPurpose, inferModelType } from './modelTypes.js';

export interface RegistryProviderInfo {
    id: string;
    name: string;
    baseUrl?: string;
    envVars: string[];
    docUrl?: string;
    isOpenAICompatible: boolean;
    models: string[];
    modelTypes?: Record<string, ModelType>;
    npm?: string;
    description?: string;
}

/**
 * Standard fallback base URLs for notable providers whose NPM sdk entries
 * do not declare an explicit 'api' parameter in models.dev.
 */
export const KNOWN_PROVIDER_BASE_URLS: Record<string, string> = {
    'openai': 'https://api.openai.com/v1',
    'openrouter': 'https://openrouter.ai/api/v1',
    'vercel': 'https://ai-gateway.vercel.sh/v1',
    'groq': 'https://api.groq.com/openai/v1',
    'deepseek': 'https://api.deepseek.com/v1',
    'mistral': 'https://api.mistral.ai/v1',
    'xai': 'https://api.x.ai/v1',
    'togetherai': 'https://api.together.xyz/v1',
    'together': 'https://api.together.xyz/v1',
    'cerebras': 'https://api.cerebras.ai/v1',
    'perplexity': 'https://api.perplexity.ai',
    'cohere': 'https://api.cohere.com/v2',
    'fireworks': 'https://api.fireworks.ai/inference/v1',
    'fireworks-ai': 'https://api.fireworks.ai/inference/v1',
    'deepinfra': 'https://api.deepinfra.com/v1/openai',
    'sambanova': 'https://api.sambanova.ai/v1',
    'ollama': 'http://localhost:11434',
};

export const KNOWN_PROVIDER_DESCRIPTIONS: Record<string, string> = {
    'openai': 'GPT-6.2 Astra & Sol, GPT-6.1 Terra, Luna',
    'anthropic': 'Claude Fable 5.2, Opus/Sonnet/Haiku 5.5',
    'gemini': 'Gemini 4 Neon/Hydrogen/Carbon & 3.8 Flash',
    'google': 'Gemini 4 Neon/Hydrogen/Carbon & 3.8 Flash',
    'ollama': 'Local models (Llama 4, DeepSeek V4, Qwen)',
    'openrouter': 'Access 500+ models via unified API',
    'vercel': 'Vercel AI Gateway (400+ unified models)',
    'groq': 'Fast Qwen3.8, GPT-OSS & Llama inference',
    'deepseek': 'DeepSeek-V4 Pro & DeepSeek-V4.1 Flash',
    'xai': 'Grok 4.7, Grok 4.20 & Grok Imagine models',
    'mistral': 'Mistral Large 4, Small 4 & Devstral 2',
    'togetherai': 'Fast Kimi K3.1, DeepSeek-V4.1 & GLM-5.3',
    'cerebras': 'Ultra-fast Qwen3.8 & GPT-OSS on CS-3',
    'fireworks-ai': 'Fast DeepSeek-V4.1, Kimi K3.1 & GLM-5.3',
    'perplexity': 'Sonar Pro, Reasoning Pro & Deep Research',
    'cohere': 'Command A+, Command A & North Mini Code',
    'sambanova': 'Fast GLM-5.3, MiniMax-M3.1 & Gemma 4',
    'deepinfra': 'Cost-effective Qwen4 Max & DeepSeek-V4.1',
};

const PROVIDER_ALIASES: Record<string, string> = {
    'together': 'togetherai',
    'fireworks': 'fireworks-ai',
    'grok': 'xai',
};

let DYNAMIC_PROVIDER_REGISTRY: Map<string, RegistryProviderInfo> = new Map();
let GLOBAL_DECISION_MODEL_IDS: Set<string> = new Set();
let REGISTRY_LOADED = false;

function cleanModelSample(modelId: string): string {
    const parts = modelId.split('/');
    return parts[parts.length - 1] ?? modelId;
}

function generateDescription(id: string, p: { name?: string; doc?: string; models?: Record<string, any> }): string {
    const idLower = id.toLowerCase();
    if (KNOWN_PROVIDER_DESCRIPTIONS[idLower]) {
        return KNOWN_PROVIDER_DESCRIPTIONS[idLower];
    }
    const modelKeys = p.models ? Object.keys(p.models) : [];
    if (modelKeys.length > 0) {
        const samples = modelKeys.slice(0, 2).map(cleanModelSample).join(', ');
        return `${modelKeys.length} models (e.g. ${samples})`;
    }
    if (p.doc) {
        return p.doc;
    }
    return 'Public LLM provider';
}

/**
 * Parses and indexes a models.dev JSON payload into the in-memory provider registry.
 */
export function updateDynamicProviderRegistry(apiJson: Record<string, any>): void {
    if (!apiJson || typeof apiJson !== 'object') return;
    const nextRegistry = new Map<string, RegistryProviderInfo>();
    const decisionModelIds = new Set<string>();
    const nonDecisionModelIds = new Set<string>();

    for (const [providerKey, providerData] of Object.entries(apiJson)) {
        if (!providerData || typeof providerData !== 'object') continue;

        const id = (providerData.id || providerKey).trim();
        const idLower = id.toLowerCase();
        const name = (providerData.name || id).trim();
        const explicitApi = providerData.api?.trim();
        const baseUrl = explicitApi || KNOWN_PROVIDER_BASE_URLS[idLower] || undefined;
        const envVars = Array.isArray(providerData.env)
            ? providerData.env.filter(Boolean)
            : (typeof providerData.env === 'string' && providerData.env ? [providerData.env] : []);
        const docUrl = providerData.doc || undefined;
        const npm = providerData.npm || undefined;
        const isOpenAICompatible = npm === '@ai-sdk/openai-compatible'
            || !npm
            || npm.includes('openai')
            || !!KNOWN_PROVIDER_BASE_URLS[idLower];
        const models = providerData.models && typeof providerData.models === 'object'
            ? Object.keys(providerData.models)
            : [];
        const modelTypes: Record<string, ModelType> = {};
        if (providerData.models && typeof providerData.models === 'object') {
            for (const [modelId, modelMeta] of Object.entries(providerData.models)) {
                const { modelType } = inferModelType(modelMeta);
                if (modelType) {
                    modelTypes[modelId] = modelType;
                    const normModelId = modelId.toLowerCase();
                    if (modelType === 'decision') {
                        decisionModelIds.add(normModelId);
                    } else {
                        nonDecisionModelIds.add(normModelId);
                    }
                }
            }
        }
        const description = generateDescription(id, providerData);

        const info: RegistryProviderInfo = {
            id,
            name,
            baseUrl,
            envVars,
            docUrl,
            isOpenAICompatible,
            models,
            ...(Object.keys(modelTypes).length > 0 ? { modelTypes } : {}),
            npm,
            description,
        };

        nextRegistry.set(idLower, info);
        // Also map under canonical providerKey if different
        if (providerKey.toLowerCase() !== idLower) {
            nextRegistry.set(providerKey.toLowerCase(), info);
        }
    }

    DYNAMIC_PROVIDER_REGISTRY = nextRegistry;
    GLOBAL_DECISION_MODEL_IDS = new Set(
        Array.from(decisionModelIds).filter((id) => !nonDecisionModelIds.has(id)),
    );
    REGISTRY_LOADED = true;
}

/**
 * Lazy synchronous initialization: loads ~/.lite-code/core/cache/models-dev.json
 * if present on disk, ensuring instant provider availability.
 */
export function ensureRegistryLoaded(): void {
    if (REGISTRY_LOADED && DYNAMIC_PROVIDER_REGISTRY.size > 0) return;
    try {
        const cacheFile = path.join(getCacheDir(), 'models-dev.json');
        if (fsSync.existsSync(cacheFile)) {
            const raw = fsSync.readFileSync(cacheFile, 'utf-8');
            const parsed = JSON.parse(raw);
            updateDynamicProviderRegistry(parsed);
        }
    } catch {
        // Fall back gracefully if disk cache missing or invalid
    } finally {
        REGISTRY_LOADED = true;
    }
}

/**
 * Retrieves a provider from the dynamic registry by its identifier.
 */
export function getRegistryProvider(id: string): RegistryProviderInfo | undefined {
    if (!id) return undefined;
    ensureRegistryLoaded();
    const norm = id.toLowerCase().trim();
    const alias = PROVIDER_ALIASES[norm];
    if (alias) {
        return DYNAMIC_PROVIDER_REGISTRY.get(alias);
    }
    return DYNAMIC_PROVIDER_REGISTRY.get(norm);
}

/**
 * Returns a deduplicated array of all registered providers.
 */
export function listRegistryProviders(): RegistryProviderInfo[] {
    ensureRegistryLoaded();
    const seen = new Set<string>();
    const result: RegistryProviderInfo[] = [];
    for (const info of DYNAMIC_PROVIDER_REGISTRY.values()) {
        const key = info.id.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            result.push(info);
        }
    }
    return result;
}

/**
 * Returns the normalized model type from the dynamic registry, if known.
 */
export function getRegistryProviderModelType(providerId: string, modelId: string): ModelType | undefined {
    const info = getRegistryProvider(providerId);
    const providerSpecific = info?.modelTypes?.[modelId];
    if (providerSpecific) return providerSpecific;
    if (modelId) {
        ensureRegistryLoaded();
        if (GLOBAL_DECISION_MODEL_IDS.has(modelId.toLowerCase())) {
            return 'decision';
        }
    }
    return undefined;
}

/**
 * Returns model names associated with a provider in the registry, optionally filtered by purpose.
 */
export function getRegistryProviderModels(providerId: string, purpose?: ModelPurpose): string[] {
    const info = getRegistryProvider(providerId);
    if (!info) return [];
    if (!purpose || purpose === 'all') {
        return info.models;
    }
    const typed = info.models.map((name) => ({
        name,
        modelType: info.modelTypes?.[name],
    }));
    return filterModelsByPurpose(typed, purpose).map((m) => m.name);
}

/**
 * Resolves the default base URL for a provider from registry or fallback table.
 */
export function resolveProviderBaseUrl(providerId: string): string | undefined {
    if (!providerId) return undefined;
    const norm = providerId.toLowerCase().trim();
    const alias = PROVIDER_ALIASES[norm];
    if (REGISTRY_LOADED) {
        const info = DYNAMIC_PROVIDER_REGISTRY.get(alias ?? norm);
        if (info?.baseUrl) return info.baseUrl;
    }
    const known = KNOWN_PROVIDER_BASE_URLS[norm] || (alias ? KNOWN_PROVIDER_BASE_URLS[alias] : undefined);
    if (known) return known;
    const info = getRegistryProvider(providerId);
    return info?.baseUrl;
}

/**
 * Resolves the expected environment variable names for a provider.
 */
export function resolveProviderEnvVars(providerId: string): string[] {
    const info = getRegistryProvider(providerId);
    return info?.envVars ?? [];
}

/**
 * Clears in-memory registry (useful for unit tests).
 */
export function clearDynamicProviderRegistry(): void {
    DYNAMIC_PROVIDER_REGISTRY.clear();
    GLOBAL_DECISION_MODEL_IDS.clear();
    REGISTRY_LOADED = false;
}

/**
 * Returns the number of indexed providers in memory.
 */
export function getDynamicProviderRegistrySize(): number {
    ensureRegistryLoaded();
    return new Set(Array.from(DYNAMIC_PROVIDER_REGISTRY.values()).map(p => p.id.toLowerCase())).size;
}
