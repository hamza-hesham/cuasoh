import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { ChatMessage, AIProvider } from '../../providers/types.js';
import type { SessionFlag, CompactionFlag, ContextLevelFlag, Session } from '../../state/sessions.js';

// ---------------------------------------------------------------------------
// Mocks — must come before the module import
// ---------------------------------------------------------------------------

// sessionStore
const mockGetSnapshot = vi.fn<() => Session | null>();
const mockUpdateSession = vi.fn();
vi.mock('../../state/SessionProvider.js', () => ({
    sessionStore: {
        getSnapshot: () => mockGetSnapshot(),
        updateSession: (...args: any[]) => mockUpdateSession(...args),
    },
}));

// UIProvider
const mockSetGlobalStatus = vi.fn();
const mockSetGlobalIsStreaming = vi.fn();
vi.mock('../../state/UIProvider.js', () => ({
    setGlobalStatus: (...args: any[]) => mockSetGlobalStatus(...args),
    setGlobalIsStreaming: (...args: any[]) => mockSetGlobalIsStreaming(...args),
}));

// fs — suppress debug file writes
vi.mock('fs/promises', () => ({
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
}));

// Import after mocks
import {
    formatMessagesForCompaction,
    buildEffectiveMessages,
    getHighestContextTokens,
    maybeCreateContextLevelFlag,
    compactMessages,
    compactSession,
    isCompactingSession,
    prepareEffectiveMessages,
} from '../compaction.js';
import { COMPACTION_BUDGET } from '../../constants/defaults.js';

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

function msg(role: ChatMessage['role'], content: string, extra?: Partial<ChatMessage>): ChatMessage {
    return { role, content, ...extra };
}

function compactionFlag(overrides?: Partial<CompactionFlag>): CompactionFlag {
    return {
        subtype: 'compaction',
        timestamp: '2026-01-01T00:00:00Z',
        messageIndex: 5,
        summary: 'Prior work summary.',
        ...overrides,
    };
}

function contextLevelFlag(overrides?: Partial<ContextLevelFlag>): ContextLevelFlag {
    return {
        subtype: 'context_level',
        timestamp: '2026-01-01T00:00:00Z',
        tokens: 5000,
        contextLength: 100000,
        messageIndex: 5,
        ...overrides,
    };
}

function makeSession(overrides?: Partial<Session>): Session {
    return {
        id: 'test-session',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 25000,
        contextLength: 100000,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: 'build',
        rootPath: '/test',
        settings: { autoAcceptEdits: false, autoPlan: false, fullMode: false },
        ...overrides,
    };
}

/** Creates a fake AIProvider whose chat() returns the given summary text. */
function fakeProvider(summaryText: string, completionTokens = 100): AIProvider {
    return {
        name: 'test-provider',
        displayName: 'Test',
        isConfigured: () => true,
        listModels: async () => [],
        async *chat() {
            yield { content: summaryText, usage: { prompt_tokens: 0, completion_tokens: completionTokens, total_tokens: completionTokens } };
        },
    };
}

/** Creates a provider that throws during chat. */
function errorProvider(message: string): AIProvider {
    return {
        name: 'error-provider',
        displayName: 'Error',
        isConfigured: () => true,
        listModels: async () => [],
        async *chat() {
            throw new Error(message);
        },
    };
}

