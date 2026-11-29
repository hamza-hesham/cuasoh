import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockOpenAIStream = vi.hoisted(() => vi.fn());
const mockAnthropicCreate = vi.hoisted(() => vi.fn());
const mockGeminiGenerateStream = vi.hoisted(() => vi.fn());

vi.mock('openai', () => {
    class MockOpenAI {
        chat = {
            completions: {
                create: mockOpenAIStream,
            },
        };
    }
    return { default: MockOpenAI, OpenAI: MockOpenAI };
});

vi.mock('@anthropic-ai/sdk', () => {
    class MockAnthropic {
        messages = {
            create: mockAnthropicCreate,
        };
    }
    return { default: MockAnthropic };
});

vi.mock('@google/genai', () => {
    class MockGoogleGenAI {
        models = {
            generateContentStream: mockGeminiGenerateStream,
        };
    }
    return { GoogleGenAI: MockGoogleGenAI };
});

import { OpenAIProvider } from '../openai.js';
import { AnthropicProvider } from '../anthropic.js';
import { GeminiProvider } from '../gemini.js';

describe('providers usage normalization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('extracts reasoning_tokens, cached_tokens, cache_write_tokens, and OpenRouter provider cost from OpenAI chunks', async () => {
        mockOpenAIStream.mockResolvedValueOnce((async function* () {
            yield {
                choices: [{ delta: { content: 'hi' }, finish_reason: null }],
            };
            yield {
                choices: [{ delta: {}, finish_reason: 'stop' }],
                usage: {
                    prompt_tokens: 1000,
                    completion_tokens: 300,
                    total_tokens: 1300,
                    prompt_tokens_details: {
                        cached_tokens: 200,
                        cache_write_tokens: 100,
                    },
                    completion_tokens_details: {
                        reasoning_tokens: 120,
                    },
                    cost: 0.0123,
                },
            };
        })());

        const provider = new OpenAIProvider();
        const usages = [];
        for await (const chunk of provider.chat({
            model: 'gpt-5.2',
            messages: [{ role: 'user', content: 'hi' }],
            config: { apiKey: 'sk-test' },
        })) {
            if (chunk.usage) usages.push(chunk.usage);
        }

        expect(usages).toHaveLength(1);
        expect(usages[0]).toEqual({
            prompt_tokens: 1000,
            completion_tokens: 300,
            total_tokens: 1300,
            cached_tokens: 200,
            cache_write_tokens: 100,
            reasoning_tokens: 120,
            provider_cost_usd: 0.0123,
        });
    });

    it('separates Anthropic cache_write_tokens and keeps prompt_tokens total consistent across message_start/message_delta', async () => {
        mockAnthropicCreate.mockResolvedValueOnce((async function* () {
            yield {
                type: 'message_start',
                message: {
                    usage: {
                        input_tokens: 500,
                        cache_read_input_tokens: 1000,
                        cache_creation_input_tokens: 250,
                        output_tokens: 10,
                    },
                },
            };
            yield {
                type: 'content_block_delta',
                delta: { type: 'text_delta', text: 'hello' },
            };
            yield {
                type: 'message_delta',
                delta: { stop_reason: 'end_turn' },
                usage: {
                    output_tokens: 80,
                    input_tokens: null,
                    cache_read_input_tokens: null,
                    cache_creation_input_tokens: null,
                },
            };
            yield { type: 'message_stop' };
        })());

        const provider = new AnthropicProvider();
        const usages = [];
        for await (const chunk of provider.chat({
            model: 'claude-sonnet-4-20250514',
            messages: [{ role: 'user', content: 'hi' }],
            config: { apiKey: 'ant-test' },
        })) {
            if (chunk.usage) usages.push(chunk.usage);
        }

        expect(usages).toHaveLength(1);
        expect(usages[0]).toEqual({
            prompt_tokens: 1750,
            completion_tokens: 80,
            total_tokens: 1830,
            cached_tokens: 1000,
            cache_write_tokens: 250,
        });
    });

    it('extracts Gemini thoughtsTokenCount into reasoning_tokens and aligns completion_tokens with totalTokenCount', async () => {
        mockGeminiGenerateStream.mockResolvedValueOnce((async function* () {
            yield {
                text: 'answer',
                candidates: [{ finishReason: 'STOP' }],
                usageMetadata: {
                    promptTokenCount: 400,
                    candidatesTokenCount: 100,
                    thoughtsTokenCount: 50,
                    cachedContentTokenCount: 150,
                    totalTokenCount: 550,
                },
            };
        })());

        const provider = new GeminiProvider();
        const usages = [];
        for await (const chunk of provider.chat({
            model: 'gemini-2.5-pro',
            messages: [{ role: 'user', content: 'hi' }],
            config: { apiKey: 'gem-test' },
        })) {
            if (chunk.usage) usages.push(chunk.usage);
        }

        expect(usages).toHaveLength(1);
        expect(usages[0]).toEqual({
            prompt_tokens: 400,
            completion_tokens: 150,
            total_tokens: 550,
            cached_tokens: 150,
            reasoning_tokens: 50,
        });
    });

    it('includes Gemini thoughtsTokenCount in completion_tokens even when totalTokenCount is omitted', async () => {
        mockGeminiGenerateStream.mockResolvedValueOnce((async function* () {
            yield {
                text: 'answer',
                candidates: [{ finishReason: 'STOP' }],
                usageMetadata: {
                    promptTokenCount: 400,
                    candidatesTokenCount: 100,
                    thoughtsTokenCount: 50,
                    cachedContentTokenCount: 150,
                },
            };
        })());

        const provider = new GeminiProvider();
        const usages = [];
        for await (const chunk of provider.chat({
            model: 'gemini-2.5-pro',
            messages: [{ role: 'user', content: 'hi' }],
            config: { apiKey: 'gem-test' },
        })) {
            if (chunk.usage) usages.push(chunk.usage);
        }

        expect(usages).toHaveLength(1);
        expect(usages[0]).toEqual({
            prompt_tokens: 400,
            completion_tokens: 150,
            total_tokens: 550,
            cached_tokens: 150,
            reasoning_tokens: 50,
        });
    });
});
