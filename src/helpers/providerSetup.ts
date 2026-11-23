import type { AppConfig } from '../config.js';
import {
    KNOWN_PROVIDER_DESCRIPTIONS,
    resolveProviderBaseUrl,
    resolveProviderEnvVars,
    listRegistryProviders,
} from './providerRegistry.js';

export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';

export function defaultBaseUrlFor(providerName: string): string {
    const norm = providerName.toLowerCase();
    switch (norm) {
        case 'ollama':
            return DEFAULT_OLLAMA_BASE_URL;
        case 'openrouter':
            return DEFAULT_OPENROUTER_BASE_URL;
        case 'groq':
            return DEFAULT_GROQ_BASE_URL;
        case 'deepseek':
            return DEFAULT_DEEPSEEK_BASE_URL;
        case 'openai':
            return DEFAULT_OPENAI_BASE_URL;
        default: {
            const resolved = resolveProviderBaseUrl(norm);
            if (resolved) {
                return resolved;
            }
            return DEFAULT_OPENAI_BASE_URL;
        }
    }
}

export interface DetectedEnvInfo {
    envKeyName: string;
    envKeyValue: string;
    baseUrl?: string;
}

export function detectEnvForProvider(providerName: string): DetectedEnvInfo | null {
    const norm = providerName.toLowerCase();
    if (norm === 'anthropic' && process.env.ANTHROPIC_API_KEY) {
        return { envKeyName: 'ANTHROPIC_API_KEY', envKeyValue: process.env.ANTHROPIC_API_KEY };
    }
    if (norm === 'openai' && process.env.OPENAI_API_KEY) {
        return {
            envKeyName: 'OPENAI_API_KEY',
            envKeyValue: process.env.OPENAI_API_KEY,
            ...(process.env.OPENAI_BASE_URL ? { baseUrl: process.env.OPENAI_BASE_URL } : {})
        };
    }
    if (norm === 'gemini' && (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)) {
        const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY!;
        const name = process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : 'GOOGLE_API_KEY';
        return { envKeyName: name, envKeyValue: key };
    }
    if (norm === 'openrouter' && process.env.OPENROUTER_API_KEY) {
        return { envKeyName: 'OPENROUTER_API_KEY', envKeyValue: process.env.OPENROUTER_API_KEY };
    }
    if (norm === 'vercel' && (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_AI_GATEWAY_API_KEY)) {
        const key = (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_AI_GATEWAY_API_KEY)!;
        const name = process.env.AI_GATEWAY_API_KEY ? 'AI_GATEWAY_API_KEY' : 'VERCEL_AI_GATEWAY_API_KEY';
        return { envKeyName: name, envKeyValue: key, baseUrl: 'https://ai-gateway.vercel.sh/v1' };
    }
    if (norm === 'groq' && process.env.GROQ_API_KEY) {
        return { envKeyName: 'GROQ_API_KEY', envKeyValue: process.env.GROQ_API_KEY };
    }
    if (norm === 'deepseek' && process.env.DEEPSEEK_API_KEY) {
        return { envKeyName: 'DEEPSEEK_API_KEY', envKeyValue: process.env.DEEPSEEK_API_KEY };
    }
    if (norm === 'ollama' && process.env.OLLAMA_HOST) {
        return { envKeyName: 'OLLAMA_HOST', envKeyValue: process.env.OLLAMA_HOST, baseUrl: process.env.OLLAMA_HOST };
    }

    // Dynamic registry lookup
    const envVars = resolveProviderEnvVars(norm);
    const baseUrl = resolveProviderBaseUrl(norm);
    for (const envVar of envVars) {
        if (process.env[envVar]) {
            return {
                envKeyName: envVar,
                envKeyValue: process.env[envVar]!,
                ...(baseUrl ? { baseUrl } : {}),
            };
        }
    }

    // Fallback heuristic: <NAME>_API_KEY
    const fallbackEnv = `${norm.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
    if (process.env[fallbackEnv]) {
        return {
            envKeyName: fallbackEnv,
            envKeyValue: process.env[fallbackEnv]!,
            ...(baseUrl ? { baseUrl } : {}),
        };
    }

    return null;
}

export function maskKey(key: string): string {
    if (!key) return '';
    if (key.length <= 8) return '••••••••';
    return `${key.slice(0, 4)}••••••••${key.slice(-4)}`;
}

export interface ProviderPreset {
    name: string;
    displayName: string;
    isCustom?: boolean | undefined;
    defaultBaseUrl?: string | undefined;
    description?: string | undefined;
}

export const WIZARD_PRESETS: ProviderPreset[] = [
    { name: 'anthropic', displayName: 'Anthropic', description: KNOWN_PROVIDER_DESCRIPTIONS['anthropic'] },
    { name: 'openai', displayName: 'OpenAI', description: KNOWN_PROVIDER_DESCRIPTIONS['openai'] },
    { name: 'gemini', displayName: 'Google Gemini', description: KNOWN_PROVIDER_DESCRIPTIONS['gemini'] },
    { name: 'ollama', displayName: 'Ollama', description: KNOWN_PROVIDER_DESCRIPTIONS['ollama'], defaultBaseUrl: DEFAULT_OLLAMA_BASE_URL },
    { name: 'custom', displayName: 'Custom (OpenAI-compatible)', description: 'LocalAI, vLLM, LM Studio, etc.', isCustom: true },
    { name: 'openrouter', displayName: 'OpenRouter', description: KNOWN_PROVIDER_DESCRIPTIONS['openrouter'], isCustom: true, defaultBaseUrl: DEFAULT_OPENROUTER_BASE_URL },
    { name: 'vercel', displayName: 'Vercel AI Gateway', description: KNOWN_PROVIDER_DESCRIPTIONS['vercel'], isCustom: true, defaultBaseUrl: 'https://ai-gateway.vercel.sh/v1' },
    { name: 'groq', displayName: 'Groq', description: KNOWN_PROVIDER_DESCRIPTIONS['groq'], isCustom: true, defaultBaseUrl: DEFAULT_GROQ_BASE_URL },
    { name: 'deepseek', displayName: 'DeepSeek', description: KNOWN_PROVIDER_DESCRIPTIONS['deepseek'], isCustom: true, defaultBaseUrl: DEFAULT_DEEPSEEK_BASE_URL },
];

export const FEATURED_PRESETS: ProviderPreset[] = [
    { name: 'anthropic', displayName: 'Anthropic', description: KNOWN_PROVIDER_DESCRIPTIONS['anthropic'] },
    { name: 'openai', displayName: 'OpenAI', description: KNOWN_PROVIDER_DESCRIPTIONS['openai'] },
    { name: 'gemini', displayName: 'Google Gemini', description: KNOWN_PROVIDER_DESCRIPTIONS['gemini'] },
    { name: 'ollama', displayName: 'Ollama', description: KNOWN_PROVIDER_DESCRIPTIONS['ollama'], defaultBaseUrl: DEFAULT_OLLAMA_BASE_URL },
    { name: 'custom', displayName: 'Custom (OpenAI-compatible)', description: 'LocalAI, vLLM, LM Studio, etc.', isCustom: true },
    { name: 'openrouter', displayName: 'OpenRouter', description: KNOWN_PROVIDER_DESCRIPTIONS['openrouter'], isCustom: true, defaultBaseUrl: DEFAULT_OPENROUTER_BASE_URL },
    { name: 'vercel', displayName: 'Vercel AI Gateway', description: KNOWN_PROVIDER_DESCRIPTIONS['vercel'], isCustom: true, defaultBaseUrl: 'https://ai-gateway.vercel.sh/v1' },
    { name: 'groq', displayName: 'Groq', description: KNOWN_PROVIDER_DESCRIPTIONS['groq'], isCustom: true, defaultBaseUrl: DEFAULT_GROQ_BASE_URL },
    { name: 'deepseek', displayName: 'DeepSeek', description: KNOWN_PROVIDER_DESCRIPTIONS['deepseek'], isCustom: true, defaultBaseUrl: DEFAULT_DEEPSEEK_BASE_URL },
    { name: 'mistral', displayName: 'Mistral AI', description: KNOWN_PROVIDER_DESCRIPTIONS['mistral'], isCustom: true, defaultBaseUrl: 'https://api.mistral.ai/v1' },
    { name: 'xai', displayName: 'xAI (Grok)', description: KNOWN_PROVIDER_DESCRIPTIONS['xai'], isCustom: true, defaultBaseUrl: 'https://api.x.ai/v1' },
    { name: 'togetherai', displayName: 'Together AI', description: KNOWN_PROVIDER_DESCRIPTIONS['togetherai'], isCustom: true, defaultBaseUrl: 'https://api.together.xyz/v1' },
    { name: 'cerebras', displayName: 'Cerebras', description: KNOWN_PROVIDER_DESCRIPTIONS['cerebras'], isCustom: true, defaultBaseUrl: 'https://api.cerebras.ai/v1' },
    { name: 'fireworks-ai', displayName: 'Fireworks AI', description: KNOWN_PROVIDER_DESCRIPTIONS['fireworks-ai'], isCustom: true, defaultBaseUrl: 'https://api.fireworks.ai/inference/v1' },
    { name: 'perplexity', displayName: 'Perplexity', description: KNOWN_PROVIDER_DESCRIPTIONS['perplexity'], isCustom: true, defaultBaseUrl: 'https://api.perplexity.ai' },
    { name: 'cohere', displayName: 'Cohere', description: KNOWN_PROVIDER_DESCRIPTIONS['cohere'], isCustom: true, defaultBaseUrl: 'https://api.cohere.com/v2' },
];

/**
 * Returns all available provider presets by combining featured providers with the dynamic
 * provider registry (populated from models.dev), concluding with the Custom fallback option.
 */
export function getAvailablePresets(): ProviderPreset[] {
    const featuredNames = new Set(FEATURED_PRESETS.map((p) => p.name.toLowerCase()));

    const dynamicPresets: ProviderPreset[] = [];
    const registryProviders = listRegistryProviders();

    for (const reg of registryProviders) {
        const idLower = reg.id.toLowerCase();
        if (featuredNames.has(idLower)) continue;

        dynamicPresets.push({
            name: reg.id,
            displayName: reg.name,
            isCustom: true,
            defaultBaseUrl: reg.baseUrl || DEFAULT_OPENAI_BASE_URL,
            ...(reg.description ? { description: reg.description } : {}),
        });
    }

    dynamicPresets.sort((a, b) => a.displayName.localeCompare(b.displayName));

    return [
        ...FEATURED_PRESETS,
        ...dynamicPresets,
    ];
}

/**
 * Ensure that `existingConfig` has a `providers` map and a slot for
 * `providerName`. Used by first-run SetupWizard, which builds the
 * initial config from scratch.
 */
export function withProviderEntry(
    existingConfig: AppConfig | null | undefined,
    providerName: string,
): AppConfig {
    const base: AppConfig = existingConfig
        ? { ...existingConfig, providers: { ...(existingConfig.providers ?? {}) } }
        : {
            activeProvider: providerName,
            model: '',
            providers: {},
        };
    base.providers = base.providers ?? {};
    base.providers[providerName] = base.providers[providerName] ?? {};
    return base;
}