/** Creates a provider that returns empty content. */
function emptyProvider(): AIProvider {
    return {
        name: 'empty-provider',
        displayName: 'Empty',
        isConfigured: () => true,
        listModels: async () => [],
        async *chat() {
            yield { content: '', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
        },
    };
}

/** Builds a typical 20-message conversation. */
function buildConversation(count: number): ChatMessage[] {
    const msgs: ChatMessage[] = [msg('system', 'You are a helpful assistant.')];
    for (let i = 1; i < count; i++) {
        msgs.push(msg(i % 2 === 1 ? 'user' : 'assistant', `Message ${i}`));
    }
    return msgs;
}

// ═══════════════════════════════════════════════════════════════════════════
// TIER 1 — Pure function tests
// ═══════════════════════════════════════════════════════════════════════════

describe('formatMessagesForCompaction', () => {
    it('formats user and assistant messages with role prefix', () => {
        const messages = [
            msg('user', 'Hello'),
            msg('assistant', 'Hi there'),
        ];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('USER: Hello\n\nASSISTANT: Hi there');
    });

    it('filters out system messages', () => {
        const messages = [
            msg('system', 'You are helpful'),
            msg('user', 'Hi'),
        ];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('USER: Hi');
    });

    it('filters out command messages', () => {
        const messages = [
            msg('user', 'Hello'),
            msg('command', '/help output'),
            msg('assistant', 'Here is help'),
        ];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('USER: Hello\n\nASSISTANT: Here is help');
    });

    it('truncates tool role content to 300 chars', () => {
        const longContent = 'x'.repeat(500);
        const messages = [msg('tool', longContent)];
        const result = formatMessagesForCompaction(messages);
        expect(result).toContain('TOOL: ' + 'x'.repeat(300));
        expect(result).toContain('[... truncated, 500 chars total]');
    });

    it('does not truncate non-tool content', () => {
        const longContent = 'x'.repeat(500);
        const messages = [msg('user', longContent)];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('USER: ' + longContent);
    });

    it('formats tool_calls with function name and truncated args', () => {
        const messages: ChatMessage[] = [{
            role: 'assistant',
            content: 'Let me check.',
            tool_calls: [{
                id: 'tc1',
                type: 'function',
                function: { name: 'read_file', arguments: '{"path": "/foo/bar.ts"}' },
            }],
        }];
        const result = formatMessagesForCompaction(messages);
        expect(result).toContain('[Tool Call: read_file({"path": "/foo/bar.ts"})]');
        expect(result).toContain('Let me check.');
    });

    it('truncates tool_call arguments to 200 chars', () => {
        const longArgs = 'a'.repeat(300);
        const messages: ChatMessage[] = [{
            role: 'assistant',
            content: '',
            tool_calls: [{
                id: 'tc1',
                type: 'function',
                function: { name: 'write', arguments: longArgs },
            }],
        }];
        const result = formatMessagesForCompaction(messages);
        expect(result).toContain('a'.repeat(200));
        expect(result).toContain('[... truncated, 300 chars total]');
    });

    it('handles messages with no content (undefined)', () => {
        const messages: ChatMessage[] = [{ role: 'user', content: '' }];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('USER: ');
    });

    it('returns empty string for empty array', () => {
        expect(formatMessagesForCompaction([])).toBe('');
    });

    it('handles tool_calls with object arguments (non-string)', () => {
        const messages: ChatMessage[] = [{
            role: 'assistant',
            content: '',
            tool_calls: [{
                id: 'tc1',
                type: 'function',
                function: { name: 'edit', arguments: { path: '/a.ts', line: 5 } },
            }],
        }];
        const result = formatMessagesForCompaction(messages);
        expect(result).toContain('[Tool Call: edit({"path":"/a.ts","line":5})]');
    });
});

// ---------------------------------------------------------------------------

describe('buildEffectiveMessages', () => {
    it('returns messages unchanged when no compaction flags exist', () => {
        const messages = [msg('system', 'sys'), msg('user', 'hi'), msg('assistant', 'hello')];
        const result = buildEffectiveMessages(messages, []);
        expect(result).toEqual(messages);
    });

    it('returns messages unchanged with only context_level flags', () => {
        const messages = [msg('system', 'sys'), msg('user', 'hi')];
        const flags: SessionFlag[] = [contextLevelFlag()];
        const result = buildEffectiveMessages(messages, flags);
        expect(result).toEqual(messages);
    });

    it('produces [system, summary, tail] with a compaction flag', () => {
        const messages = [
            msg('system', 'sys'),
            msg('user', 'old msg 1'),
            msg('assistant', 'old msg 2'),
            msg('user', 'old msg 3'),
            msg('assistant', 'old msg 4'),
            msg('user', 'recent 1'),          // index 5
            msg('assistant', 'recent 2'),      // index 6
        ];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 5, summary: 'Old stuff happened.' })];
        const result = buildEffectiveMessages(messages, flags);

        expect(result).toHaveLength(4); // system + summary + 2 tail
        expect(result[0]?.role).toBe('system');
        expect(result[1]?.content).toContain('[CONVERSATION HISTORY COMPACTED]');
        expect(result[1]?.content).toContain('Old stuff happened.');
        expect(result[2]?.content).toBe('recent 1');
        expect(result[3]?.content).toBe('recent 2');
    });

    it('sets summary role to "user" when tail starts with assistant', () => {
        const messages = [
            msg('system', 'sys'),
            msg('user', 'old'),
            msg('assistant', 'old reply'),
            msg('assistant', 'continuation'),   // index 3 — tail starts here
            msg('user', 'new'),
        ];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 3 })];
        const result = buildEffectiveMessages(messages, flags);

        // summary should be "user" to avoid two consecutive assistants
        expect(result[1]?.role).toBe('user');
    });

    it('sets summary role to "assistant" when tail starts with user', () => {
        const messages = [
            msg('system', 'sys'),
            msg('user', 'old'),
            msg('assistant', 'old reply'),
            msg('user', 'new question'),        // index 3 — tail starts here
            msg('assistant', 'answer'),
        ];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 3 })];
        const result = buildEffectiveMessages(messages, flags);

        expect(result[1].role).toBe('assistant');
    });

    it('strips system messages from the tail', () => {
        const messages = [
            msg('system', 'sys'),
            msg('user', 'old'),
            msg('system', 'injected sys'),      // index 2 — in tail
            msg('user', 'new'),
        ];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 1 })];
        const result = buildEffectiveMessages(messages, flags);

        // Should be: system + summary + user(new) — the injected system is removed
        const roles = result.map(m => m.role);
        expect(roles.filter(r => r === 'system')).toHaveLength(1);
    });

    it('uses only the latest compaction flag when multiple exist', () => {
        const messages = buildConversation(10);
        const flags: SessionFlag[] = [
            compactionFlag({ messageIndex: 3, summary: 'Early summary' }),
            compactionFlag({ messageIndex: 7, summary: 'Latest summary', timestamp: '2026-02-01T00:00:00Z' }),
        ];
        const result = buildEffectiveMessages(messages, flags);

        expect(result[1].content).toContain('Latest summary');
        expect(result[1].content).not.toContain('Early summary');
    });

    it('handles messageIndex=0 (nothing compacted, full tail)', () => {
        const messages = [msg('system', 'sys'), msg('user', 'hi'), msg('assistant', 'hello')];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 0, summary: 'Nothing' })];
        const result = buildEffectiveMessages(messages, flags);

        // All messages are in tail (after index 0), system stripped from tail
        // Result: system + summary + user + assistant
        expect(result).toHaveLength(4);
        expect(result[0].role).toBe('system');
    });

    it('sets summary metadata.time to the compaction timestamp', () => {
        const messages = [msg('system', 'sys'), msg('user', 'hi'), msg('assistant', 'hello')];
        const flags: SessionFlag[] = [compactionFlag({ messageIndex: 1, timestamp: '2026-06-15T12:00:00Z' })];
        const result = buildEffectiveMessages(messages, flags);

        expect(result[1].metadata?.time).toBe('2026-06-15T12:00:00Z');
    });
});

