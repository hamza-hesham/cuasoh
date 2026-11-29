import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    updateDynamicModelCatalog,
    clearDynamicModelCatalog,
    resolveModelCost,
} from '../models.js';
import {
    calculateUsageCost,
    formatCost,
    isLocalProvider,
} from '../pricing.js';

describe('helpers/pricing', () => {
    beforeEach(() => {
        clearDynamicModelCatalog();
        updateDynamicModelCatalog({
            anthropic: {
                models: {
                    'claude-sonnet-4': {
                        limit: { context: 200000 },
                        cost: {
                            input: 3,
                            output: 15,
                            cache_read: 0.3,
                            cache_write: 3.75,
                            context_over_200k: {
                                input: 6,
                                output: 22.5,
                                cache_read: 0.6,
                                cache_write: 7.5,
                            },
                        },
                    },
                },
            },
            openai: {
                models: {
                    'gpt-4o': {
                        limit: { context: 128000 },
                        cost: {
                            input: 2.5,
                            output: 10,
                            cache_read: 1.25,
                        },
                    },
                    'o3-reason': {
                        limit: { context: 200000 },
                        cost: {
                            input: 2,
                            output: 10,
                            reasoning: 20,
                        },
                    },
                },
            },
            openrouter: {
                models: {
                    'anthropic/claude-sonnet-4': {
                        cost: {
                            input: 3.2,
                            output: 15.5,
                            cache_read: 0.32,
                        },
                    },
                },
            },
        });
    });

    afterEach(() => {
        clearDynamicModelCatalog();
    });

    it('resolves model costs with provider precedence and normalized fallback', () => {
        expect(resolveModelCost('claude-sonnet-4', 'anthropic')?.input).toBe(3);
        expect(resolveModelCost('anthropic/claude-sonnet-4', 'openrouter')?.input).toBe(3.2);
        expect(resolveModelCost('anthropic/claude-sonnet-4', 'custom')?.input).toBe(3);
        expect(resolveModelCost('GPT_4O', 'openai')?.input).toBe(2.5);
        expect(resolveModelCost('non-existent-model', 'openai')).toBeUndefined();
    });

    it('detects local providers (Ollama and localhost base URLs)', () => {
        expect(isLocalProvider('ollama')).toBe(true);
        expect(isLocalProvider('ollama', 'http://localhost:11434')).toBe(true);
        expect(isLocalProvider('custom', 'http://127.0.0.1:8080/v1')).toBe(true);
        expect(isLocalProvider('custom', 'http://mac-studio.local:8000/v1')).toBe(true);
        expect(isLocalProvider('ollama', 'https://ollama-cloud.example.com')).toBe(false);
        expect(isLocalProvider('openai', 'https://api.openai.com/v1')).toBe(false);
    });

    it('trusts provider_cost_usd when present and still computes cache savings', () => {
        const res = calculateUsageCost({
            model: 'gpt-4o',
            provider: 'openai',
            usage: {
                prompt_tokens: 1_000_000,
                completion_tokens: 100_000,
                total_tokens: 1_100_000,
                cached_tokens: 500_000,
                provider_cost_usd: 1.42,
            },
        });

        expect(res.costSource).toBe('provider');
        expect(res.costUsd).toBe(1.42);
        // 500k cached * (2.5 - 1.25) / 1M = 0.625
        expect(res.cacheSavingsUsd).toBeCloseTo(0.625, 6);
    });

    it('prices local providers at $0 with costSource=local', () => {
        const res = calculateUsageCost({
            model: 'qwen3:8b',
            provider: 'ollama',
            usage: {
                prompt_tokens: 50_000,
                completion_tokens: 10_000,
                total_tokens: 60_000,
            },
        });

        expect(res).toEqual({
            costUsd: 0,
            cacheSavingsUsd: 0,
            costSource: 'local',
        });
    });

    it('calculates uncached input, cache read, cache write, output, and cache savings from models.dev', () => {
        const res = calculateUsageCost({
            model: 'claude-sonnet-4',
            provider: 'anthropic',
            usage: {
                prompt_tokens: 100_000, // 50k uncached + 30k cache_read + 20k cache_write
                completion_tokens: 10_000,
                total_tokens: 110_000,
                cached_tokens: 30_000,
                cache_write_tokens: 20_000,
            },
        });

        // (50k * 3 + 30k * 0.3 + 20k * 3.75 + 10k * 15) / 1M
        // = (150_000 + 9_000 + 75_000 + 150_000) / 1_000_000 = 0.384
        expect(res.costSource).toBe('estimated');
        expect(res.costUsd).toBeCloseTo(0.384, 6);
        // 30k * (3 - 0.3) / 1M = 0.081
        expect(res.cacheSavingsUsd).toBeCloseTo(0.081, 6);
    });

    it('applies context_over_200k tier when prompt_tokens exceeds 200,000', () => {
        const res = calculateUsageCost({
            model: 'claude-sonnet-4',
            provider: 'anthropic',
            usage: {
                prompt_tokens: 250_000,
                completion_tokens: 10_000,
                total_tokens: 260_000,
                cached_tokens: 100_000,
            },
        });

        // (150k * 6 + 100k * 0.6 + 10k * 22.5) / 1M = (900k + 60k + 225k) / 1M = 1.185
        expect(res.costSource).toBe('estimated');
        expect(res.costUsd).toBeCloseTo(1.185, 6);
    });

    it('returns unknown when no catalog entry exists', () => {
        const res = calculateUsageCost({
            model: 'custom-unlisted',
            provider: 'custom-remote',
            baseUrl: 'https://api.example.com/v1',
            usage: {
                prompt_tokens: 1000,
                completion_tokens: 500,
                total_tokens: 1500,
            },
        });

        expect(res).toEqual({
            costUsd: undefined,
            cacheSavingsUsd: 0,
            costSource: 'unknown',
        });
    });

    it('applies distinct reasoning token rates when cost.reasoning is present', () => {
        const res = calculateUsageCost({
            model: 'o3-reason',
            provider: 'openai',
            usage: {
                prompt_tokens: 100_000,
                completion_tokens: 15_000,
                total_tokens: 115_000,
                reasoning_tokens: 5_000,
            },
        });

        // (100k * 2 + 10k * 10 + 5k * 20) / 1M = (200k + 100k + 100k) / 1M = 0.4
        expect(res.costSource).toBe('estimated');
        expect(res.costUsd).toBeCloseTo(0.4, 6);
    });

    it('zeros cacheSavingsUsd when provider_cost_usd is 0 and detects local OPENAI_BASE_URL', () => {
        const freeRes = calculateUsageCost({
            model: 'gpt-4o',
            provider: 'openai',
            usage: {
                prompt_tokens: 100_000,
                completion_tokens: 10_000,
                total_tokens: 110_000,
                cached_tokens: 50_000,
                provider_cost_usd: 0,
            },
        });
        expect(freeRes).toEqual({
            costUsd: 0,
            cacheSavingsUsd: 0,
            costSource: 'provider',
        });

        const prevOpenAiBase = process.env.OPENAI_BASE_URL;
        try {
            process.env.OPENAI_BASE_URL = 'http://localhost:8000/v1';
            expect(isLocalProvider('openai')).toBe(true);
            const localRes = calculateUsageCost({
                model: 'gpt-4o',
                provider: 'openai',
                usage: {
                    prompt_tokens: 10_000,
                    completion_tokens: 1_000,
                    total_tokens: 11_000,
                },
            });
            expect(localRes).toEqual({
                costUsd: 0,
                cacheSavingsUsd: 0,
                costSource: 'local',
            });
        } finally {
            if (prevOpenAiBase === undefined) delete process.env.OPENAI_BASE_URL;
            else process.env.OPENAI_BASE_URL = prevOpenAiBase;
        }
    });

    it('formats costs cleanly across magnitudes and compact mode', () => {
        expect(formatCost(undefined)).toBe('—');
        expect(formatCost(-1)).toBe('—');
        expect(formatCost(0)).toBe('$0.00');
        expect(formatCost(0.00004)).toBe('<$0.0001');
        expect(formatCost(0.00004, { compact: true })).toBe('<$0.001');
        expect(formatCost(0.0002, { compact: true })).toBe('<$0.001');
        expect(formatCost(0.0042)).toBe('$0.0042');
        expect(formatCost(0.0042, { compact: true })).toBe('$0.004');
        expect(formatCost(1.234)).toBe('$1.23');
        expect(formatCost(125.67, { compact: true })).toBe('$126');
    });
});
