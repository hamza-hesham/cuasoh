import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    OpenAIProvider,
    buildChatParams,
    mapMessages as mapOpenAIMessages,
} from '../openai.js';
import {
    ReasoningDetailsAccumulator,
    StreamReasoningParser,
    isOutOfBandReasoningField,
    isZhipuEndpoint,
} from '../reasoning.js';
import {
    clearDynamicModelCatalog,
    updateDynamicModelCatalog,
} from '../../helpers/models.js';
import {
    OllamaProvider,
    mapMessages as mapOllamaMessages,
} from '../ollama.js';
import type { ChatMessage, ImageAttachment } from '../types.js';
import { runAgentLoop } from '../../core/agentLoop.js';
import { serializeMessagesAndFlags, parseMessagesFromJSONL } from '../../state/sessions.js';
import { toolRegistry } from '../../tools/registry.js';

const mockChatCompletionsCreate = vi.fn();
const mockModelsRetrieve = vi.fn();
const mockModelsList = vi.fn();

vi.mock('openai', () => {
    class MockOpenAI {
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

const mockOllamaChat = vi.fn();
const mockOllamaShow = vi.fn();
const mockOllamaList = vi.fn();

vi.mock('ollama', () => {
    class MockOllama {
        chat = mockOllamaChat;
        show = mockOllamaShow;
        list = mockOllamaList;
    }
    return {
        Ollama: MockOllama,
    };
});

const SAMPLE_PNG: ImageAttachment = {
    mediaType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    filePath: '/project/pagoda.png',
    byteLength: 68,
    width: 1,
    height: 1,
};

async function collectChunks<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const chunk of iterable) {
        out.push(chunk);
    }
    return out;
}

describe('ReasoningDetailsAccumulator', () => {
    it('merges chunked reasoning.text entries and trailing signature by index', () => {
        const acc = new ReasoningDetailsAccumulator();
        acc.processDeltas([{ type: 'reasoning.text', index: 0, format: 'anthropic-claude-v1', text: 'Step 1. ' }]);
        acc.processDeltas([{ type: 'reasoning.text', index: 0, text: 'Step 2.' }]);
        acc.processDeltas([{ type: 'reasoning.text', index: 0, signature: 'sig-abc', id: null }]);

        const details = acc.finalize();
        expect(details).toEqual([
            {
                type: 'reasoning.text',
                index: 0,
                format: 'anthropic-claude-v1',
                text: 'Step 1. Step 2.',
                signature: 'sig-abc',
                id: null,
            },
        ]);
        expect(acc.finalize()).toBeUndefined();
    });

    it('merges reasoning.summary chunks and keeps unindexed reasoning.encrypted blocks distinct', () => {
        const acc = new ReasoningDetailsAccumulator();
        acc.processDeltas([{ type: 'reasoning.summary', summary: 'Part A. ' }]);
        acc.processDeltas([{ type: 'reasoning.summary', summary: 'Part B.' }]);
        acc.processDeltas([{ type: 'reasoning.encrypted', data: 'blob-1', format: 'openai-responses-v1' }]);
        acc.processDeltas([{ type: 'reasoning.encrypted', data: 'blob-2', format: 'openai-responses-v1' }]);

        expect(acc.finalize()).toEqual([
            { type: 'reasoning.summary', summary: 'Part A. Part B.' },
            { type: 'reasoning.encrypted', data: 'blob-1', format: 'openai-responses-v1' },
            { type: 'reasoning.encrypted', data: 'blob-2', format: 'openai-responses-v1' },
        ]);
    });

    it('merges entries matched by id, strips undefined on initial delta, preserves non-null over null, and returns undefined when empty', () => {
        const empty = new ReasoningDetailsAccumulator();
        expect(empty.finalize()).toBeUndefined();

        const acc = new ReasoningDetailsAccumulator();
        acc.processDeltas([{ type: 'reasoning.text', id: 'rs_1', format: 'anthropic-claude-v1', text: 'First ', ignored_undef: undefined }]);
        acc.processDeltas([{ type: 'reasoning.text', id: 'rs_1', text: 'Second', id_null_ignored: undefined }]);
        acc.processDeltas([{ type: 'reasoning.text', id: 'rs_1', format: null, id_preserve: null }]);

        const result = acc.finalize();
        expect(result).toEqual([
            { type: 'reasoning.text', id: 'rs_1', format: 'anthropic-claude-v1', text: 'First Second', id_preserve: null },
        ]);
        expect('ignored_undef' in result![0]!).toBe(false);
    });

    it('keeps reasoning.encrypted blocks with the same index and different ids separate, merges id-first late-indexed entries, and attaches id-less trailing chunks to the latest entry at that index', () => {
        // 1. Two blocks sharing index: 0 with distinct ids stay distinct
        const encryptedAcc = new ReasoningDetailsAccumulator();
        encryptedAcc.processDeltas([
            { type: 'reasoning.encrypted', index: 0, id: 'call_1', data: 'enc1-a' },
        ]);
        encryptedAcc.processDeltas([
            { type: 'reasoning.encrypted', index: 0, id: 'call_2', data: 'enc2-a' },
        ]);
        encryptedAcc.processDeltas([
            { type: 'reasoning.encrypted', index: 0, id: 'call_1', data: '-b' },
        ]);
        encryptedAcc.processDeltas([
            { type: 'reasoning.encrypted', index: 0, id: 'call_2', data: '-b' },
        ]);
        // ID-less trailing chunk on index: 0 attaches to the most recent entry at index 0
        encryptedAcc.processDeltas([
            { type: 'reasoning.encrypted', index: 0, id: null, signature: 'sig-latest' },
        ]);

        expect(encryptedAcc.finalize()).toEqual([
            { type: 'reasoning.encrypted', index: 0, id: 'call_1', data: 'enc1-a-b' },
            { type: 'reasoning.encrypted', index: 0, id: 'call_2', data: 'enc2-a-b', signature: 'sig-latest' },
        ]);

        // 2. Entry starting with id only, followed by a chunk carrying both id and index
        const lateIndexAcc = new ReasoningDetailsAccumulator();
        lateIndexAcc.processDeltas([{ type: 'reasoning.text', id: 'rs_1', text: 'A' }]);
        lateIndexAcc.processDeltas([{ type: 'reasoning.text', id: 'rs_1', index: 0, text: 'B' }]);
        expect(lateIndexAcc.finalize()).toEqual([
            { type: 'reasoning.text', id: 'rs_1', index: 0, text: 'AB' },
        ]);
    });
});

describe('OpenAIProvider.chat reasoning field and details capture', () => {
    let provider: OpenAIProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        clearDynamicModelCatalog();
        provider = new OpenAIProvider();
    });

    afterEach(() => {
        clearDynamicModelCatalog();
    });

    it('captures exact reasoningField for reasoning_content, reasoning, thought, and think_tag', async () => {
        // 1. reasoning_content
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { reasoning_content: 'RC think' } }] };
            yield { choices: [{ delta: { content: 'RC answer' }, finish_reason: 'stop' }] };
        })());
        const rcChunks = await collectChunks(provider.chat({
            model: 'deepseek-reasoner',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k' },
        }));
        expect(rcChunks[0]).toMatchObject({ thinking: 'RC think', reasoningField: 'reasoning_content' });

        // 2. reasoning
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { reasoning: 'OR think' } }] };
            yield { choices: [{ delta: { content: 'OR answer' }, finish_reason: 'stop' }] };
        })());
        const orChunks = await collectChunks(provider.chat({
            model: 'qwen/qwen3-235b-a22b-thinking-2507',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k' },
        }));
        expect(orChunks[0]).toMatchObject({ thinking: 'OR think', reasoningField: 'reasoning' });

        // 3. thought
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { thought: 'Gem think' } }] };
            yield { choices: [{ delta: { content: 'Gem answer' }, finish_reason: 'stop' }] };
        })());
        const gemChunks = await collectChunks(provider.chat({
            model: 'gemini-2.5-flash',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'k' },
        }));
        expect(gemChunks[0]).toMatchObject({ thinking: 'Gem think', reasoningField: 'thought' });

        // 4. think_tag (streamed + flushed unclosed tag)
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { content: '<think>Tag ' } }] };
            yield { choices: [{ delta: { content: 'think</think>Tag answer' }, finish_reason: 'stop' }] };
        })());
        const tagChunks = await collectChunks(provider.chat({
            model: 'local-qwen',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'http://localhost:8000/v1', apiKey: 'k' },
        }));
        expect(tagChunks[0]).toMatchObject({ thinking: 'Tag ', reasoningField: 'think_tag' });
        expect(tagChunks[1]).toMatchObject({ thinking: 'think', reasoningField: 'think_tag', content: 'Tag answer' });

        // 5. think_tag flush at end of stream when closing tag missing
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { content: '<think>Unclosed' } }] };
        })());
        const flushChunks = await collectChunks(provider.chat({
            model: 'local-qwen',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'http://localhost:8000/v1', apiKey: 'k' },
        }));
        const flushedThinking = flushChunks.find(c => c.thinking);
        expect(flushedThinking).toMatchObject({ thinking: 'Unclosed', reasoningField: 'think_tag' });
    });

    it('captures reasoningDetails and falls back to extracted text only when delta.reasoning is absent', async () => {
        // Case A: reasoning_details only (no delta.reasoning) -> fallback extracts text without dropping details
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield {
                choices: [{
                    delta: {
                        reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Plan A ' }],
                    },
                }],
            };
            yield {
                choices: [{
                    delta: {
                        reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Plan B', signature: 'sig_1' }],
                    },
                }],
            };
            yield {
                choices: [{
                    delta: { content: 'Done' },
                    finish_reason: 'stop',
                }],
            };
        })());

        const fallbackChunks = await collectChunks(provider.chat({
            model: 'anthropic/claude-sonnet-4',
            messages: [{ role: 'user', content: 'Plan' }],
            config: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k' },
        }));

        expect(fallbackChunks.map(c => c.thinking).filter(Boolean).join('')).toBe('Plan A Plan B');
        expect(fallbackChunks[0]!.reasoningField).toBe('reasoning');
        const finishedChunk = fallbackChunks.find(c => c.stopReason === 'end_turn');
        expect(finishedChunk?.reasoningDetails).toEqual([
            { type: 'reasoning.text', index: 0, text: 'Plan A Plan B', signature: 'sig_1' },
        ]);

        // Case B: both delta.reasoning AND delta.reasoning_details present -> no double-counting
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield {
                choices: [{
                    delta: {
                        reasoning: 'Plan A ',
                        reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Plan A ' }],
                    },
                }],
            };
            yield {
                choices: [{
                    delta: {
                        reasoning: 'Plan B',
                        reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Plan B', signature: 'sig_2' }],
                    },
                }],
            };
            // Stream ends without finish_reason -> remainingReasoningDetails flushed after loop
        })());

        const bothChunks = await collectChunks(provider.chat({
            model: 'anthropic/claude-sonnet-4',
            messages: [{ role: 'user', content: 'Plan' }],
            config: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k' },
        }));

        expect(bothChunks.map(c => c.thinking).filter(Boolean).join('')).toBe('Plan A Plan B');
        const flushedDetails = bothChunks.find(c => c.reasoningDetails)?.reasoningDetails;
        expect(flushedDetails).toEqual([
            { type: 'reasoning.text', index: 0, text: 'Plan A Plan B', signature: 'sig_2' },
        ]);
    });

    it('prefers delta.reasoning over delta.reasoning_content on OpenRouter', async () => {
        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield {
                choices: [{
                    delta: {
                        reasoning_content: 'Compat field',
                        reasoning: 'OpenRouter canonical',
                    },
                }],
            };
            yield { choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] };
        })());

        const chunks = await collectChunks(provider.chat({
            model: 'deepseek/deepseek-r1',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'k' },
        }));
        expect(chunks[0]).toMatchObject({ thinking: 'OpenRouter canonical', reasoningField: 'reasoning' });
    });

    it('flushes buffered ThinkTagParser prefix when out-of-band reasoning starts mid-stream and supports safe custom fields', async () => {
        // 1. Buffered "<thi" prefix flushed when reasoning_content arrives next
        const parser1 = new StreamReasoningParser();
        expect(parser1.processDelta({ content: '<thi' })).toEqual({});
        expect(parser1.processDelta({ reasoning_content: 'Thought', content: 'Answer' })).toEqual({
            thinking: 'Thought',
            reasoningField: 'reasoning_content',
            content: '<thiAnswer',
        });

        // 2. Buffered whitespace flushed when reasoning_details arrives next
        const parser2 = new StreamReasoningParser();
        expect(parser2.processDelta({ content: '  ' })).toEqual({});
        expect(parser2.processDelta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'blob' }] })).toEqual({
            content: '  ',
        });
        expect(parser2.processDelta({ content: 'Done' })).toEqual({ content: 'Done' });

        // 3. Custom spec.interleaved.field validation and capture
        expect(isOutOfBandReasoningField('reasoning_text')).toBe(true);
        expect(isOutOfBandReasoningField('role')).toBe(false);
        expect(isOutOfBandReasoningField('__proto__')).toBe(false);
        expect(isOutOfBandReasoningField('reasoning_details')).toBe(false);
        expect(isOutOfBandReasoningField('think_tag')).toBe(false);

        updateDynamicModelCatalog({
            customgw: {
                models: {
                    'custom-reasoner': {
                        reasoning: true,
                        interleaved: { field: 'reasoning_text' },
                        limit: { context: 64000 },
                    },
                },
            },
        });

        mockChatCompletionsCreate.mockResolvedValueOnce((async function* () {
            yield { choices: [{ delta: { reasoning_text: 'Custom think' } }] };
            yield { choices: [{ delta: { content: 'Custom answer' }, finish_reason: 'stop' }] };
        })());

        const customChunks = await collectChunks(provider.chat({
            model: 'custom-reasoner',
            messages: [{ role: 'user', content: 'Hi' }],
            config: { baseUrl: 'http://localhost:8000/v1', apiKey: 'k' },
        }));
        expect(customChunks[0]).toMatchObject({ thinking: 'Custom think', reasoningField: 'reasoning_text' });
    });
});