// ---------------------------------------------------------------------------

describe('getHighestContextTokens', () => {
    it('returns 0 for empty flags', () => {
        expect(getHighestContextTokens([])).toBe(0);
    });

    it('returns 0 when only compaction flags exist', () => {
        const flags: SessionFlag[] = [compactionFlag()];
        expect(getHighestContextTokens(flags)).toBe(0);
    });

    it('returns tokens from a single context_level flag', () => {
        const flags: SessionFlag[] = [contextLevelFlag({ tokens: 8000 })];
        expect(getHighestContextTokens(flags)).toBe(8000);
    });

    it('returns the last context_level flag tokens (not the max)', () => {
        const flags: SessionFlag[] = [
            contextLevelFlag({ tokens: 15000 }),
            contextLevelFlag({ tokens: 8000 }),
        ];
        // Reverses and finds first matching — so last in array wins
        expect(getHighestContextTokens(flags)).toBe(8000);
    });

    it('returns 0 when last boundary is a compaction flag', () => {
        const flags: SessionFlag[] = [
            contextLevelFlag({ tokens: 8000 }),
            compactionFlag(),
        ];
        // Last boundary found is the compaction — returns 0
        expect(getHighestContextTokens(flags)).toBe(0);
    });

    it('returns context_level tokens when it appears after compaction', () => {
        const flags: SessionFlag[] = [
            compactionFlag(),
            contextLevelFlag({ tokens: 12000 }),
        ];
        expect(getHighestContextTokens(flags)).toBe(12000);
    });
});

