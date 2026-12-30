import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    OpenAIProvider,
    ToolCallAccumulator,
    buildChatParams,
} from '../openai.js';
import {
    isOpenRouter,
    isOpenAIEndpoint,
    supportsReasoningEffort,
    supportsNoneReasoningEffort,
    supportsThinking,
    resolveModelReasoning,
    resolveModel,
    getModelContextLength,
    getEffortOption,
    isModernTokenModel,
    clearDynamicModelCatalog,
    resolveModelContextLength,
    resolveDefaultEffort,
} from '../../helpers/models.js';
import type { ChatMessage } from '../types.js';

const mockModelsRetrieve = vi.fn();
const mockModelsList = vi.fn();
const mockChatCompletionsCreate = vi.fn();
const mockOpenAIConstructor = vi.fn();

// Mock the OpenAI client
vi.mock('openai', () => {
    class MockOpenAI {
        constructor(options?: unknown) {
            mockOpenAIConstructor(options);
        }
        models = {
            retrieve: mockModelsRetrieve,
            list: mockModelsList,
        };
        chat = {
            completions: {
                create: mockChatCompletionsCreate,
            },
        };
    }
    return {
        default: MockOpenAI,
        OpenAI: MockOpenAI,
    };
});

describe('ToolCallAccumulator', () => {
    it('accumulates streamed tool call deltas and safely parses JSON arguments', () => {
        const accumulator = new ToolCallAccumulator();

        accumulator.processDeltas([
            { index: 0, id: 'call_1', function: { name: 'view_file', arguments: '{"Path":' } },
        ]);
        accumulator.processDeltas([
            { index: 0, function: { arguments: '"src/index.ts"}' } },
        ]);

        const toolCalls = accumulator.finalize();
        expect(toolCalls).toHaveLength(1);
        expect(toolCalls![0]).toEqual({
            id: 'call_1',
            type: 'function',
            function: {
                name: 'view_file',
                arguments: { Path: 'src/index.ts' },
            },
        });

        // Calling finalize again returns undefined (already emitted)
        expect(accumulator.finalize()).toBeUndefined();
    });

    it('handles multiple separate tool calls in stream', () => {
        const accumulator = new ToolCallAccumulator();

        accumulator.processDeltas([
            { index: 0, id: 'call_a', function: { name: 'read', arguments: '{"id":1}' } },
            { index: 1, id: 'call_b', function: { name: 'write', arguments: '{"id":2}' } },
        ]);

        const toolCalls = accumulator.finalize();
        expect(toolCalls).toHaveLength(2);
        expect(toolCalls![0].id).toBe('call_a');
        expect(toolCalls![1].id).toBe('call_b');
    });

    it('handles interleaved parallel tool call deltas across chunks', () => {
        const accumulator = new ToolCallAccumulator();

        // Chunk 1: introduces both index 0 and 1 with partial arguments
        accumulator.processDeltas([
            { index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":' } },
            { index: 1, id: 'call_2', function: { name: 'list_dir', arguments: '{"dir":' } },
        ]);

        // Chunk 2: continues both index 0 and 1
        accumulator.processDeltas([
            { index: 0, function: { arguments: '"src/index.ts"}' } },
            { index: 1, function: { arguments: '"src"}' } },
        ]);

        const toolCalls = accumulator.finalize();
        expect(toolCalls).toHaveLength(2);
        expect(toolCalls![0]).toEqual({
            id: 'call_1',
            type: 'function',
            function: {
                name: 'read_file',
                arguments: { path: 'src/index.ts' },
            },
        });
        expect(toolCalls![1]).toEqual({
            id: 'call_2',
            type: 'function',
            function: {
                name: 'list_dir',
                arguments: { dir: 'src' },
            },
        });
    });

    it('handles out-of-order delta indices and reconstructs sorted tool calls', () => {
        const accumulator = new ToolCallAccumulator();

        // Delta for index 1 arrives before index 0
        accumulator.processDeltas([
            { index: 1, id: 'call_second', function: { name: 'second', arguments: '{"step":2}' } },
        ]);
        accumulator.processDeltas([
            { index: 0, id: 'call_first', function: { name: 'first', arguments: '{"step":1}' } },
        ]);

        const toolCalls = accumulator.finalize();
        expect(toolCalls).toHaveLength(2);
        expect(toolCalls![0].id).toBe('call_first');
        expect(toolCalls![0].function.name).toBe('first');
        expect(toolCalls![1].id).toBe('call_second');
        expect(toolCalls![1].function.name).toBe('second');
    });

    it('accumulates function names streamed in multiple delta fragments', () => {
        const accumulator = new ToolCallAccumulator();

        accumulator.processDeltas([
            { index: 0, id: 'call_split', function: { name: 'view_' } },
        ]);
        accumulator.processDeltas([
            { index: 0, function: { name: 'file', arguments: '{"file":"a.txt"}' } },
        ]);

        const toolCalls = accumulator.finalize();
        expect(toolCalls).toHaveLength(1);
        expect(toolCalls![0].function.name).toBe('view_file');
        expect(toolCalls![0].function.arguments).toEqual({ file: 'a.txt' });
    });

    it('generates unique UUID-based fallback IDs across accumulators when id is omitted and prefers explicit late IDs', () => {
        const acc1 = new ToolCallAccumulator();
        acc1.processDeltas([
            { index: 0, function: { name: 'read_file', arguments: '{"filePath":"a.ts"}' } },
        ]);
        const acc2 = new ToolCallAccumulator();
        acc2.processDeltas([
            { index: 0, function: { name: 'read_file', arguments: '{"filePath":"b.ts"}' } },
        ]);

        const calls1 = acc1.finalize();
        const calls2 = acc2.finalize();
        expect(calls1).toHaveLength(1);
        expect(calls2).toHaveLength(1);

        const id1 = calls1![0].id!;
        const id2 = calls2![0].id!;
        expect(id1).toMatch(/^call_[0-9a-f]{32}$/);
        expect(id2).toMatch(/^call_[0-9a-f]{32}$/);
        expect(id1.length).toBeLessThanOrEqual(40);
        expect(id1).not.toBe(id2);

        const accLateId = new ToolCallAccumulator();
        accLateId.processDeltas([
            { index: 0, function: { name: 'read_file', arguments: '{"filePath":' } },
        ]);
        accLateId.processDeltas([
            { index: 0, id: 'call_explicit_late', function: { arguments: '"c.ts"}' } },
        ]);
        const lateCalls = accLateId.finalize();
        expect(lateCalls![0].id).toBe('call_explicit_late');
    });
});

describe('models.dev Capability Resolution', () => {
    beforeEach(() => {
        clearDynamicModelCatalog();
    });

    describe('isOpenRouter and isOpenAIEndpoint', () => {
        it('detects OpenRouter by baseUrl or providerName', () => {
            expect(isOpenRouter('https://openrouter.ai/api/v1')).toBe(true);
            expect(isOpenRouter('https://api.openai.com/v1', 'openrouter')).toBe(true);
            expect(isOpenRouter('https://api.openai.com/v1', 'OpenRouter-Custom')).toBe(true);
            expect(isOpenRouter('https://api.openai.com/v1', 'openai')).toBe(false);
            expect(isOpenRouter('https://api.deepseek.com/v1', 'deepseek')).toBe(false);
        });

        it('detects official OpenAI and Azure endpoints', () => {
            expect(isOpenAIEndpoint('https://api.openai.com/v1')).toBe(true);
            expect(isOpenAIEndpoint('https://my-resource.openai.azure.com/')).toBe(true);
            expect(isOpenAIEndpoint(undefined)).toBe(true);
            expect(isOpenAIEndpoint('https://api.deepseek.com/v1')).toBe(false);
            expect(isOpenAIEndpoint('http://localhost:11434/v1')).toBe(false);
        });
    });

    describe('resolveModelReasoning', () => {
        it('resolves exact models.dev reasoning specifications', () => {
            const gpt5Pro = resolveModelReasoning('gpt-5-pro');
            expect(gpt5Pro.reasoning).toBe(true);
            expect(getEffortOption(gpt5Pro)?.values).toEqual(['high']);
            expect(gpt5Pro.modernTokenParam).toBe(true);

            const gpt52 = resolveModelReasoning('gpt-5.2');
            expect(gpt52.reasoning).toBe(true);
            expect(getEffortOption(gpt52)?.values).toEqual(['none', 'low', 'medium', 'high', 'xhigh']);

            const gpt51 = resolveModelReasoning('gpt-5.1');
            expect(gpt51.reasoning).toBe(true);
            expect(getEffortOption(gpt51)?.values).toEqual(['none', 'low', 'medium', 'high']);

            const o4Mini = resolveModelReasoning('o4-mini');
            expect(o4Mini.reasoning).toBe(true);
            expect(getEffortOption(o4Mini)?.values).toEqual(['low', 'medium', 'high']);

            const deepseekR1 = resolveModelReasoning('deepseek-reasoner');
            expect(deepseekR1.reasoning).toBe(true);
            // Intrinsic reasoning: no effort options!
            expect(getEffortOption(deepseekR1)).toBeUndefined();
            expect(deepseekR1.interleaved).toEqual({ field: 'reasoning_content' });

            const gpt4o = resolveModelReasoning('gpt-4o');
            expect(gpt4o.reasoning).toBe(false);
            expect(gpt4o.modernTokenParam).toBe(true);
        });
    });

    describe('supportsThinking and supportsReasoningEffort', () => {
        it('distinguishes between models that think vs models that accept reasoning_effort parameter', () => {
            // Models that accept reasoning_effort
            expect(supportsReasoningEffort('gpt-5.1')).toBe(true);
            expect(supportsReasoningEffort('o4-mini')).toBe(true);
            expect(supportsReasoningEffort('gpt-5-pro')).toBe(true);

            // Intrinsic models: they think, but do NOT accept reasoning_effort parameter!
            expect(supportsThinking('deepseek-reasoner')).toBe(true);
            expect(supportsReasoningEffort('deepseek-reasoner')).toBe(false);

            expect(supportsThinking('qwen3-next-80b-a3b-thinking')).toBe(true);
            expect(supportsReasoningEffort('qwen3-next-80b-a3b-thinking')).toBe(false);

            // Non-thinking models
            expect(supportsThinking('gpt-4o')).toBe(false);
            expect(supportsReasoningEffort('gpt-4o')).toBe(false);
        });
    });

    describe('supportsNoneReasoningEffort', () => {
        it('identifies models whose reasoning_options include "none"', () => {
            expect(supportsNoneReasoningEffort('gpt-5.1')).toBe(true);
            expect(supportsNoneReasoningEffort('gpt-5.2')).toBe(true);
            expect(supportsNoneReasoningEffort('gpt-5.4')).toBe(true);
            expect(supportsNoneReasoningEffort('o4-mini')).toBe(false);
            expect(supportsNoneReasoningEffort('gpt-5-pro')).toBe(false);
            expect(supportsNoneReasoningEffort('deepseek-reasoner')).toBe(false);
        });
    });

    describe('resolveDefaultEffort', () => {
        it('prefers medium when available in active effort values', () => {
            expect(resolveDefaultEffort({ values: ['none', 'low', 'medium', 'high'] })).toBe('medium');
        });

        it('returns single or first active effort when medium is absent', () => {
            expect(resolveDefaultEffort({ values: ['high'] })).toBe('high');
            expect(resolveDefaultEffort({ values: ['none', 'minimal', 'max'] })).toBe('minimal');
        });

        it('returns undefined if no active effort values exist', () => {
            expect(resolveDefaultEffort({ values: ['none'] })).toBeUndefined();
            expect(resolveDefaultEffort({ values: [] })).toBeUndefined();
            expect(resolveDefaultEffort(undefined)).toBeUndefined();
        });
    });

    describe('isModernTokenModel', () => {
        it('identifies models that require max_completion_tokens', () => {
            expect(isModernTokenModel('gpt-5.1')).toBe(true);
            expect(isModernTokenModel('gpt-4o')).toBe(true);
            expect(isModernTokenModel('o4-mini')).toBe(true);
            expect(isModernTokenModel('gpt-3.5-turbo')).toBe(false);
        });
    });

    describe('resolveModel and context length resolution', () => {
        it('resolves unified model info for reasoning models with context length', () => {
            const resolved = resolveModel('o3-mini');
            expect(resolved.name).toBe('o3-mini');
            expect(resolved.reasoning).toBe(true);
            expect(resolved.supportsEffort).toBe(true);
            expect(resolved.supportedEfforts).toEqual(['low', 'medium', 'high']);
            expect(resolved.supportsNoneEffort).toBe(false);
            expect(resolved.modernTokenParam).toBe(true);
            expect(resolved.contextLength).toBe(200000);
        });

        it('resolves context length from CONTEXT_LENGTH fallback table for non-reasoning models', () => {
            expect(getModelContextLength('alibaba/qwen-plus')).toBe(1000000);
            expect(getModelContextLength('claude-3-5-sonnet-20241022')).toBe(200000);
            expect(getModelContextLength('gpt-4o')).toBe(128000);
        });

        it('resolves context length via substring fallback matching', () => {
            // "openai/gpt-4o" contains "gpt-4o"
            expect(resolveModelContextLength('openai/gpt-4o')).toBe(128000);
        });

        it('returns undefined for completely unknown models without matching rules', () => {
            expect(resolveModelContextLength('some-random-unknown-model-xyz')).toBeUndefined();
        });
    });
});

describe('buildChatParams', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: 'Hello' }];

    it('defaults thinking to enabled on reasoning models when thinking is undefined', () => {
        const params = buildChatParams({ model: 'gpt-5.1', messages }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('medium');
    });

    it('disables thinking with reasoning_effort: "none" when thinking is false on gpt-5.1', () => {
        const params = buildChatParams({ model: 'gpt-5.1', messages, thinking: false }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('none');
    });

    it('omits reasoning_effort when thinking is false on o4-mini (does not support none)', () => {
        const params = buildChatParams({ model: 'o4-mini', messages, thinking: false }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBeUndefined();
    });

    it('enforces reasoning_effort: "high" on gpt-5-pro', () => {
        const params = buildChatParams({ model: 'gpt-5-pro', messages }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('high');
    });

    it('never attaches reasoning_effort to intrinsic models (e.g. deepseek-reasoner)', () => {
        const params = buildChatParams({ model: 'deepseek-reasoner', messages }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBeUndefined();
    });

    it('omits reasoning_effort on o1-mini and o1-preview (models do not support effort parameter)', () => {
        const mini = buildChatParams({ model: 'o1-mini', messages }, 'https://api.openai.com/v1');
        expect(mini.reasoning_effort).toBeUndefined();

        const preview = buildChatParams({ model: 'o1-preview', messages }, 'https://api.openai.com/v1');
        expect(preview.reasoning_effort).toBeUndefined();
    });

    it('never attaches reasoning_effort when baseUrl is a third-party non-OpenAI endpoint', () => {
        const params = buildChatParams(
            { model: 'my-custom-model', messages },
            'https://api.deepseek.com/v1'
        );
        expect(params.reasoning_effort).toBeUndefined();
    });

    it('uses explicitly provided reasoningEffort if supported by model values', () => {
        const params = buildChatParams({ model: 'gpt-5.2', messages, reasoningEffort: 'xhigh' }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('xhigh');
    });

    it('supports max reasoning effort on models that define it (e.g. gpt-5.6-sol)', () => {
        const params = buildChatParams({ model: 'gpt-5.6-sol', messages, reasoningEffort: 'max' }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('max');
    });

    it('falls back to model-specific default effort if unsupported effort is requested', () => {
        const params = buildChatParams({ model: 'gpt-5-pro', messages, reasoningEffort: 'minimal' }, 'https://api.openai.com/v1');
        expect(params.reasoning_effort).toBe('high');
    });

    it('sets max_completion_tokens for modern models and max_tokens for legacy', () => {
        const modern = buildChatParams({ model: 'gpt-4o', messages, maxTokens: 2048 }, 'https://api.openai.com/v1');
        expect(modern.max_completion_tokens).toBe(2048);
        expect(modern.max_tokens).toBeUndefined();

        const legacy = buildChatParams({ model: 'gpt-3.5-turbo', messages, maxTokens: 1024 }, 'https://api.openai.com/v1');
        expect(legacy.max_tokens).toBe(1024);
        expect(legacy.max_completion_tokens).toBeUndefined();
    });

    it('omits tools property when tools option is undefined', () => {
        const params = buildChatParams({ model: 'gpt-4o', messages }, 'https://api.openai.com/v1');
        expect(params.tools).toBeUndefined();
        expect('tools' in params).toBe(false);
    });

    it('omits tools property when tools option is an empty array', () => {
        const params = buildChatParams({ model: 'gpt-4o', messages, tools: [] }, 'https://api.openai.com/v1');
        expect(params.tools).toBeUndefined();
        expect('tools' in params).toBe(false);
    });

    it('includes mapped tools property when tools are provided', () => {
        const params = buildChatParams({
            model: 'gpt-4o',
            messages,
            tools: [
                {
                    type: 'function',
                    function: {
                        name: 'test_tool',
                        description: 'A test tool',
                        parameters: { type: 'object', properties: {} },
                    },
                },
            ],
        }, 'https://api.openai.com/v1');
        expect(params.tools).toBeDefined();
        expect(params.tools).toHaveLength(1);
        expect(params.tools![0].function.name).toBe('test_tool');
    });

    it('sets tool_choice when tools and toolChoice are provided', () => {
        const params = buildChatParams({
            model: 'gpt-4o',
            messages,
            tools: [
                {
                    type: 'function',
                    function: {
                        name: 'test_tool',
                        description: 'A test tool',
                        parameters: { type: 'object', properties: {} },
                    },
                },
            ],
            toolChoice: 'none',
        }, 'https://api.openai.com/v1');
        expect(params.tool_choice).toBe('none');
    });

    it('omits tool_choice when tools are undefined even if toolChoice is provided', () => {
        const params = buildChatParams({
            model: 'gpt-4o',
            messages,
            toolChoice: 'none',
        }, 'https://api.openai.com/v1');
        expect(params.tool_choice).toBeUndefined();
    });

    it('forwards reasoning_effort to OpenAI-compatible third-party endpoints when model defines effort levels', () => {
        const defaultParams = buildChatParams(
            { model: 'minimaxai/minimax-m3.1-flash', messages },
            'https://integrate.api.nvidia.com/v1',
            'nvidia'
        );
        expect(defaultParams.reasoning_effort).toBe('medium');

        const explicitParams = buildChatParams(
            { model: 'minimaxai/minimax-m3.1-flash', messages, reasoningEffort: 'low' },
            'https://integrate.api.nvidia.com/v1',
            'nvidia'
        );
        expect(explicitParams.reasoning_effort).toBe('low');
    });
});

describe('OpenAIProvider', () => {
    let provider: OpenAIProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        provider = new OpenAIProvider();
    });

    describe('getModelInfo', () => {
        it('dynamically discovers reasoning metadata from API response when available (e.g. OpenRouter)', async () => {
            mockModelsRetrieve.mockResolvedValueOnce({
                id: 'deepseek/deepseek-r1',
                context_length: 64000,
                reasoning: {
                    supported_efforts: ['low', 'medium', 'high'],
                    default_effort: 'medium',
                },
            });

            const info = await provider.getModelInfo('deepseek/deepseek-r1');
            expect(info.contextLength).toBe(64000);
            expect(info.contextLengthSource).toBe('provider');
            expect(info.supportedReasoningEfforts).toEqual(['low', 'medium', 'high']);
            expect(info.defaultReasoningEffort).toBe('medium');
            expect(info.thinkingSupported).toBe(true);
        });

        it('falls back to local models.dev specifications when API returns bare metadata', async () => {
            mockModelsRetrieve.mockResolvedValueOnce({
                id: 'gpt-5.1',
                created: 1780000000,
                object: 'model',
                owned_by: 'openai',
            });

            const info = await provider.getModelInfo('gpt-5.1');
            expect(info.supportedReasoningEfforts).toEqual(['none', 'low', 'medium', 'high']);
            expect(info.defaultReasoningEffort).toBe('medium');
            expect(info.thinkingSupported).toBe(true);
            expect(info.contextLength).toBe(400000);
            expect(info.contextLengthSource).toBe('catalog');
        });

        it('identifies gpt-5-pro as only supporting high reasoning effort', async () => {
            mockModelsRetrieve.mockResolvedValueOnce({
                id: 'gpt-5-pro',
                created: 1780000000,
                object: 'model',
                owned_by: 'openai',
            });

            const info = await provider.getModelInfo('gpt-5-pro');
            expect(info.supportedReasoningEfforts).toEqual(['high']);
            expect(info.defaultReasoningEffort).toBe('high');
            expect(info.thinkingSupported).toBe(true);
        });

        it('passes timeout of 6000ms and maxRetries: 0 to client.models.retrieve to prevent hanging', async () => {
            mockModelsRetrieve.mockResolvedValueOnce({ id: 'gpt-4o' });

            await provider.getModelInfo('gpt-4o');
            expect(mockModelsRetrieve).toHaveBeenCalledWith('gpt-4o', { timeout: 6000, maxRetries: 0 });
        });

        it('forwards optional AbortSignal to client.models.retrieve', async () => {
            const controller = new AbortController();
            mockModelsRetrieve.mockResolvedValueOnce({ id: 'gpt-4o' });

            await provider.getModelInfo('gpt-4o', undefined, controller.signal);
            expect(mockModelsRetrieve).toHaveBeenCalledWith('gpt-4o', {
                timeout: 6000,
                maxRetries: 0,
                signal: controller.signal,
            });
        });

        it('falls back gracefully to local catalog when models.retrieve times out or throws', async () => {
            mockModelsRetrieve.mockRejectedValueOnce(new Error('Request timed out.'));

            const info = await provider.getModelInfo('gpt-4o');
            expect(info.name).toBe('gpt-4o');
            expect(info.contextLength).toBe(128000);
            expect(info.contextLengthSource).toBe('catalog');
        });
    });

    describe('chat - streaming and reasoning deltas', () => {
        async function collectChunks(iterable: AsyncIterable<any>) {
            const chunks: any[] = [];
            for await (const chunk of iterable) {
                chunks.push(chunk);
            }
            return chunks;
        }

        it('yields reasoning_content as chunk.thinking (DeepSeek / vLLM format)', async () => {
            const mockStream = (async function* () {
                yield {
                    choices: [{ delta: { reasoning_content: 'Let me think about this step by step. ' } }],
                };
                yield {
                    choices: [{ delta: { reasoning_content: 'The answer should be 42.' } }],
                };
                yield {
                    choices: [{ delta: { content: 'The final answer is 42.' }, finish_reason: 'stop' }],
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'What is 6 * 7?' }];
            const chunks = await collectChunks(provider.chat({ model: 'deepseek-reasoner', messages }));

            expect(chunks).toHaveLength(3);
            expect(chunks[0].thinking).toBe('Let me think about this step by step. ');
            expect(chunks[0].content).toBeUndefined();
            expect(chunks[1].thinking).toBe('The answer should be 42.');
            expect(chunks[2].content).toBe('The final answer is 42.');
        });

        it('yields delta.reasoning as chunk.thinking (OpenRouter format)', async () => {
            const mockStream = (async function* () {
                yield {
                    choices: [{ delta: { reasoning: 'Reflecting on problem...' } }],
                };
                yield {
                    choices: [{ delta: { content: 'Solved!' }, finish_reason: 'stop' }],
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'Test prompt' }];
            const chunks = await collectChunks(provider.chat({ model: 'anthropic/claude-3.7-sonnet', messages }));

            expect(chunks[0].thinking).toBe('Reflecting on problem...');
            expect(chunks[1].content).toBe('Solved!');
        });

        it('yields delta.thought as chunk.thinking (Gemini compat format)', async () => {
            const mockStream = (async function* () {
                yield {
                    choices: [{ delta: { thought: 'Pondering...' } }],
                };
                yield {
                    choices: [{ delta: { content: 'Here is the output.' }, finish_reason: 'stop' }],
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'Test prompt' }];
            const chunks = await collectChunks(provider.chat({ model: 'gemini-2.5-flash', messages }));

            expect(chunks[0].thinking).toBe('Pondering...');
            expect(chunks[1].content).toBe('Here is the output.');
        });

        it('extracts in-band <think>...</think> tags streamed in delta.content', async () => {
            const mockStream = (async function* () {
                yield {
                    choices: [{ delta: { content: '<think>I need to multiply' } }],
                };
                yield {
                    choices: [{ delta: { content: ' 6 and 7.</think>42' }, finish_reason: 'stop' }],
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'Calculate 6*7' }];
            const chunks = await collectChunks(provider.chat({ model: 'qwen3-thinking', messages }));

            expect(chunks[0].thinking).toBe('I need to multiply');
            expect(chunks[0].content).toBeUndefined();

            expect(chunks[1].thinking).toBe(' 6 and 7.');
            expect(chunks[1].content).toBe('42');
        });

        it('defaults to thinking enabled on reasoning models when thinking option is omitted', async () => {
            const mockStream = (async function* () {
                yield { choices: [{ delta: { content: 'Default thinking' }, finish_reason: 'stop' }] };
            })();

            let capturedParams: any = null;
            mockChatCompletionsCreate.mockImplementationOnce((params) => {
                capturedParams = params;
                return mockStream;
            });

            const messages: ChatMessage[] = [{ role: 'user', content: 'Solve problem' }];
            await collectChunks(provider.chat({ model: 'gpt-5.1', messages }));

            expect(capturedParams.reasoning_effort).toBe('medium');
        });

        it('attaches include_reasoning: true when targeting OpenRouter', async () => {
            const mockStream = (async function* () {
                yield { choices: [{ delta: { content: 'OR response' }, finish_reason: 'stop' }] };
            })();

            let capturedParams: any = null;
            mockChatCompletionsCreate.mockImplementationOnce((params) => {
                capturedParams = params;
                return mockStream;
            });

            const messages: ChatMessage[] = [{ role: 'user', content: 'Test' }];
            await collectChunks(
                provider.chat({
                    model: 'deepseek/deepseek-r1',
                    messages,
                    config: { baseUrl: 'https://openrouter.ai/api/v1' },
                })
            );

            expect(capturedParams.include_reasoning).toBe(true);
        });

        it('omits include_reasoning when thinking is false on OpenRouter', async () => {
            const mockStream = (async function* () {
                yield { choices: [{ delta: { content: 'OR response' }, finish_reason: 'stop' }] };
            })();

            let capturedParams: any = null;
            mockChatCompletionsCreate.mockImplementationOnce((params) => {
                capturedParams = params;
                return mockStream;
            });

            const messages: ChatMessage[] = [{ role: 'user', content: 'Test' }];
            await collectChunks(
                provider.chat({
                    model: 'deepseek/deepseek-r1',
                    messages,
                    thinking: false,
                    config: { baseUrl: 'https://openrouter.ai/api/v1' },
                })
            );

            expect(capturedParams.include_reasoning).toBeUndefined();
        });

        it('assembles and yields tool calls accumulated across deltas', async () => {
            const mockStream = (async function* () {
                yield {
                    choices: [{
                        delta: {
                            tool_calls: [{
                                index: 0,
                                id: 'call_123',
                                function: { name: 'get_weather', arguments: '{"city":' }
                            }]
                        }
                    }]
                };
                yield {
                    choices: [{
                        delta: {
                            tool_calls: [{
                                index: 0,
                                function: { arguments: '"Paris"}' }
                            }]
                        },
                        finish_reason: 'tool_calls'
                    }]
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'Weather in Paris?' }];
            const chunks = await collectChunks(provider.chat({ model: 'gpt-4o', messages }));

            const toolCallChunk = chunks.find(c => c.tool_calls);
            expect(toolCallChunk).toBeDefined();
            expect(toolCallChunk?.tool_calls).toHaveLength(1);
            expect(toolCallChunk?.tool_calls?.[0]).toEqual({
                id: 'call_123',
                type: 'function',
                function: {
                    name: 'get_weather',
                    arguments: { city: 'Paris' },
                },
            });
        });

        it('yields token usage including cached_tokens from prompt_tokens_details', async () => {
            const provider = new OpenAIProvider();
            const mockStream = (async function* () {
                yield {
                    choices: [{ delta: { content: 'Hello' } }]
                };
                yield {
                    choices: [],
                    usage: {
                        prompt_tokens: 1500,
                        completion_tokens: 200,
                        total_tokens: 1700,
                        prompt_tokens_details: {
                            cached_tokens: 1024
                        }
                    }
                };
            })();

            mockChatCompletionsCreate.mockResolvedValueOnce(mockStream);

            const messages: ChatMessage[] = [{ role: 'user', content: 'Hi' }];
            const chunks = await collectChunks(provider.chat({ model: 'gpt-4o', messages }));

            const usageChunk = chunks.find(c => c.usage);
            expect(usageChunk).toBeDefined();
            expect(usageChunk?.usage).toEqual({
                prompt_tokens: 1500,
                completion_tokens: 200,
                total_tokens: 1700,
                cached_tokens: 1024,
            });
        });
    });

    describe('listModels', () => {
        it('requests output_modalities=decisions on OpenRouter when purpose is decision', async () => {
            mockModelsList.mockResolvedValueOnce({
                data: [
                    {
                        id: 'typesafe/jev-1.13',
                        architecture: { output_modalities: ['decisions'] },
                    },
                    {
                        id: 'perplexity/pplx-decider-flash-v1.3',
                        architecture: { output_modalities: ['decisions'] },
                    },
                ],
            });

            const models = await provider.listModels(
                { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or-key' },
                { purpose: 'decision' },
            );

            expect(mockModelsList).toHaveBeenCalledWith({
                maxRetries: 0,
                query: { output_modalities: 'decisions' },
            });
            expect(models).toEqual([
                {
                    name: 'perplexity/pplx-decider-flash-v1.3',
                    displayName: 'perplexity/pplx-decider-flash-v1.3',
                    modelType: 'decision',
                    outputModalities: ['decisions'],
                },
                {
                    name: 'typesafe/jev-1.13',
                    displayName: 'typesafe/jev-1.13',
                    modelType: 'decision',
                    outputModalities: ['decisions'],
                },
            ]);
        });

        it('filters Vercel AI Gateway models by type for decision vs chat purposes', async () => {
            const payload = {
                data: [
                    { id: 'anthropic/claude-sonnet-4', type: 'language' },
                    { id: 'baseten/elephant-1', type: 'evaluation' },
                    { id: 'openai/text-embedding-3-small', type: 'embedding' },
                ],
            };
            mockModelsList.mockResolvedValueOnce(payload).mockResolvedValueOnce(payload);

            const decisionModels = await provider.listModels(
                { baseUrl: 'https://ai-gateway.vercel.sh/v1', apiKey: 'vg-key' },
                { purpose: 'decision' },
            );
            expect(decisionModels.map(m => m.name)).toEqual(['baseten/elephant-1']);
            expect(decisionModels[0]?.modelType).toBe('decision');

            const chatModels = await provider.listModels(
                { baseUrl: 'https://ai-gateway.vercel.sh/v1', apiKey: 'vg-key' },
                { purpose: 'chat' },
            );
            expect(chatModels.map(m => m.name)).toEqual(['anthropic/claude-sonnet-4']);
        });

        it('returns empty for purpose=decision when an OpenAI-compatible provider only returns untyped models', async () => {
            mockModelsList.mockResolvedValueOnce({
                data: [
                    { id: 'deepseek-ai/DeepSeek-R1' },
                    { id: 'black-forest-labs/FLUX.2-klein-4B' },
                ],
            });

            const models = await provider.listModels(
                { baseUrl: 'https://custom-proxy.example/v1', apiKey: 'proxy-key' },
                { purpose: 'decision' },
            );
            expect(models).toEqual([]);
        });

        it('passes maxRetries: 0 and forwards options.signal to client.models.list', async () => {
            const controller = new AbortController();
            mockModelsList.mockResolvedValueOnce({ data: [{ id: 'gpt-4o' }] });

            await provider.listModels(
                { apiKey: 'sk-test' },
                { purpose: 'chat', signal: controller.signal },
            );

            expect(mockModelsList).toHaveBeenLastCalledWith({
                maxRetries: 0,
                signal: controller.signal,
            });
        });

        it('rethrows abort errors instead of falling back to customModels when aborted', async () => {
            const controller = new AbortController();
            controller.abort();
            const abortError = new Error('Request was aborted.');
            abortError.name = 'AbortError';
            mockModelsList.mockRejectedValueOnce(abortError);

            await expect(
                provider.listModels(
                    { apiKey: 'sk-test', customModels: 'custom-a,custom-b' },
                    { purpose: 'chat', signal: controller.signal },
                ),
            ).rejects.toThrow('Request was aborted.');
        });
    });

    describe('API key resolution', () => {
        it('uses OPENAI_API_KEY fallback only for built-in openai targeting an OpenAI endpoint', async () => {
            const origOpenAIKey = process.env.OPENAI_API_KEY;
            const origGatewayKey = process.env.AI_GATEWAY_API_KEY;
            process.env.OPENAI_API_KEY = 'sk-openai-env';
            process.env.AI_GATEWAY_API_KEY = 'vg-env-key';

            try {
                // Built-in openai provider with default OpenAI endpoint -> uses OPENAI_API_KEY
                expect(provider.isConfigured()).toBe(true);
                mockModelsList.mockResolvedValueOnce({ data: [] });
                await provider.listModels();
                expect(mockOpenAIConstructor).toHaveBeenLastCalledWith(
                    expect.objectContaining({
                        apiKey: 'sk-openai-env',
                        baseURL: 'https://api.openai.com/v1',
                    }),
                );

                // Built-in openai provider pointed at a non-OpenAI baseUrl -> does NOT leak OPENAI_API_KEY
                expect(provider.isConfigured({ baseUrl: 'https://openrouter.ai/api/v1' })).toBe(false);
                mockModelsList.mockResolvedValueOnce({ data: [] });
                await provider.listModels({ baseUrl: 'https://openrouter.ai/api/v1' });
                expect(mockOpenAIConstructor).toHaveBeenLastCalledWith(
                    expect.objectContaining({
                        apiKey: '',
                        baseURL: 'https://openrouter.ai/api/v1',
                    }),
                );

                // Named non-OpenAI provider (e.g. vercel) -> does NOT fall back to OPENAI_API_KEY or AI_GATEWAY_API_KEY
                const vercelProvider = new OpenAIProvider();
                vercelProvider.name = 'vercel';
                expect(vercelProvider.isConfigured({})).toBe(false);
                mockModelsList.mockResolvedValueOnce({ data: [] });
                await vercelProvider.listModels({});
                expect(mockOpenAIConstructor).toHaveBeenLastCalledWith(
                    expect.objectContaining({
                        apiKey: '',
                        baseURL: 'https://ai-gateway.vercel.sh/v1',
                    }),
                );

                // Named non-OpenAI provider with explicit config.apiKey -> uses config.apiKey
                expect(vercelProvider.isConfigured({ apiKey: 'vg-cfg-key' })).toBe(true);
                mockModelsList.mockResolvedValueOnce({ data: [] });
                await vercelProvider.listModels({ apiKey: 'vg-cfg-key' });
                expect(mockOpenAIConstructor).toHaveBeenLastCalledWith(
                    expect.objectContaining({
                        apiKey: 'vg-cfg-key',
                        baseURL: 'https://ai-gateway.vercel.sh/v1',
                        maxRetries: 0,
                    }),
                );
            } finally {
                if (origOpenAIKey === undefined) delete process.env.OPENAI_API_KEY;
                else process.env.OPENAI_API_KEY = origOpenAIKey;
                if (origGatewayKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
                else process.env.AI_GATEWAY_API_KEY = origGatewayKey;
            }
        });
    });
});