describe('Preserved reasoning pass-back in buildChatParams / mapMessages', () => {
    afterEach(() => {
        clearDynamicModelCatalog();
    });

    it('preserves reasoning_content across all user turns on DeepSeek / compat endpoints', () => {
        const messages: ChatMessage[] = [
            { role: 'system', content: 'System' },
            { role: 'user', content: 'Turn 1 prompt' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Turn 1 thought',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: { command: 'ls' } } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'file.ts' },
            { role: 'assistant', content: 'Turn 1 done', thinking: 'Turn 1 final thought' },
            { role: 'user', content: 'Turn 2 prompt' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Turn 2 step 1 design',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'c2', function: { name: 'run_shell', arguments: { command: 'which chromium' } } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: '/usr/bin/chromium' },
        ];

        const params = buildChatParams(
            { model: 'deepseek-reasoner', messages },
            'https://api.deepseek.com/v1',
            'deepseek'
        );

        const mapped = params.messages as any[];
        expect(mapped[2].reasoning_content).toBe('Turn 1 thought');
        expect(mapped[4].reasoning_content).toBe('Turn 1 final thought');
        expect(mapped[6].reasoning_content).toBe('Turn 2 step 1 design');
    });

    it('keeps preserved reasoning_content across synthetic tool-image user messages and prior turns', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Initial plan' },
            {
                role: 'assistant',
                content: 'Planned',
                thinking: 'Initial architectural plan',
                metadata: { reasoningField: 'reasoning_content' },
            },
            { role: 'user', content: 'Build pagoda and inspect screenshot' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Pagoda layout specs...',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'call_img', function: { name: 'read_file', arguments: { filePath: '/project/pagoda.png' } } }],
            },
            {
                role: 'tool',
                tool_call_id: 'call_img',
                content: 'image',
                images: [SAMPLE_PNG],
            },
            {
                role: 'assistant',
                content: '',
                thinking: 'Screenshot shows missing roof tier, fixing...',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'call_edit', function: { name: 'edit_file', arguments: { filePath: 'pagoda.html' } } }],
            },
            { role: 'tool', tool_call_id: 'call_edit', content: 'ok' },
        ];

        const params = buildChatParams(
            { model: 'deepseek-reasoner', messages },
            'https://api.deepseek.com/v1',
            'deepseek'
        );

        const mapped = params.messages as any[];
        expect(mapped.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'tool', 'user', 'assistant', 'tool']);
        expect(mapped[1].reasoning_content).toBe('Initial architectural plan');
        expect(mapped[3].reasoning_content).toBe('Pagoda layout specs...');
        expect(mapped[6].reasoning_content).toBe('Screenshot shows missing roof tier, fixing...');
    });

    it('injects empty reasoning_content on tool-call assistant messages across turns only when required, and skips plain assistant messages', () => {
        const deepseekMessages: ChatMessage[] = [
            { role: 'assistant', content: '[CONVERSATION HISTORY COMPACTED] summary' },
            { role: 'user', content: 'Turn 1' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Step 1 thinking',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
            { role: 'user', content: 'Turn 2' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c3', function: { name: 'read_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c3', content: 'ok' },
        ];

        const dsParams = buildChatParams(
            { model: 'deepseek-reasoner', messages: deepseekMessages },
            'https://api.deepseek.com/v1'
        );
        expect('reasoning_content' in (dsParams.messages[0] as any)).toBe(false);
        expect((dsParams.messages[2] as any).reasoning_content).toBe('Step 1 thinking');
        expect((dsParams.messages[4] as any).reasoning_content).toBe('');
        expect((dsParams.messages[7] as any).reasoning_content).toBe('');

        const nonReasoningMessages: ChatMessage[] = [
            { role: 'user', content: 'Run tool' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
        ];

        const nonReasoningParams = buildChatParams(
            { model: 'gpt-4o', messages: nonReasoningMessages },
            'http://localhost:8000/v1'
        );
        expect('reasoning_content' in (nonReasoningParams.messages[1] as any)).toBe(false);
    });

    it('re-wraps think_tag reasoning back into content across prior and current turns', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Old turn' },
            { role: 'assistant', content: 'Old answer', thinking: 'Old think', metadata: { reasoningField: 'think_tag' } },
            { role: 'user', content: 'Current turn' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Designing step 1',
                metadata: { reasoningField: 'think_tag' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: 'Intermediate text',
                thinking: 'Step 2 notes',
                metadata: { reasoningField: 'think_tag' },
            },
        ];

        const params = buildChatParams(
            { model: 'local-qwen', messages },
            'http://localhost:8000/v1'
        );
        const mapped = params.messages as any[];
        expect(mapped[1].content).toBe('<think>Old think</think>Old answer');
        expect(mapped[3].content).toBe('<think>Designing step 1</think>');
        expect(mapped[5].content).toBe('<think>Step 2 notes</think>Intermediate text');
    });

    it('echoes reasoning_details verbatim and falls back to reasoning across all turns on OpenRouter', () => {
        const prevDetails = [{ type: 'reasoning.text', index: 0, text: 'Old OR', signature: 'sig_old' }];
        const details = [{ type: 'reasoning.text', index: 0, text: 'OR detailed', signature: 'sig_x' }];
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Prev turn' },
            {
                role: 'assistant',
                content: 'Prev reply',
                thinking: 'Old OR',
                metadata: {
                    reasoningField: 'reasoning',
                    reasoningDetails: prevDetails,
                },
            },
            { role: 'user', content: 'Current turn' },
            {
                role: 'assistant',
                content: '',
                thinking: 'OR detailed',
                metadata: {
                    reasoningField: 'reasoning',
                    reasoningDetails: details,
                },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Plain OR reasoning',
                metadata: { reasoningField: 'reasoning' },
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
        ];

        const params = buildChatParams(
            { model: 'anthropic/claude-sonnet-4', messages },
            'https://openrouter.ai/api/v1',
            'openrouter'
        );
        const mapped = params.messages as any[];
        expect(mapped[1].reasoning_details).toEqual(prevDetails);
        expect(mapped[1].reasoning).toBeUndefined();

        expect(mapped[3].reasoning_details).toEqual(details);
        expect(mapped[3].reasoning).toBeUndefined();

        expect(mapped[5].reasoning).toBe('Plain OR reasoning');
        expect(mapped[5].reasoning_details).toBeUndefined();
    });

    it('falls back to reasoning rather than reasoning_content on OpenRouter even when model spec uses reasoning_content', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'R1 via OpenRouter without reasoningField metadata',
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
        ];

        const params = buildChatParams(
            { model: 'deepseek/deepseek-r1', messages },
            'https://openrouter.ai/api/v1',
            'openrouter'
        );
        const asst = params.messages[1] as any;
        expect(asst.reasoning).toBe('R1 via OpenRouter without reasoningField metadata');
        expect(asst.reasoning_content).toBeUndefined();
    });

    it('never attaches preserved reasoning on official OpenAI or Azure endpoints or when thinking is false', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Turn 1' },
            {
                role: 'assistant',
                content: 'Turn 1 reply',
                thinking: 'Prior turn thought',
                metadata: {
                    reasoningField: 'reasoning_content',
                    reasoningDetails: [{ type: 'reasoning.text', text: 'Prior turn thought' }],
                },
            },
            { role: 'user', content: 'Test' },
            {
                role: 'assistant',
                content: 'Working',
                thinking: 'Internal thought',
                metadata: {
                    reasoningField: 'reasoning_content',
                    reasoningDetails: [{ type: 'reasoning.text', text: 'Internal thought' }],
                },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
        ];

        const openaiParams = buildChatParams({ model: 'gpt-5.2', messages }, 'https://api.openai.com/v1');
        const azureParams = buildChatParams({ model: 'gpt-5.2', messages }, 'https://res.openai.azure.com/');
        const disabledCompatParams = buildChatParams(
            { model: 'deepseek-reasoner', messages, thinking: false },
            'https://api.deepseek.com/v1'
        );
        const disabledOrParams = buildChatParams(
            { model: 'deepseek/deepseek-r1', messages, thinking: false },
            'https://openrouter.ai/api/v1',
            'openrouter'
        );

        for (const p of [openaiParams, azureParams, disabledCompatParams, disabledOrParams]) {
            for (const asst of (p.messages as any[]).filter(m => m.role === 'assistant')) {
                expect(asst.reasoning_content).toBeUndefined();
                expect(asst.reasoning).toBeUndefined();
                expect(asst.reasoning_details).toBeUndefined();
            }
            expect((p.messages[1] as any).content).toBe('Turn 1 reply');
            expect((p.messages[3] as any).content).toBe('Working');
        }
    });

    it('defaults mapOpenAIMessages without options to preserving nothing for backwards compatibility', () => {
        const mapped = mapOpenAIMessages([
            { role: 'user', content: 'Hi' },
            {
                role: 'assistant',
                content: 'Working',
                thinking: 'Secret',
                metadata: { reasoningField: 'reasoning_content' },
            },
        ]);
        expect((mapped[1] as any).reasoning_content).toBeUndefined();
    });

    it('resolves named registry provider baseUrl in OpenAIProvider.chat so reasoning_content is preserved', async () => {
        const dsProvider = new OpenAIProvider();
        dsProvider.name = 'deepseek';

        let capturedParams: any = null;
        mockChatCompletionsCreate.mockImplementationOnce((params) => {
            capturedParams = params;
            return (async function* () {
                yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
            })();
        });

        await collectChunks(dsProvider.chat({
            model: 'deepseek-reasoner',
            messages: [
                { role: 'user', content: 'Build' },
                {
                    role: 'assistant',
                    content: '',
                    thinking: 'Design state',
                    metadata: { reasoningField: 'reasoning_content' },
                    tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
                },
                { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            ],
            config: { apiKey: 'ds-key' },
        }));

        expect((capturedParams.messages[1] as any).reasoning_content).toBe('Design state');
    });

    it('omits out-of-band reasoning pass-back on Groq and Gemini OpenAI-compat endpoints', () => {
        const groqMessages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Groq reasoning',
                metadata: { reasoningField: 'reasoning' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
        ];

        const groqUrlParams = buildChatParams(
            { model: 'deepseek-r1-distill-llama-70b', messages: groqMessages },
            'https://api.groq.com/openai/v1'
        );
        const groqNamedParams = buildChatParams(
            { model: 'deepseek-r1-distill-llama-70b', messages: groqMessages },
            'https://custom-proxy.example.com/v1',
            'groq'
        );

        const geminiMessages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Gemini thought',
                metadata: { reasoningField: 'thought' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
        ];
        const geminiUrlParams = buildChatParams(
            { model: 'gemini-2.5-flash', messages: geminiMessages },
            'https://generativelanguage.googleapis.com/v1beta/openai'
        );
        const geminiNamedParams = buildChatParams(
            { model: 'gemini-2.5-flash', messages: geminiMessages },
            'https://custom-proxy.example.com/v1',
            'gemini'
        );

        for (const params of [groqUrlParams, groqNamedParams, geminiUrlParams, geminiNamedParams]) {
            for (const msg of params.messages as any[]) {
                if (msg.role === 'assistant') {
                    expect(msg.reasoning).toBeUndefined();
                    expect(msg.reasoning_content).toBeUndefined();
                    expect(msg.thought).toBeUndefined();
                    expect('reasoning_content' in msg).toBe(false);
                }
            }
        }
    });

    it('does not inject empty reasoning_content on compat tool calls when turn uses think_tag, reasoning, or boolean interleaved', () => {
        const thinkTagMessages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Tagged step 1',
                metadata: { reasoningField: 'think_tag' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
        ];

        const qwenParams = buildChatParams(
            { model: 'qwen3-thinking', messages: thinkTagMessages },
            'http://localhost:8000/v1'
        );
        expect((qwenParams.messages[1] as any).content).toBe('<think>Tagged step 1</think>');
        expect('reasoning_content' in (qwenParams.messages[3] as any)).toBe(false);

        const reasoningFieldMessages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Step 1',
                metadata: { reasoningField: 'reasoning' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
        ];
        const dsReasoningParams = buildChatParams(
            { model: 'deepseek-r1', messages: reasoningFieldMessages },
            'http://localhost:8000/v1'
        );
        expect('reasoning_content' in (dsReasoningParams.messages[3] as any)).toBe(false);

        updateDynamicModelCatalog({
            anthropic: {
                models: {
                    'claude-native-interleaved': {
                        reasoning: true,
                        interleaved: true,
                        limit: { context: 200000 },
                    },
                },
            },
        });
        const boolInterleavedParams = buildChatParams(
            {
                model: 'claude-native-interleaved',
                messages: [
                    { role: 'user', content: 'Check' },
                    {
                        role: 'assistant',
                        content: '',
                        tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
                    },
                    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
                ],
            },
            'http://localhost:8000/v1'
        );
        expect('reasoning_content' in (boolInterleavedParams.messages[1] as any)).toBe(false);
    });

    it('replays reasoning_details on non-OpenRouter compat gateways and echoes custom interleaved fields', () => {
        updateDynamicModelCatalog({
            customgw: {
                models: {
                    'minimax-details': {
                        reasoning: true,
                        interleaved: { field: 'reasoning_details' },
                        limit: { context: 128000 },
                    },
                    'custom-text-reasoner': {
                        reasoning: true,
                        interleaved: { field: 'reasoning_text' },
                        limit: { context: 128000 },
                    },
                },
            },
        });

        const details = [{ type: 'reasoning.text', index: 0, text: 'Gateway thought', signature: 'sig_gw' }];
        const gwDetailsParams = buildChatParams(
            {
                model: 'minimax-details',
                messages: [
                    { role: 'user', content: 'Plan' },
                    {
                        role: 'assistant',
                        content: '',
                        thinking: 'Gateway thought',
                        metadata: { reasoningField: 'reasoning', reasoningDetails: details },
                        tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
                    },
                    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
                ],
            },
            'https://api.minimax.io/v1'
        );
        const gwAsst = gwDetailsParams.messages[1] as any;
        expect(gwAsst.reasoning_details).toEqual(details);
        expect(gwAsst.reasoning).toBeUndefined();
        expect(gwAsst.reasoning_content).toBeUndefined();

        const customFieldParams = buildChatParams(
            {
                model: 'custom-text-reasoner',
                messages: [
                    { role: 'user', content: 'Plan' },
                    {
                        role: 'assistant',
                        content: '',
                        thinking: 'Custom field thought',
                        metadata: { reasoningField: 'reasoning_text' },
                        tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
                    },
                    { role: 'tool', tool_call_id: 'c1', content: 'ok' },
                ],
            },
            'http://localhost:8000/v1'
        );
        expect((customFieldParams.messages[1] as any).reasoning_text).toBe('Custom field thought');
    });

    it('always sends reasoning instead of reasoning_content or thought on OpenRouter when details are absent', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Solve' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Step 1',
                metadata: { reasoningField: 'reasoning_content' },
                tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c1', content: 'ok' },
            {
                role: 'assistant',
                content: '',
                thinking: 'Step 2',
                metadata: { reasoningField: 'thought' },
                tool_calls: [{ id: 'c2', function: { name: 'write_file', arguments: {} } }],
            },
            { role: 'tool', tool_call_id: 'c2', content: 'ok' },
        ];

        const params = buildChatParams(
            { model: 'deepseek/deepseek-r1', messages },
            'https://openrouter.ai/api/v1',
            'openrouter'
        );
        const mapped = params.messages as any[];
        expect(mapped[1].reasoning).toBe('Step 1');
        expect(mapped[1].reasoning_content).toBeUndefined();
        expect(mapped[3].reasoning).toBe('Step 2');
        expect(mapped[3].thought).toBeUndefined();
    });

    it('enables preserved thinking (clear_thinking: false) on Z.ai and ZhipuAI endpoints and disables cleanly when thinking is false', () => {
        expect(isZhipuEndpoint('https://api.z.ai/api/paas/v4')).toBe(true);
        expect(isZhipuEndpoint('https://api.z.ai/api/coding/paas/v4')).toBe(true);
        expect(isZhipuEndpoint('https://open.bigmodel.cn/api/paas/v4')).toBe(true);
        expect(isZhipuEndpoint('https://custom-proxy.example.com/v1', 'zai')).toBe(true);
        expect(isZhipuEndpoint('https://custom-proxy.example.com/v1', 'zhipuai-coding-plan')).toBe(true);
        expect(isZhipuEndpoint('https://api.deepseek.com/v1', 'deepseek')).toBe(false);

        const messages: ChatMessage[] = [
            { role: 'user', content: 'Turn 1' },
            {
                role: 'assistant',
                content: 'Turn 1 reply',
                thinking: 'GLM turn 1 thought',
                metadata: { reasoningField: 'reasoning_content' },
            },
            { role: 'user', content: 'Turn 2' },
        ];

        const zaiParams = buildChatParams(
            { model: 'glm-4.7', messages },
            'https://api.z.ai/api/paas/v4',
            'zai'
        ) as any;
        expect(zaiParams.thinking).toEqual({ type: 'enabled', clear_thinking: false });
        expect(zaiParams.messages[1].reasoning_content).toBe('GLM turn 1 thought');

        const bigmodelParams = buildChatParams(
            { model: 'glm-5.3', messages },
            'https://open.bigmodel.cn/api/paas/v4',
            'zhipuai'
        ) as any;
        expect(bigmodelParams.thinking).toEqual({ type: 'enabled', clear_thinking: false });
        expect(bigmodelParams.messages[1].reasoning_content).toBe('GLM turn 1 thought');

        const zaiNonReasoningParams = buildChatParams(
            { model: 'glm-4-flash', messages: [{ role: 'user', content: 'Hi' }] },
            'https://api.z.ai/api/paas/v4',
            'zai'
        ) as any;
        expect(zaiNonReasoningParams.thinking).toBeUndefined();

        const zaiDisabledParams = buildChatParams(
            { model: 'glm-4.7', messages, thinking: false },
            'https://api.z.ai/api/paas/v4',
            'zai'
        ) as any;
        expect(zaiDisabledParams.thinking).toEqual({ type: 'disabled' });
        expect(zaiDisabledParams.chat_template_kwargs).toBeUndefined();
        expect(zaiDisabledParams.messages[1].reasoning_content).toBeUndefined();

        const deepseekParams = buildChatParams(
            { model: 'deepseek-reasoner', messages },
            'https://api.deepseek.com/v1',
            'deepseek'
        ) as any;
        expect(deepseekParams.thinking).toBeUndefined();
    });
});