// ---------------------------------------------------------------------------

describe('maybeCreateContextLevelFlag', () => {
    // FLAG_INTERVAL = max(1000, floor(COMPACTION_BUDGET / 2)) = max(1000, 5000) = 5000

    it('returns null when tokens have not crossed a new interval', () => {
        const result = maybeCreateContextLevelFlag({
            currentUsageTokens: 4000,
            highestContextTokens: 0,
            resolvedContextLength: 100000,
            messageCount: 10,
        });
        expect(result.flag).toBeNull();
        expect(result.highestContextTokens).toBe(0);
    });

    it('creates a flag when crossing the first 5000-token interval', () => {
        const result = maybeCreateContextLevelFlag({
            currentUsageTokens: 5500,
            highestContextTokens: 0,
            resolvedContextLength: 100000,
            messageCount: 10,
        });
        expect(result.flag).not.toBeNull();
        expect(result.flag!.subtype).toBe('context_level');
        expect(result.flag!.tokens).toBe(5500);
        expect(result.flag!.messageIndex).toBe(10);
        expect(result.flag!.contextLength).toBe(100000);
        expect(result.highestContextTokens).toBe(5500);
    });

    it('does not create a flag within the same interval', () => {
        const result = maybeCreateContextLevelFlag({
            currentUsageTokens: 6000,
            highestContextTokens: 5500,
            resolvedContextLength: 100000,
            messageCount: 12,
        });
        // Both floor to 5000, so floored values are equal → no flag
        expect(result.flag).toBeNull();
    });

    it('creates a flag when crossing from 5k to 10k interval', () => {
        const result = maybeCreateContextLevelFlag({
            currentUsageTokens: 10500,
            highestContextTokens: 5500,
            resolvedContextLength: 100000,
            messageCount: 20,
        });
        // floor(10500/5000)*5000 = 10000 > floor(5500/5000)*5000 = 5000
        expect(result.flag).not.toBeNull();
        expect(result.highestContextTokens).toBe(10500);
    });

    it('returns null for zero tokens', () => {
        const result = maybeCreateContextLevelFlag({
            currentUsageTokens: 0,
            highestContextTokens: 0,
            resolvedContextLength: 100000,
            messageCount: 1,
        });
        expect(result.flag).toBeNull();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// TIER 2 — Mocked unit tests
// ═══════════════════════════════════════════════════════════════════════════

describe('compactMessages', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns error when messages array is empty', async () => {
        mockGetSnapshot.mockReturnValue(makeSession());
        const result = await compactMessages([], [], {
            provider: fakeProvider('summary'),
            model: 'test-model',
        });
        expect(result.success).toBe(false);
    });

    it('returns "already compact enough" when scoped messages ≤ keepRecentCount', async () => {
        const messages = buildConversation(8); // 8 messages total
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 20000 }));
        const result = await compactMessages(messages, [], {
            provider: fakeProvider('summary'),
            model: 'test-model',
            keepRecentCount: 10,
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain('compact enough');
    });

    describe('split-point selection with context flags', () => {
        it('picks the largest flag.tokens ≤ targetTokens', async () => {
            // 20 messages: system + alternating user/assistant
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 5, tokens: 5000 }),
                contextLevelFlag({ messageIndex: 10, tokens: 12000 }),
                contextLevelFlag({ messageIndex: 15, tokens: 20000 }),
            ];
            // currentTokens=25000, targetTokens=25000-10000=15000
            // flag at 12000 is the largest ≤ 15000
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('A concise summary'),
                model: 'test-model',
            });

            expect(result.success).toBe(true);
            expect(result.summary).toBe('A concise summary');
            // Split should be at or near messageIndex 10 (snapped to assistant boundary)
            expect(result.messageIndex).toBeDefined();
            expect(result.messageIndex!).toBeLessThanOrEqual(10);
            expect(result.messageIndex!).toBeGreaterThan(0);
        });

        it('falls back to second-to-last flag when none qualifies', async () => {
            // All flags have tokens > targetTokens
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 5, tokens: 18000 }),
                contextLevelFlag({ messageIndex: 10, tokens: 22000 }),
                contextLevelFlag({ messageIndex: 15, tokens: 24000 }),
            ];
            // currentTokens=25000, targetTokens=15000 — all flags > 15000
            // fallback: second-to-last (22000), delta = 25000-22000 = 3000 > 0
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('Fallback summary'),
                model: 'test-model',
            });

            expect(result.success).toBe(true);
        });

        it('falls back to single flag when only one exists', async () => {
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 10, tokens: 20000 }),
            ];
            // single flag, delta = 25000 - 20000 = 5000 > 0
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('Single flag summary'),
                model: 'test-model',
            });

            expect(result.success).toBe(true);
        });

        it('returns error when delta ≤ 0 (no new content since checkpoint)', async () => {
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 10, tokens: 26000 }),
            ];
            // currentTokens=25000, delta = 25000 - 26000 = -1000 ≤ 0
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('should not appear'),
                model: 'test-model',
            });

            expect(result.success).toBe(false);
            expect(result.error).toContain('No new content');
        });

        it('snaps split to nearest assistant boundary', async () => {
            // Create messages where index 9 is user and index 10 is assistant
            const messages = buildConversation(20);
            // With default buildConversation: odd indices = user, even = assistant
            // message[10] is assistant
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 10, tokens: 10000 }),
            ];
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('Snapped summary'),
                model: 'test-model',
            });

            expect(result.success).toBe(true);
            // Split should be on an even index (assistant boundary) since
            // buildConversation puts assistants at even indices
            expect(result.messageIndex! % 2).toBe(0);
        });
    });

    describe('fallback to keepRecentCount', () => {
        it('uses keepRecentCount when no context flags exist', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, [], {
                provider: fakeProvider('Fallback summary'),
                model: 'test-model',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            // Split at messages.length - keepRecentCount = 20 - 5 = 15
            expect(result.messageIndex).toBe(15);
        });

        it('uses keepRecentCount when currentTokens is null', async () => {
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                contextLevelFlag({ messageIndex: 5, tokens: 5000 }),
            ];
            // Even with context flags, if currentTokens is null, falls back
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('Null tokens summary'),
                model: 'test-model',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            expect(result.messageIndex).toBe(15);
        });
    });

    describe('scoping after prior compaction', () => {
        it('only compacts messages after the latest compaction offset', async () => {
            const messages = buildConversation(20);
            const flags: SessionFlag[] = [
                compactionFlag({ messageIndex: 10, summary: 'Prior summary' }),
            ];
            // scopedMessages = messages.slice(10) = 10 messages → still > keepRecentCount(5)
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('Scoped summary'),
                model: 'test-model',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            // Split should be ≥ 10 (compaction offset)
            expect(result.messageIndex!).toBeGreaterThanOrEqual(10);
        });

        it('returns error when scoped messages are already compact enough', async () => {
            const messages = buildConversation(15);
            const flags: SessionFlag[] = [
                compactionFlag({ messageIndex: 10, summary: 'Prior summary' }),
            ];
            // scopedMessages = 5 messages, keepRecentCount = 10 → already compact
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 20000 }));

            const result = await compactMessages(messages, flags, {
                provider: fakeProvider('should not appear'),
                model: 'test-model',
                keepRecentCount: 10,
            });

            expect(result.success).toBe(false);
            expect(result.error).toContain('compact enough');
        });
    });

    describe('provider error handling', () => {
        it('falls back to heuristic summary when provider throws', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, [], {
                provider: errorProvider('Connection refused'),
                model: 'test-model',
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('[SYSTEM NOTE: Older conversation history was truncated');
        });

        it('returns error when provider returns empty response', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, [], {
                provider: emptyProvider(),
                model: 'test-model',
            });

            expect(result.success).toBe(false);
            expect(result.error).toContain('empty response');
        });
    });

    it('calculates tokenCount from targetFlag delta + summaryTokens', async () => {
        const messages = buildConversation(20);
        const flags: SessionFlag[] = [
            contextLevelFlag({ messageIndex: 5, tokens: 5000 }),
            contextLevelFlag({ messageIndex: 10, tokens: 12000 }),
        ];
        // currentTokens=25000, targetTokens=15000, picks flag at 12000
        // preservedTokenCount = (25000 - 12000) + 100 = 13100
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 25000 }));

        const result = await compactMessages(messages, flags, {
            provider: fakeProvider('Token test summary', 100),
            model: 'test-model',
        });

        expect(result.success).toBe(true);
        expect(result.tokenCount).toBe(13100);
    });

    it('calls onChunk callback for each content chunk', async () => {
        const messages = buildConversation(20);
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));
        const chunks: string[] = [];

        await compactMessages(messages, [], {
            provider: fakeProvider('chunk content'),
            model: 'test-model',
            onChunk: (c) => chunks.push(c),
        });

        expect(chunks).toContain('chunk content');
    });
});

