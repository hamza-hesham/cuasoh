import type { AIProvider, ProviderConnectionConfig } from "./types.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAIProvider } from "./openai.js";
import { GeminiProvider } from "./gemini.js";
import { AnthropicProvider } from "./anthropic.js";

const providerRegistry: Record<string, AIProvider> = {
    ollama: new OllamaProvider(),
    openai: new OpenAIProvider(),
    gemini: new GeminiProvider(),
    anthropic: new AnthropicProvider(),
};

export function getProvider(name: string): AIProvider {
    const provider = providerRegistry[name];
    if (!provider) {
        throw new Error(`Unknown provider: ${name}. Available: ${Object.keys(providerRegistry).join(", ")}`);
    }
    return provider;
}

export function registerProvider(name: string, provider: AIProvider) {
    providerRegistry[name] = provider;
}

export function listProviders(): { name: string; displayName: string }[] {
    return Object.values(providerRegistry).map((p) => ({
        name: p.name,
        displayName: p.displayName,
    }));
}

export function isProviderConfigured(name: string, config?: ProviderConnectionConfig): boolean {
    const provider = providerRegistry[name];
    if (!provider) return false;
    return provider.isConfigured(config);
}

export function unregisterProvider(name: string): boolean {
    if (providerRegistry[name]) {
        delete providerRegistry[name];
        return true;
    }
    return false;
}
