import { describe, it, expect, beforeEach } from 'vitest';
import {
    DEFAULT_MAX_OUTPUT_TOKENS_CAP,
    normalizeModelName,
    getInterleavedField,
    resolveModelReasoning,
    resolveModelContextLength,
    getModelContextLength,
    resolveModelMaxOutputTokens,
    getModelMaxOutputTokens,
    resolveMaxTokens,
    resolveModel,
    supportsThinking,
    supportsReasoningEffort,
    supportsNoneReasoningEffort,
    isModernTokenModel,
    isModernTokenModelName,
    isOpenAIEndpoint,
    isOpenRouter,
    updateDynamicModelCatalog,
    clearDynamicModelCatalog,
    getDynamicModelCatalogSize,
    getNextEffort,
    reconcileEffort,
} from '../models.js';

describe('helpers/models', () => {
    beforeEach(() => {
        clearDynamicModelCatalog();
    });

    describe('normalizeModelName', () => {
        it('normalizes casing and delimiters', () => {
            expect(normalizeModelName('GPT-4o-Mini')).toBe('gpt4omini');
            expect(normalizeModelName('openai/gpt-4.1')).toBe('openaigpt4.1');
            expect(normalizeModelName('deepseek:r1_14b')).toBe('deepseekr114b');
            expect(normalizeModelName('')).toBe('');
        });
    });

    describe('dynamic catalog management', () => {
        it('updates, counts, and clears dynamic catalog', () => {
            expect(getDynamicModelCatalogSize()).toBe(0);

            updateDynamicModelCatalog({
                myprovider: {
                    models: {
                        'custom-model': {
                            reasoning: true,
                            reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
                            limit: { context: 65536 },
                        },
                    },
                },
            });

            // Stores both 'custom-model' and 'myprovider/custom-model'
            expect(getDynamicModelCatalogSize()).toBe(2);

            const resolved = resolveModel('custom-model');
            expect(resolved.reasoning).toBe(true);
            expect(resolved.contextLength).toBe(65536);
            expect(resolved.supportsEffort).toBe(true);
            expect(resolved.defaultEffort).toBe('low');

            clearDynamicModelCatalog();
            expect(getDynamicModelCatalogSize()).toBe(0);
        });

        it('normalizes interleaved specs from models.dev object and boolean formats', () => {
            updateDynamicModelCatalog({
                deepseek: {
                    models: {
                        'deepseek-v4': {
                            reasoning: true,
                            interleaved: { field: 'reasoning_content' },
                            limit: { context: 128000 },
                        },
                        'deepseek-custom-bool': {
                            reasoning: true,
                            interleaved: true,
                            limit: { context: 64000 },
                        },
                        'non-interleaved': {
                            reasoning: true,
                            interleaved: false,
                            limit: { context: 64000 },
                        },
                        'empty-interleaved-field': {
                            reasoning: true,
                            interleaved: { field: '   ' },
                            limit: { context: 64000 },
                        },
                        'merged-bool-then-field': {
                            reasoning: true,
                            interleaved: true,
                            limit: { context: 64000 },
                        },
                        'merged-field-then-bool': {
                            reasoning: true,
                            interleaved: { field: 'reasoning_content' },
                            limit: { context: 64000 },
                        },
                    },
                },
                proxy: {
                    models: {
                        'merged-bool-then-field': {
                            reasoning: true,
                            interleaved: { field: 'reasoning_content' },
                            limit: { context: 64000 },
                        },
                        'merged-field-then-bool': {
                            reasoning: true,
                            interleaved: true,
                            limit: { context: 64000 },
                        },
                    },
                },
            });

            expect(resolveModel('deepseek-v4').interleaved).toEqual({ field: 'reasoning_content' });
            expect(getInterleavedField(resolveModel('deepseek-v4').interleaved)).toBe('reasoning_content');
            expect(resolveModel('deepseek-custom-bool').interleaved).toBe(true);
            expect(getInterleavedField(resolveModel('deepseek-custom-bool').interleaved)).toBeUndefined();
            expect(resolveModel('non-interleaved').interleaved).toBeUndefined();
            expect(resolveModel('empty-interleaved-field').interleaved).toBeUndefined();
            expect(resolveModel('merged-bool-then-field').interleaved).toEqual({ field: 'reasoning_content' });
            expect(resolveModel('merged-field-then-bool').interleaved).toEqual({ field: 'reasoning_content' });
        });
    });

    describe('resolveModelContextLength', () => {
        it('resolves bundled context lengths', () => {
            expect(resolveModelContextLength('gpt-4o')).toBe(128000);
            expect(getModelContextLength('gpt-4o')).toBe(128000);
        });

        it('resolves context length via pre-normalized fuzzy match', () => {
            expect(resolveModelContextLength('GPT_4O')).toBe(128000);
            expect(resolveModelContextLength('openai:gpt-4o')).toBe(128000);
            expect(resolveModelContextLength('DEEPSEEK_CHAT')).toBe(1000000);
            expect(resolveModelContextLength('Claude-3-5-Sonnet-20241022')).toBe(200000);
        });

        it('resolves dynamic catalog context length via pre-normalized match', () => {
            updateDynamicModelCatalog({
                provider_x: {
                    models: {
                        'my-custom-model': {
                            limit: { context: 32768 },
                        },
                    },
                },
            });

            expect(resolveModelContextLength('MY_CUSTOM_MODEL')).toBe(32768);
            expect(resolveModelContextLength('provider-x/my-custom-model')).toBe(32768);
        });

        it('returns undefined for unknown models with no match', () => {
            expect(resolveModelContextLength('completely-unknown-model-xyz')).toBeUndefined();
        });
    });

    describe('resolveModelReasoning & heuristics', () => {
        it('detects o-series reasoning models', () => {
            const res = resolveModelReasoning('o3-mini');
            expect(res.reasoning).toBe(true);
            expect(supportsThinking('o3-mini')).toBe(true);
            expect(supportsReasoningEffort('o3-mini')).toBe(true);
        });

        it('detects deepseek-r1 intrinsic reasoning without effort parameter', () => {
            const res = resolveModelReasoning('deepseek-r1');
            expect(res.reasoning).toBe(true);
            expect(supportsReasoningEffort('deepseek-r1')).toBe(false);
            expect(res.interleaved).toEqual({ field: 'reasoning_content' });
        });

        it('detects dual-mode reasoning effort support (supports "none")', () => {
            const res = resolveModelReasoning('gpt-5.2');
            expect(res.reasoning).toBe(true);
            expect(supportsNoneReasoningEffort('gpt-5.2')).toBe(true);
        });

        it('detects o1-mini and o1-preview as reasoning models without effort parameter support', () => {
            const resMini = resolveModelReasoning('o1-mini');
            expect(resMini.reasoning).toBe(true);
            expect(supportsThinking('o1-mini')).toBe(true);
            expect(supportsReasoningEffort('o1-mini')).toBe(false);
            expect(isModernTokenModel('o1-mini')).toBe(true);

            const resPreview = resolveModelReasoning('o1-preview');
            expect(resPreview.reasoning).toBe(true);
            expect(supportsReasoningEffort('o1-preview')).toBe(false);
            expect(isModernTokenModel('o1-preview')).toBe(true);
        });

        it('does not assign modernTokenParam to legacy openai models in dynamic catalog', () => {
            updateDynamicModelCatalog({
                openai: {
                    models: {
                        'gpt-3.5-turbo': {
                            limit: { context: 16385 },
                        },
                        'gpt-4': {
                            limit: { context: 8192 },
                        },
                        'gpt-4o': {
                            limit: { context: 128000 },
                        },
                    },
                },
                proxy_provider: {
                    models: {
                        'gpt-4o': {
                            limit: { context: 128000 },
                        },
                    },
                },
            });

            expect(isModernTokenModel('gpt-3.5-turbo')).toBe(false);
            expect(isModernTokenModel('gpt-4')).toBe(false);
            // gpt-4o preserves modernTokenParam despite proxy_provider iterating after openai
            expect(isModernTokenModel('gpt-4o')).toBe(true);
        });

        it('identifies modern token models', () => {
            expect(isModernTokenModel('gpt-4o')).toBe(true);
            expect(isModernTokenModel('gpt-4.1')).toBe(true);
            expect(isModernTokenModel('gpt-3.5-turbo')).toBe(false);
        });

        it('handles delimiter boundaries correctly for tagged and prefixed model names', () => {
            // Colon delimiters (Ollama, tagged providers)
            expect(isModernTokenModelName('openai:o3-mini')).toBe(true);
            expect(isModernTokenModelName('ollama:gpt-4o')).toBe(true);
            expect(isModernTokenModelName('azure:o1')).toBe(true);
            expect(isModernTokenModelName('openai:o1-mini')).toBe(true);
            expect(isModernTokenModelName('openai:gpt-3.5-turbo')).toBe(false);
            expect(isModernTokenModelName('openai:gpt-4')).toBe(false);
            expect(isModernTokenModelName('openai:deepseek-r1')).toBe(false);

            // Underscore delimiters
            expect(isModernTokenModelName('custom_o3-mini')).toBe(true);
            expect(isModernTokenModelName('provider_gpt-4o')).toBe(true);

            // Whitespace delimiters
            expect(isModernTokenModelName('provider o1')).toBe(true);

            // Slash delimiters (OpenRouter style)
            expect(isModernTokenModelName('openai/o3-mini')).toBe(true);
            expect(isModernTokenModelName('openai/gpt-4o')).toBe(true);

            // Heuristic reasoning resolution with delimiters
            const o3Tagged = resolveModelReasoning('openai:o3-mini');
            expect(o3Tagged.reasoning).toBe(true);
            expect(supportsThinking('openai:o3-mini')).toBe(true);
            expect(supportsReasoningEffort('openai:o3-mini')).toBe(true);
            expect(isModernTokenModel('openai:o3-mini')).toBe(true);

            const o1MiniTagged = resolveModelReasoning('openai:o1-mini');
            expect(o1MiniTagged.reasoning).toBe(true);
            expect(supportsThinking('openai:o1-mini')).toBe(true);
            expect(supportsReasoningEffort('openai:o1-mini')).toBe(false);
            expect(isModernTokenModel('openai:o1-mini')).toBe(true);

            const o1PreviewTagged = resolveModelReasoning('ollama:o1-preview');
            expect(o1PreviewTagged.reasoning).toBe(true);
            expect(supportsReasoningEffort('ollama:o1-preview')).toBe(false);
            expect(isModernTokenModel('ollama:o1-preview')).toBe(true);

            const azureO1 = resolveModelReasoning('azure:o1');
            expect(azureO1.reasoning).toBe(true);
            expect(supportsReasoningEffort('azure:o1')).toBe(true);

            const customO3 = resolveModelReasoning('custom_o3-mini');
            expect(customO3.reasoning).toBe(true);
            expect(supportsReasoningEffort('custom_o3-mini')).toBe(true);
        });
    });

    describe('endpoint helpers', () => {
        it('identifies OpenAI endpoints', () => {
            expect(isOpenAIEndpoint(undefined)).toBe(true);
            expect(isOpenAIEndpoint('https://api.openai.com/v1')).toBe(true);
            expect(isOpenAIEndpoint('https://myresource.openai.azure.com')).toBe(true);
            expect(isOpenAIEndpoint('http://localhost:11434/v1')).toBe(false);
        });

        it('identifies OpenRouter endpoints', () => {
            expect(isOpenRouter('https://openrouter.ai/api/v1')).toBe(true);
            expect(isOpenRouter(undefined, 'openrouter')).toBe(true);
            expect(isOpenRouter('https://api.openai.com/v1', 'openai')).toBe(false);
        });
    });

    describe('getNextEffort', () => {
        it('returns undefined when supportedEfforts is empty or falsy', () => {
            expect(getNextEffort([])).toBeUndefined();
            expect(getNextEffort([] as string[], 'low')).toBeUndefined();
        });

        it('cycles to the next effort level sequentially', () => {
            const efforts = ['low', 'medium', 'high'] as const;
            expect(getNextEffort(efforts, 'low')).toBe('medium');
            expect(getNextEffort(efforts, 'medium')).toBe('high');
            expect(getNextEffort(efforts, 'high')).toBe('low');
        });

        it('wraps around to the first effort when at the end of the list', () => {
            const efforts = ['none', 'low', 'medium', 'high'] as const;
            expect(getNextEffort(efforts, 'high')).toBe('none');
            expect(getNextEffort(efforts, 'none')).toBe('low');
        });

        it('returns the first effort when currentEffort is undefined or not in the list', () => {
            const efforts = ['low', 'medium', 'high'] as const;
            expect(getNextEffort(efforts, undefined)).toBe('low');
            expect(getNextEffort(efforts, 'nonexistent')).toBe('low');
        });

        it('returns the same effort when there is only one option', () => {
            const efforts = ['high'] as const;
            expect(getNextEffort(efforts, 'high')).toBe('high');
            expect(getNextEffort(efforts, undefined)).toBe('high');
        });
    });

    describe('reconcileEffort', () => {
        it('returns undefined when the model supports no effort levels', () => {
            expect(reconcileEffort([])).toBeUndefined();
            expect(reconcileEffort([], 'low')).toBeUndefined();
        });

        it('keeps a stored effort the model actually supports', () => {
            const efforts = ['none', 'low', 'medium', 'high'] as const;
            expect(reconcileEffort(efforts, 'low')).toBe('low');
            expect(reconcileEffort(efforts, 'none')).toBe('none');
            expect(reconcileEffort(efforts, 'high')).toBe('high');
        });

        it('falls back to the default when stored is missing or unsupported', () => {
            const efforts = ['none', 'low', 'medium', 'high'] as const;
            expect(reconcileEffort(efforts, undefined)).toBe('medium');
            expect(reconcileEffort(efforts, 'minimal')).toBe('medium');
            expect(reconcileEffort(efforts, '')).toBe('medium');
            expect(reconcileEffort(efforts, 'LOW')).toBe('medium');
        });

        it('falls back to the first real level when medium is not offered', () => {
            expect(reconcileEffort(['low', 'high'], undefined)).toBe('low');
            expect(reconcileEffort(['high'], 'low')).toBe('high');
        });

        it('returns undefined for a list that only offers none', () => {
            expect(reconcileEffort(['none'], undefined)).toBeUndefined();
            expect(reconcileEffort(['none'], 'none')).toBe('none');
        });

        it('produces a value the cycling helper can round-trip', () => {
            const efforts = resolveModel('gpt-5.2').supportedEfforts;
            const seed = reconcileEffort(efforts, 'minimal');
            expect(seed).toBe('medium');

            const visited: string[] = [];
            let current: string | undefined = seed;
            for (let i = 0; i < efforts.length; i++) {
                visited.push(current!);
                current = getNextEffort(efforts, current);
            }
            expect(visited.every(e => efforts.includes(e))).toBe(true);
            expect(current).toBe(seed);
        });
    });

    describe('MiniMax fallback heuristics', () => {
        it('resolves MiniMax-M3.1-Flash effort levels, reasoning_content interleaving, and 1M context', () => {
            const m31 = resolveModel('minimaxai/minimax-m3.1-flash');
            expect(m31.reasoning).toBe(true);
            expect(m31.supportsEffort).toBe(true);
            expect(m31.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
            expect(m31.defaultEffort).toBe('medium');
            expect(m31.contextLength).toBe(1_000_000);
            expect(getInterleavedField(m31.interleaved)).toBe('reasoning_content');
            expect(m31.modernTokenParam).toBe(false);
        });

        it('resolves MiniMax M2.5/M2.7/M3 as interleaved reasoning_content without effort param', () => {
            const m27 = resolveModel('minimax-m2.7');
            expect(m27.reasoning).toBe(true);
            expect(m27.supportsEffort).toBe(false);
            expect(getInterleavedField(m27.interleaved)).toBe('reasoning_content');
        });
    });

    describe('maxOutputTokens parsing and resolveMaxTokens', () => {
        it('parses valid limit.output from models.dev and ignores non-positive or invalid values', () => {
            updateDynamicModelCatalog({
                deepinfra: {
                    models: {
                        'Qwen/Qwen4-35B-A3B': {
                            reasoning: true,
                            limit: { context: 262144, output: 65536 },
                        },
                        'output-only-model': {
                            limit: { output: 24576 },
                        },
                        'zero-output-model': {
                            limit: { context: 32768, output: 0 },
                        },
                        'negative-output-model': {
                            limit: { context: 32768, output: -1024 },
                        },
                        'nan-output-model': {
                            limit: { context: 32768, output: Number.NaN },
                        },
                    },
                },
            });

            expect(resolveModelMaxOutputTokens('Qwen/Qwen4-35B-A3B')).toBe(65536);
            expect(getModelMaxOutputTokens('Qwen/Qwen4-35B-A3B')).toBe(65536);
            expect(resolveModel('Qwen/Qwen4-35B-A3B').maxOutputTokens).toBe(65536);
            expect(resolveModelMaxOutputTokens('deepinfra/Qwen/Qwen4-35B-A3B')).toBe(65536);
            expect(resolveModelMaxOutputTokens('custom-proxy/Qwen/Qwen4-35B-A3B')).toBe(65536);
            expect(resolveModelMaxOutputTokens('output-only-model')).toBe(24576);
            expect(resolveModelMaxOutputTokens('zero-output-model')).toBeUndefined();
            expect(resolveModelMaxOutputTokens('negative-output-model')).toBeUndefined();
            expect(resolveModelMaxOutputTokens('nan-output-model')).toBeUndefined();
        });

        it('preserves canonical provider maxOutputTokens regardless of iteration order', () => {
            updateDynamicModelCatalog({
                anthropic: {
                    models: {
                        'claude-sonnet-4-5': {
                            reasoning: true,
                            limit: { context: 1000000, output: 64000 },
                        },
                    },
                },
                'snowflake-cortex': {
                    models: {
                        'claude-sonnet-4-5': {
                            reasoning: true,
                            limit: { context: 200000, output: 16384 },
                        },
                    },
                },
                'proxy-before-openai': {
                    models: {
                        'gpt-4o': {
                            limit: { context: 128000, output: 8192 },
                        },
                    },
                },
                openai: {
                    models: {
                        'gpt-4o': {
                            limit: { context: 128000, output: 16384 },
                        },
                    },
                },
            });

            expect(resolveModelMaxOutputTokens('claude-sonnet-4-5')).toBe(64000);
            expect(resolveModelMaxOutputTokens('claude-sonnet-4-5', 'snowflake-cortex')).toBe(16384);
            expect(resolveModelMaxOutputTokens('gpt-4o')).toBe(16384);
            expect(resolveModelMaxOutputTokens('gpt-4o', 'proxy-before-openai')).toBe(8192);
        });

        it('resolves bundled baseline maxOutputTokens even when dynamic catalog is empty', () => {
            expect(resolveModelMaxOutputTokens('gpt-5.1')).toBe(128000);
            expect(resolveModel('gpt-5.1').maxOutputTokens).toBe(128000);
            expect(resolveModelMaxOutputTokens('claude-sonnet-4-5')).toBe(64000);
            expect(resolveModelMaxOutputTokens('gemini-2.5-pro')).toBe(65536);
            expect(resolveModelMaxOutputTokens('completely-unknown-model-xyz')).toBeUndefined();
        });

        it('caps automatic defaults at DEFAULT_MAX_OUTPUT_TOKENS_CAP while respecting smaller limits and uncapped overrides', () => {
            updateDynamicModelCatalog({
                openai: {
                    models: {
                        'gpt-4o': { limit: { context: 128000, output: 16384 } },
                        'gpt-5.1': { reasoning: true, limit: { context: 400000, output: 128000 } },
                    },
                },
                deepinfra: {
                    models: {
                        'Qwen/Qwen4-35B-A3B': { reasoning: true, limit: { context: 262144, output: 65536 } },
                        'Qwen/Qwen4-Big': { reasoning: true, limit: { context: 262144, output: 131072 } },
                    },
                },
            });

            expect(DEFAULT_MAX_OUTPUT_TOKENS_CAP).toBe(65_536);

            // Smaller model limit is never inflated
            expect(resolveMaxTokens({ model: 'gpt-4o' })).toBe(16384);

            // Exact cap match
            expect(resolveMaxTokens({ model: 'Qwen/Qwen4-35B-A3B' })).toBe(65536);

            // Larger model limits are capped at 65536 by default
            expect(resolveMaxTokens({ model: 'gpt-5.1' })).toBe(65536);
            expect(resolveMaxTokens({ model: 'Qwen/Qwen4-Big' })).toBe(65536);

            // Unknown model returns undefined (no arbitrary hardcoded cap)
            expect(resolveMaxTokens({ model: 'unknown-custom-model' })).toBeUndefined();

            // Precedence: explicit > provider > modelMaxOutputTokens > catalog
            expect(
                resolveMaxTokens({
                    model: 'gpt-4o',
                    explicitMaxTokens: 100_000,
                    providerMaxTokens: 32_768,
                    modelMaxOutputTokens: 20_000,
                })
            ).toBe(100_000);

            expect(
                resolveMaxTokens({
                    model: 'gpt-4o',
                    providerMaxTokens: 32_768,
                    modelMaxOutputTokens: 20_000,
                })
            ).toBe(32_768);

            expect(
                resolveMaxTokens({
                    model: 'unknown-custom-model',
                    modelMaxOutputTokens: 96_000,
                })
            ).toBe(65_536);

            expect(
                resolveMaxTokens({
                    model: 'unknown-custom-model',
                    modelMaxOutputTokens: 12_000,
                })
            ).toBe(12_000);

            // Invalid overrides are ignored and fall through
            expect(
                resolveMaxTokens({
                    model: 'gpt-4o',
                    explicitMaxTokens: 0,
                    providerMaxTokens: -10,
                })
            ).toBe(16384);
        });
    });
});