// ---------------------------------------------------------------------------

describe('compactSession', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns error when no session exists', async () => {
        mockGetSnapshot.mockReturnValue(null);
        const result = await compactSession({
            provider: fakeProvider('summary'),
            model: 'test-model',
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain('No active session');
    });

    it('returns error when session has no messages', async () => {
        mockGetSnapshot.mockReturnValue(makeSession({ messages: [] }));
        const result = await compactSession({
            provider: fakeProvider('summary'),
            model: 'test-model',
        });
        expect(result.success).toBe(false);
    });

    it('creates a CompactionFlag and ContextLevelFlag on success', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
            contextLength: 100000,
            flags: [],
        });
        mockGetSnapshot.mockReturnValue(session);

        const result = await compactSession({
            provider: fakeProvider('Session summary', 50),
            model: 'test-model',
            session,
            keepRecentCount: 5,
        });

        expect(result.success).toBe(true);
        expect(result.summary).toBe('Session summary');
        expect(mockUpdateSession).toHaveBeenCalledTimes(1);

        // Verify the updater function creates proper flags
        const updater = mockUpdateSession.mock.calls[0][0];
        const updated = updater(session);
        const compFlags = updated.flags.filter((f: SessionFlag) => f.subtype === 'compaction');
        const ctxFlags = updated.flags.filter((f: SessionFlag) => f.subtype === 'context_level');
        expect(compFlags).toHaveLength(1);
        expect(ctxFlags).toHaveLength(1);
        expect(compFlags[0].summary).toBe('Session summary');
    });

    it('filters out stale context_level flags past the split point', async () => {
        const messages = buildConversation(20);
        const existingFlags: SessionFlag[] = [
            contextLevelFlag({ messageIndex: 5, tokens: 5000 }),
            contextLevelFlag({ messageIndex: 12, tokens: 12000 }),
            contextLevelFlag({ messageIndex: 18, tokens: 18000 }),
        ];
        const session = makeSession({
            messages,
            flags: existingFlags,
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        await compactSession({
            provider: fakeProvider('Filter test'),
            model: 'test-model',
            session,
            keepRecentCount: 5,
        });

        const updater = mockUpdateSession.mock.calls[0][0];
        const updated = updater(session);
        // Context flags after the split point (messageIndex > splitIndex=15) should be removed
        const ctxFlags = updated.flags.filter((f: SessionFlag) => f.subtype === 'context_level');
        // Only flags at or before messageIndex 15 are kept, plus the new one
        for (const f of ctxFlags) {
            const cf = f as ContextLevelFlag;
            // The new context flag has messageIndex = messages.length = 20
            // Existing flags at 18 should be filtered out (18 > 15)
            if (cf.messageIndex !== 20) {
                expect(cf.messageIndex).toBeLessThanOrEqual(15);
            }
        }
    });

    it('sets UI status for system-triggered compaction', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        await compactSession({
            provider: fakeProvider('System trigger'),
            model: 'test-model',
            session,
            trigger: 'system',
        });

        expect(mockSetGlobalStatus).toHaveBeenCalledWith('auto-compacting session...');
        // system trigger should NOT call setGlobalIsStreaming
        expect(mockSetGlobalIsStreaming).not.toHaveBeenCalled();
    });

    it('sets streaming for user-triggered compaction and resets on completion', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        await compactSession({
            provider: fakeProvider('User trigger'),
            model: 'test-model',
            session,
            trigger: 'user',
        });

        expect(mockSetGlobalIsStreaming).toHaveBeenCalledWith(true);
        expect(mockSetGlobalIsStreaming).toHaveBeenCalledWith(false);
        expect(mockSetGlobalStatus).toHaveBeenCalledWith('Ready');
    });

    it('resets isCompacting even when compactMessages fails', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        await compactSession({
            provider: errorProvider('boom'),
            model: 'test-model',
            session,
            trigger: 'user',
        });

        // isCompacting should be false after the call
        expect(isCompactingSession()).toBe(false);
    });

    it('returns success result with correct counts', async () => {
        const messages = buildConversation(20);
        const session = makeSession({
            messages,
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        const result = await compactSession({
            provider: fakeProvider('Counts summary'),
            model: 'test-model',
            session,
            keepRecentCount: 5,
        });

        expect(result.success).toBe(true);
        expect(result.originalCount).toBe(20);
        expect(result.compactedCount).toBe(20);
        expect(result.preservedRecentCount).toBe(5); // 20 - 15
    });
});