describe('OllamaProvider preserved thinking pass-back', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockOllamaShow.mockResolvedValue({ model_info: { 'qwen3.context_length': 131072 } });
    });

    it('preserves thinking across prior and current turns including mid-turn images, and honors preserveReasoning flag', () => {
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Turn 1' },
            { role: 'assistant', content: 'T1 reply', thinking: 'T1 think' },
            { role: 'user', content: 'Turn 2' },
            {
                role: 'assistant',
                content: '',
                thinking: 'T2 step 1 think',
                tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: { filePath: '/project/pagoda.png' } } }],
            },
            { role: 'tool', content: 'image', images: [SAMPLE_PNG], metadata: { tool: { name: 'read_file', status: 'success' } } },
            {
                role: 'assistant',
                content: '',
                thinking: 'T2 step 2 think',
                tool_calls: [{ id: 'c2', function: { name: 'edit_file', arguments: {} } }],
            },
            { role: 'tool', content: 'ok', metadata: { tool: { name: 'edit_file', status: 'success' } } },
        ];

        const preserved = mapOllamaMessages(messages);
        expect(preserved[1]!.thinking).toBe('T1 think');
        expect(preserved[3]!.thinking).toBe('T2 step 1 think');
        expect(preserved[6]!.thinking).toBe('T2 step 2 think');

        const disabled = mapOllamaMessages(messages, { preserveReasoning: false });
        expect(disabled[1]!.thinking).toBeUndefined();
        expect(disabled[3]!.thinking).toBeUndefined();
        expect(disabled[6]!.thinking).toBeUndefined();
    });

    it('passes preserveReasoning based on options.thinking in OllamaProvider.chat', async () => {
        const ollamaProvider = new OllamaProvider();
        const messages: ChatMessage[] = [
            { role: 'user', content: 'Turn 1' },
            { role: 'assistant', content: 'Done 1', thinking: 'Prior thought' },
            { role: 'user', content: 'Build' },
            { role: 'assistant', content: '', thinking: 'Current thought', tool_calls: [{ id: 'c1', function: { name: 'run_shell', arguments: {} } }] },
            { role: 'tool', content: 'ok' },
        ];

        mockOllamaChat.mockResolvedValueOnce((async function* () {
            yield { message: { content: 'Done' }, done: true, done_reason: 'stop' };
        })());
        await collectChunks(ollamaProvider.chat({ model: 'qwen3', messages }));
        expect(mockOllamaChat.mock.calls[0]![0].messages[1].thinking).toBe('Prior thought');
        expect(mockOllamaChat.mock.calls[0]![0].messages[3].thinking).toBe('Current thought');

        mockOllamaChat.mockResolvedValueOnce((async function* () {
            yield { message: { content: 'Done' }, done: true, done_reason: 'stop' };
        })());
        await collectChunks(ollamaProvider.chat({ model: 'qwen3', messages, thinking: false }));
        expect(mockOllamaChat.mock.calls[1]![0].messages[1].thinking).toBeUndefined();
        expect(mockOllamaChat.mock.calls[1]![0].messages[3].thinking).toBeUndefined();
    });
});

