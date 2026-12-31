import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fsSync from 'fs';

vi.mock('fs', { spy: true });
import {
    updateDynamicProviderRegistry,
    getRegistryProvider,
    listRegistryProviders,
    getRegistryProviderModels,
    getRegistryProviderModelType,
    resolveProviderBaseUrl,
    resolveProviderEnvVars,
    clearDynamicProviderRegistry,
    getDynamicProviderRegistrySize,
    KNOWN_PROVIDER_BASE_URLS,
} from '../providerRegistry.js';
import {
    getAvailablePresets,
    detectEnvForProvider,
    defaultBaseUrlFor,
    FEATURED_PRESETS,
} from '../providerSetup.js';

describe('providerRegistry', () => {
    beforeEach(() => {
        clearDynamicProviderRegistry();
    });

    afterEach(() => {
        clearDynamicProviderRegistry();
    });

    it('indexes providers and models from models.dev payload', () => {
        const mockApiJson = {
            mistral: {
                id: 'mistral',
                name: 'Mistral AI',
                env: ['MISTRAL_API_KEY'],
                doc: 'https://docs.mistral.ai',
                models: {
                    'mistral-large-latest': { id: 'mistral-large-latest' },
                    'codestral-latest': { id: 'codestral-latest' },
                },
            },
            friendli: {
                id: 'friendli',
                name: 'Friendli',
                api: 'https://api.friendli.ai/serverless/v1',
                env: ['FRIENDLI_TOKEN'],
                npm: '@ai-sdk/openai-compatible',
                models: {
                    'meta-llama/Llama-3-70B': { id: 'meta-llama/Llama-3-70B' },
                },
            },
        };

        updateDynamicProviderRegistry(mockApiJson);

        expect(getDynamicProviderRegistrySize()).toBe(2);

        const mistral = getRegistryProvider('mistral');
        expect(mistral).toBeDefined();
        expect(mistral?.name).toBe('Mistral AI');
        expect(mistral?.baseUrl).toBe(KNOWN_PROVIDER_BASE_URLS['mistral']);
        expect(mistral?.envVars).toEqual(['MISTRAL_API_KEY']);
        expect(mistral?.models).toEqual(['mistral-large-latest', 'codestral-latest']);

        const friendli = getRegistryProvider('friendli');
        expect(friendli).toBeDefined();
        expect(friendli?.baseUrl).toBe('https://api.friendli.ai/serverless/v1');
        expect(friendli?.envVars).toEqual(['FRIENDLI_TOKEN']);
        expect(friendli?.isOpenAICompatible).toBe(true);
    });

    it('resolves aliases correctly', () => {
        const mockApiJson = {
            togetherai: {
                id: 'togetherai',
                name: 'Together AI',
                env: ['TOGETHER_API_KEY'],
                models: { 'meta-llama/Llama-3-70b': {} },
            },
            xai: {
                id: 'xai',
                name: 'xAI',
                env: ['XAI_API_KEY'],
                models: { 'grok-2': {} },
            },
        };

        updateDynamicProviderRegistry(mockApiJson);

        expect(getRegistryProvider('together')?.id).toBe('togetherai');
        expect(getRegistryProvider('grok')?.id).toBe('xai');
        expect(resolveProviderBaseUrl('together')).toBe(KNOWN_PROVIDER_BASE_URLS['togetherai']);
    });

    it('provides model lists for a provider', () => {
        const mockApiJson = {
            nebius: {
                id: 'nebius',
                name: 'Nebius Token Factory',
                api: 'https://api.tokenfactory.nebius.com/v1',
                models: {
                    'model-1': {},
                    'model-2': {},
                },
            },
        };

        updateDynamicProviderRegistry(mockApiJson);
        const models = getRegistryProviderModels('nebius');
        expect(models).toEqual(['model-1', 'model-2']);
    });

    it('detects environment keys dynamically for registry providers', () => {
        const originalEnv = { ...process.env };
        try {
            process.env.MISTRAL_API_KEY = 'mistral-secret-key';
            const mockApiJson = {
                mistral: {
                    id: 'mistral',
                    name: 'Mistral AI',
                    env: ['MISTRAL_API_KEY'],
                },
            };
            updateDynamicProviderRegistry(mockApiJson);

            const detected = detectEnvForProvider('mistral');
            expect(detected).toEqual({
                envKeyName: 'MISTRAL_API_KEY',
                envKeyValue: 'mistral-secret-key',
                baseUrl: 'https://api.mistral.ai/v1',
            });
        } finally {
            process.env = originalEnv;
        }
    });

    it('resolves defaultBaseUrlFor from registry when not a static preset', () => {
        const mockApiJson = {
            friendli: {
                id: 'friendli',
                name: 'Friendli',
                api: 'https://api.friendli.ai/serverless/v1',
            },
        };
        updateDynamicProviderRegistry(mockApiJson);

        expect(defaultBaseUrlFor('friendli')).toBe('https://api.friendli.ai/serverless/v1');
    });

    it('merges presets in getAvailablePresets with custom as number 3 in featured presets and skips non-OpenAI-compatible providers', () => {
        const mockApiJson = {
            anthropic: {
                id: 'anthropic',
                name: 'Anthropic',
                npm: '@ai-sdk/anthropic',
                models: { 'claude-sonnet-4': {} },
            },
            google: {
                id: 'google',
                name: 'Google',
                npm: '@ai-sdk/google',
                models: { 'gemini-2.5-pro': {} },
            },
            aimlapi: {
                id: 'aimlapi',
                name: 'AI/ML API',
                api: 'https://api.aimlapi.com/v1',
                models: { 'model-a': {} },
            },
            baseten: {
                id: 'baseten',
                name: 'Baseten',
                api: 'https://api.baseten.co/v1',
                models: { 'model-b': {} },
            },
        };

        updateDynamicProviderRegistry(mockApiJson);

        const presets = getAvailablePresets();
        // Starts with featured presets
        expect(presets.slice(0, FEATURED_PRESETS.length).map(p => p.name)).toEqual(FEATURED_PRESETS.map(p => p.name));

        // Number 3 in setup is custom (OpenAI-compatible)
        expect(presets[2].name).toBe('custom');

        // Includes dynamically injected OpenAI-compatible presets, excluding non-OpenAI-compatible ones
        const names = presets.map(p => p.name);
        expect(names).toContain('aimlapi');
        expect(names).toContain('baseten');
        expect(names).not.toContain('anthropic');
        expect(names).not.toContain('google');
        expect(names).not.toContain('gemini');
    });

    it('resolves known provider base URLs without synchronously reading models-dev.json', () => {
        vi.mocked(fsSync.existsSync).mockClear();
        vi.mocked(fsSync.readFileSync).mockClear();

        expect(resolveProviderBaseUrl('openrouter')).toBe(KNOWN_PROVIDER_BASE_URLS['openrouter']);
        expect(resolveProviderBaseUrl('grok')).toBe(KNOWN_PROVIDER_BASE_URLS['xai']);
        expect(fsSync.existsSync).not.toHaveBeenCalled();
        expect(fsSync.readFileSync).not.toHaveBeenCalled();
    });

    it('prefers dynamic registry baseUrl over static table once loaded', () => {
        updateDynamicProviderRegistry({
            openrouter: {
                id: 'openrouter',
                name: 'OpenRouter',
                api: 'https://custom.openrouter.example/v2',
            },
        });

        expect(resolveProviderBaseUrl('openrouter')).toBe('https://custom.openrouter.example/v2');
    });

    it('infers decision modelType across custom providers for unambiguous catalog decision IDs only', () => {
        updateDynamicProviderRegistry({
            opencode: {
                id: 'opencode',
                name: 'OpenCode',
                models: {
                    'jev-1.13-free': { type: 'decision', modalities: { output: ['text'] } },
                    'shared-id': { type: 'decision' },
                },
            },
            other: {
                id: 'other',
                name: 'Other',
                models: {
                    'shared-id': { type: 'chat' },
                    'plain-chat': { modalities: { output: ['text'] } },
                },
            },
        });

        expect(getRegistryProviderModelType('custom-proxy', 'jev-1.13-free')).toBe('decision');
        expect(getRegistryProviderModelType('custom-proxy', 'JEV-1.13-FREE')).toBe('decision');
        expect(getRegistryProviderModelType('custom-proxy', 'shared-id')).toBeUndefined();
        expect(getRegistryProviderModelType('custom-proxy', 'plain-chat')).toBeUndefined();
        expect(getRegistryProviderModels('other', 'decision')).toEqual([]);
        expect(getRegistryProviderModels('opencode', 'decision')).toEqual(['jev-1.13-free', 'shared-id']);
    });
});