// ---------------------------------------------------------------------------

describe('prepareEffectiveMessages', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('does not compact when usageRatio is below threshold', async () => {
        const messages = buildConversation(20);
        mockGetSnapshot.mockReturnValue(makeSession({ messages }));

        const result = await prepareEffectiveMessages({
            history: messages,
            flags: [],
            usageRatio: 0.05, // below COMPACTION_THRESHOLD (0.08)
            provider: fakeProvider('should not call'),
            model: 'test-model',
        });

        // Should just call buildEffectiveMessages without compacting
        expect(result.effectiveMessages).toEqual(messages);
        expect(result.newCompactionFlag).toBeUndefined();
    });

    it('triggers compaction when usageRatio ≥ threshold', async () => {
        const messages = buildConversation(20);
        const session = makeSession({
            messages,
            lastPromptTokens: undefined as any,
            flags: [],
        });

        // Call sequence:
        // 1. compactSession (line 293): getSnapshot() → session (no session option passed)
        // 2. compactMessages (line 110): getSnapshot() → session (reads lastPromptTokens)
        // 3. compactSession calls updateSession(updater) — we capture and apply it
        // 4. prepareEffectiveMessages (line 404): getSnapshot() → updated session with flags

        let updatedSession: Session = session;
        mockUpdateSession.mockImplementation((updater: (prev: Session | null) => Session) => {
            updatedSession = updater(session);
        });

        mockGetSnapshot
            .mockReturnValueOnce(session)       // compactSession reads session
            .mockReturnValueOnce(session)       // compactMessages reads lastPromptTokens
            .mockImplementation(() => updatedSession); // prepareEffectiveMessages re-reads

        const result = await prepareEffectiveMessages({
            history: messages,
            flags: [],
            usageRatio: 0.85, // above threshold
            provider: fakeProvider('Auto summary'),
            model: 'test-model',
        });

        expect(result.newCompactionFlag).toBeDefined();
        expect(result.newCompactionFlag?.subtype).toBe('compaction');
        expect(result.newCompactionFlag?.summary).toBe('Auto summary');
    });

    it('builds effective messages from the fresh session after compaction', async () => {
        const messages = buildConversation(15);
        const session = makeSession({
            messages,
            lastPromptTokens: undefined as any,
            flags: [],
        });

        let updatedSession: Session = session;
        mockUpdateSession.mockImplementation((updater: (prev: Session | null) => Session) => {
            updatedSession = updater(session);
        });

        mockGetSnapshot
            .mockReturnValueOnce(session)
            .mockReturnValueOnce(session)
            .mockImplementation(() => updatedSession);

        const result = await prepareEffectiveMessages({
            history: messages,
            flags: [],
            usageRatio: 0.85,
            provider: fakeProvider('Summary for effective'),
            model: 'test-model',
        });

        // The effective messages should reflect the compaction
        expect(result.effectiveMessages.some(
            m => m.content?.includes('[CONVERSATION HISTORY COMPACTED]')
        )).toBe(true);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// TIER 3 — Integration-style tests
// ═══════════════════════════════════════════════════════════════════════════

describe('integration: full compaction pipeline', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('compact → buildEffective produces a working message array', async () => {
        // Simulate a conversation that gets compacted, then verify
        // buildEffectiveMessages produces the right structure.
        const messages = buildConversation(20);
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

        const compactResult = await compactMessages(messages, [], {
            provider: fakeProvider('Integration summary of the conversation.'),
            model: 'test-model',
            keepRecentCount: 5,
        });

        expect(compactResult.success).toBe(true);

        // Now build effective messages with the resulting flag
        const flag: CompactionFlag = {
            subtype: 'compaction',
            timestamp: '2026-01-01T00:00:00Z',
            messageIndex: compactResult.messageIndex!,
            summary: compactResult.summary!,
            model: 'test-model',
        };

        const effective = buildEffectiveMessages(messages, [flag]);

        // Should have: system + summary + (20 - splitIndex) tail messages (minus system)
        expect(effective[0].role).toBe('system');
        expect(effective[1].content).toContain('Integration summary');
        // All tail messages should be present
        const tailCount = messages.slice(compactResult.messageIndex!).filter(m => m.role !== 'system').length;
        expect(effective.length).toBe(1 + 1 + tailCount); // sys + summary + tail
    });

    it('successive compactions do not re-digest old summaries', async () => {
        const messages = buildConversation(30);

        // --- First compaction ---
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));
        const firstResult = await compactMessages(messages, [], {
            provider: fakeProvider('First round summary'),
            model: 'test-model',
            keepRecentCount: 10,
        });
        expect(firstResult.success).toBe(true);

        const firstFlag = compactionFlag({
            messageIndex: firstResult.messageIndex!,
            summary: firstResult.summary!,
        });

        // --- Second compaction (with prior flag) ---
        // Add more messages beyond original 30
        const extendedMessages = [
            ...messages,
            ...Array.from({ length: 10 }, (_, i) =>
                msg(i % 2 === 0 ? 'user' : 'assistant', `Extended msg ${i}`)
            ),
        ];

        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));
        const secondResult = await compactMessages(extendedMessages, [firstFlag], {
            provider: fakeProvider('Second round summary'),
            model: 'test-model',
            keepRecentCount: 10,
        });

        expect(secondResult.success).toBe(true);
        // The second split should be AFTER the first compaction's messageIndex
        expect(secondResult.messageIndex!).toBeGreaterThanOrEqual(firstResult.messageIndex!);
    });

    it('context-flag-driven compaction preserves at least COMPACTION_BUDGET tokens', async () => {
        const messages = buildConversation(25);
        const flags: SessionFlag[] = [
            contextLevelFlag({ messageIndex: 5, tokens: 3000 }),
            contextLevelFlag({ messageIndex: 10, tokens: 8000 }),
            contextLevelFlag({ messageIndex: 15, tokens: 15000 }),
            contextLevelFlag({ messageIndex: 20, tokens: 22000 }),
        ];
        const currentTokens = 28000;
        // targetTokens = 28000 - 10000 = 18000
        // Picks flag at tokens=15000 (largest ≤ 18000)
        // Preserved = 28000 - 15000 = 13000 ≥ COMPACTION_BUDGET ✓
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: currentTokens }));

        const result = await compactMessages(messages, flags, {
            provider: fakeProvider('Budget-aware summary', 200),
            model: 'test-model',
        });

        expect(result.success).toBe(true);
        // tokenCount = (28000 - 15000) + 200 = 13200
        expect(result.tokenCount).toBe(13200);
        expect(result.tokenCount!).toBeGreaterThanOrEqual(COMPACTION_BUDGET);
    });

    it('passes maxTokens to provider.chat if provided in options', async () => {
        const messages = buildConversation(20);
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

        let receivedChatOptions: any = null;
        const provider: AIProvider = {
            name: 'test-provider',
            displayName: 'Test',
            isConfigured: () => true,
            listModels: async () => [],
            async *chat(options) {
                receivedChatOptions = options;
                yield { content: 'summary content', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
            },
        };

        const result = await compactMessages(messages, [], {
            provider,
            model: 'test-model',
            maxTokens: 2048,
        });

        expect(result.success).toBe(true);
        expect(receivedChatOptions).not.toBeNull();
        expect(receivedChatOptions.maxTokens).toBe(2048);
    });
});