describe('End-to-end runAgentLoop + OpenAIProvider + JSONL round-trip', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('preserves reasoning across multi-round tools and subsequent user turns after JSONL round-trip', async () => {
        vi.spyOn(toolRegistry, 'dispatch').mockResolvedValue({
            content: '/usr/bin/chromium',
            status: 'success',
        });

        const capturedCalls: any[] = [];
        mockChatCompletionsCreate.mockImplementation((params) => {
            capturedCalls.push(params);
            const idx = capturedCalls.length;
            return (async function* () {
                if (idx === 1) {
                    yield { choices: [{ delta: { reasoning_content: 'Pagoda architecture plan...' } }] };
                    yield {
                        choices: [{
                            delta: {
                                tool_calls: [{
                                    index: 0,
                                    id: 'call_shell_1',
                                    function: { name: 'run_shell', arguments: '{"command":"which chromium"}' },
                                }],
                            },
                            finish_reason: 'tool_calls',
                        }],
                    };
                } else if (idx === 2) {
                    yield {
                        choices: [{
                            delta: {
                                reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Chromium ready.', signature: 'sig_final' }],
                            },
                        }],
                    };
                    yield { choices: [{ delta: { content: 'Built pagoda.html' }, finish_reason: 'stop' }] };
                } else {
                    yield { choices: [{ delta: { content: 'Added trees.' }, finish_reason: 'stop' }] };
                }
            })();
        });

        const provider = new OpenAIProvider();
        const config = { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'ds-key' };

        let turn1Messages: ChatMessage[] = [];
        for await (const event of runAgentLoop({
            provider,
            providerConfig: config,
            model: 'deepseek-reasoner',
            messages: [
                { role: 'system', content: 'Sys' },
                { role: 'user', content: 'Build 3D pagoda' },
            ],
            tools: [],
            signal: new AbortController().signal,
            autoCompact: false,
        })) {
            if (event.type === 'done') {
                turn1Messages = event.messages;
            }
        }

        // Round 2 saw Round 1's reasoning_content
        expect(capturedCalls).toHaveLength(2);
        const round2Asst = capturedCalls[1].messages[2];
        expect(round2Asst.reasoning_content).toBe('Pagoda architecture plan...');

        // Verify persisted metadata and reasoningDetails on Turn 1 messages
        const toolAsstMsg = turn1Messages.find(m => m.role === 'assistant' && m.tool_calls);
        expect(toolAsstMsg?.thinking).toBe('Pagoda architecture plan...');
        expect(toolAsstMsg?.metadata?.reasoningField).toBe('reasoning_content');

        const finalAsstMsg = turn1Messages[turn1Messages.length - 1]!;
        expect(finalAsstMsg.metadata?.reasoningDetails).toEqual([
            { type: 'reasoning.text', index: 0, text: 'Chromium ready.', signature: 'sig_final' },
        ]);
        expect(finalAsstMsg.metadata?.reasoningField).toBe('reasoning');

        // JSONL round-trip preserves thinking, reasoningDetails, and metadata.reasoningField
        const jsonl = serializeMessagesAndFlags(turn1Messages);
        const restored = parseMessagesFromJSONL(jsonl).messages;
        expect(restored[2]?.thinking).toBe('Pagoda architecture plan...');
        expect(restored[2]?.metadata?.reasoningField).toBe('reasoning_content');
        expect(restored[restored.length - 1]?.metadata?.reasoningDetails).toEqual(finalAsstMsg.metadata?.reasoningDetails);
        expect(restored[restored.length - 1]?.metadata?.reasoningField).toBe('reasoning');

        // Turn 2 (new user message after JSONL restore) preserves Turn 1's reasoning across turns
        for await (const _ of runAgentLoop({
            provider,
            providerConfig: config,
            model: 'deepseek-reasoner',
            messages: [
                ...restored,
                { role: 'user', content: 'Add cherry trees' },
            ],
            tools: [],
            signal: new AbortController().signal,
            autoCompact: false,
        })) {}

        expect(capturedCalls).toHaveLength(3);
        const turn2PriorAsst1 = capturedCalls[2].messages[2];
        const turn2PriorAsst2 = capturedCalls[2].messages[4];
        expect(turn2PriorAsst1.reasoning_content).toBe('Pagoda architecture plan...');
        expect(turn2PriorAsst2.reasoning_details).toEqual([
            { type: 'reasoning.text', index: 0, text: 'Chromium ready.', signature: 'sig_final' },
        ]);
        expect(turn2PriorAsst2.reasoning_content).toBeUndefined();
    });
});
