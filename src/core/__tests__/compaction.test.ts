import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { ChatMessage, AIProvider } from '../../providers/types.js';
import type { SessionFlag, CompactionFlag, ContextLevelFlag, Session } from '../../state/sessions.js';

// ---------------------------------------------------------------------------
// Mocks — must come before the module import
// ---------------------------------------------------------------------------

// sessionStore
const mockGetSnapshot = vi.fn<() => Session | null>();
const mockUpdateSession = vi.fn();
vi.mock('../../state/sessionStore.js', () => ({
    sessionStore: {
        getSnapshot: () => mockGetSnapshot(),
        updateSession: (...args: any[]) => mockUpdateSession(...args),
    },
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
    extractFileActivity,
    extractRunningShellTasks,
    extractTodos,
    extractRunningSubagents,
    extractActiveTasksAndSubagents,
    buildHeuristicSummary,
    getHighestContextTokens,
    maybeCreateContextLevelFlag,
    compactMessages,
    compactMessagesWithCache,
    compactSession,
    compactSessionWithCache,
    isCompactingSession,
    prepareEffectiveMessages,
} from '../compaction.js';
import { COMPACTION_BUDGET } from '../../constants/defaults.js';
import type { Task } from '../../helpers/types.js';
import type { ShellTask } from '../../tools/shell/ShellTaskManager.js';
import type { SubAgentInfo } from '../../tools/subagent/types.js';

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
        settings: { autoAcceptEdits: false },
        ...overrides,
    };
}

function summaryResponse(text: string, prompt = ''): string {
    const runtime = prompt.match(/<runtime_state>\n([\s\S]*?)\n<\/runtime_state>/)?.[1] ?? 'None';
    return `## Goal\n${text}\n## Runtime\n${runtime}\n## Next Steps\nNone`;
}

/** Creates a fake AIProvider whose chat() returns the given summary text. */
function fakeProvider(summaryText: string, completionTokens = 100): AIProvider {
    return {
        name: 'test-provider',
        displayName: 'Test',
        isConfigured: () => true,
        listModels: async () => [],
        async *chat(options) {
            const lastMsg = options.messages[options.messages.length - 1]?.content;
            yield { content: summaryResponse(summaryText, lastMsg), usage: { prompt_tokens: 0, completion_tokens: completionTokens, total_tokens: completionTokens } };
            yield { stopReason: 'end_turn' };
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

    it('preserves ask_user tool results up to 1500 chars', () => {
        const answerContent = 'Answered 2 questions: ' + 'y'.repeat(800);
        const messages: ChatMessage[] = [{
            role: 'tool',
            content: answerContent,
            metadata: { tool: { name: 'ask_user', status: 'success' } },
        }];
        const result = formatMessagesForCompaction(messages);
        expect(result).toBe('TOOL: ' + answerContent);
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

describe('extractFileActivity', () => {
    it('returns empty string when there is no file activity', () => {
        const messages: ChatMessage[] = [
            msg('user', 'Hello'),
            msg('assistant', 'How can I help you today?'),
        ];
        expect(extractFileActivity(messages)).toBe('');
    });

    it('extracts modified files from write_file, edit_file, and delete_file tool calls with filePath', () => {
        const messages: ChatMessage[] = [
            {
                role: 'assistant',
                content: 'Creating and updating files.',
                tool_calls: [
                    {
                        id: 'tc1',
                        type: 'function',
                        function: { name: 'write_file', arguments: JSON.stringify({ filePath: '/src/index.ts', content: 'console.log("hi");' }) },
                    },
                    {
                        id: 'tc2',
                        type: 'function',
                        function: { name: 'edit_file', arguments: JSON.stringify({ filePath: '/src/utils.ts', diff: [] }) },
                    },
                    {
                        id: 'tc3',
                        type: 'function',
                        function: { name: 'delete_file', arguments: JSON.stringify({ filePath: '/src/old.ts' }) },
                    },
                ],
            },
        ];
        const activity = extractFileActivity(messages);
        expect(activity).toContain('Files Recently Modified:');
        expect(activity).toContain('- index.ts');
        expect(activity).toContain('- utils.ts');
        expect(activity).toContain('- old.ts');
    });

    it('extracts viewed files from read_file and list_directory tool calls with filePath and dirPath', () => {
        const messages: ChatMessage[] = [
            {
                role: 'assistant',
                content: 'Reading and listing files.',
                tool_calls: [
                    {
                        id: 'tc1',
                        type: 'function',
                        function: { name: 'read_file', arguments: JSON.stringify({ filePath: '/src/config.json' }) },
                    },
                    {
                        id: 'tc2',
                        type: 'function',
                        function: { name: 'list_directory', arguments: JSON.stringify({ dirPath: '/src/components' }) },
                    },
                ],
            },
        ];
        const activity = extractFileActivity(messages);
        expect(activity).toContain('Files Recently Viewed:');
        expect(activity).toContain('- config.json');
        expect(activity).toContain('- components');
    });

    it('supports path fallback and object arguments', () => {
        const messages: ChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                tool_calls: [
                    {
                        id: 'tc1',
                        type: 'function',
                        function: { name: 'edit_file', arguments: { path: '/src/fallback-edit.ts' } as any },
                    },
                    {
                        id: 'tc2',
                        type: 'function',
                        function: { name: 'read_file', arguments: { path: '/src/fallback-read.ts' } as any },
                    },
                ],
            },
        ];
        const activity = extractFileActivity(messages);
        expect(activity).toContain('- fallback-edit.ts');
        expect(activity).toContain('- fallback-read.ts');
    });

    it('extracts files from tool role message metadata', () => {
        const messages: ChatMessage[] = [
            {
                role: 'tool',
                content: 'Successfully wrote file',
                metadata: {
                    tool: {
                        name: 'write_file',
                        status: 'success',
                        filesModified: ['/project/src/app.tsx'],
                    },
                },
            },
            {
                role: 'tool',
                content: 'Read contents',
                metadata: {
                    tool: {
                        name: 'read_file',
                        status: 'success',
                        filesRead: ['/project/src/constants.ts'],
                    },
                },
            },
        ];
        const activity = extractFileActivity(messages);
        expect(activity).toContain('- app.tsx');
        expect(activity).toContain('- constants.ts');
    });

    it('deduplicates and limits to the last 5 files', () => {
        const messages: ChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                tool_calls: [
                    { id: '1', type: 'function', function: { name: 'write_file', arguments: { filePath: '/a.ts' } as any } },
                    { id: '2', type: 'function', function: { name: 'write_file', arguments: { filePath: '/a.ts' } as any } },
                    { id: '3', type: 'function', function: { name: 'write_file', arguments: { filePath: '/b.ts' } as any } },
                    { id: '4', type: 'function', function: { name: 'write_file', arguments: { filePath: '/c.ts' } as any } },
                    { id: '5', type: 'function', function: { name: 'write_file', arguments: { filePath: '/d.ts' } as any } },
                    { id: '6', type: 'function', function: { name: 'write_file', arguments: { filePath: '/e.ts' } as any } },
                    { id: '7', type: 'function', function: { name: 'write_file', arguments: { filePath: '/f.ts' } as any } },
                ],
            },
        ];
        const activity = extractFileActivity(messages);
        expect(activity).toContain('- b.ts');
        expect(activity).toContain('- c.ts');
        expect(activity).toContain('- d.ts');
        expect(activity).toContain('- e.ts');
        expect(activity).toContain('- f.ts');
        expect(activity).not.toContain('- a.ts');
    });

    it('handles malformed arguments gracefully without error', () => {
        const messages: ChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                tool_calls: [
                    { id: '1', type: 'function', function: { name: 'write_file', arguments: '{invalid json' } },
                    { id: '2', type: 'function', function: { name: 'read_file', arguments: null as any } },
                ],
            },
        ];
        expect(() => extractFileActivity(messages)).not.toThrow();
        expect(extractFileActivity(messages)).toBe('');
    });
});

describe('buildHeuristicSummary', () => {
    it('constructs summary with user topics and real file activity', () => {
        const messages: ChatMessage[] = [
            msg('user', 'Fix the auth bug in login flow\nDetails here...'),
            {
                role: 'assistant',
                content: 'Investigating',
                tool_calls: [
                    {
                        id: 'tc1',
                        type: 'function',
                        function: { name: 'read_file', arguments: JSON.stringify({ filePath: '/src/auth.ts' }) },
                    },
                    {
                        id: 'tc2',
                        type: 'function',
                        function: { name: 'edit_file', arguments: JSON.stringify({ filePath: '/src/auth.ts', diff: [] }) },
                    },
                ],
            },
        ];

        const summary = buildHeuristicSummary(messages);
        expect(summary).toContain('Recent User Topics:');
        expect(summary).toContain('- "Fix the auth bug in login flow"');
        expect(summary).toContain('Files Recently Modified:');
        expect(summary).toContain('- auth.ts');
        expect(summary).toContain('Files Recently Viewed:');
        expect(summary).toContain('- auth.ts');
    });

    it('includes active shell tasks, todos, and subagents when provided', () => {
        const messages = [msg('user', 'Run tests and deploy')];
        const shellTasks: ShellTask[] = [{
            id: 'sh-1',
            command: 'npm run test:watch',
            shell: 'bash',
            status: 'running',
            output: '',
            cwd: '/project',
        }];
        const tasks: Task[] = [{
            id: 't-1',
            name: 'Fix auth',
            description: 'Fix JWT validation',
            status: 'in-progress',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
        }];
        const subagents: SubAgentInfo[] = [{
            id: 'sa-1',
            role: 'researcher',
            prompt: 'Investigate token expiration handling in auth module',
            permissions: 'read_only',
            status: 'running',
            startTime: Date.now(),
            currentTool: 'read_file',
        }];

        const summary = buildHeuristicSummary(messages, { shellTasks, tasks, subagents });
        expect(summary).toContain('Running Shell Tasks:');
        expect(summary).toContain("- ID: sh-1 | Command: 'npm run test:watch' | Cwd: /project | Status: running");
        expect(summary).toContain('Todos (Tasks):');
        expect(summary).toContain('- ID: t-1 | [in-progress] Fix auth: Fix JWT validation');
        expect(summary).toContain('Running Subagents:');
        expect(summary).toContain('- ID: sa-1 | Role: researcher | Current Tool: read_file | Status: running | Prompt: "Investigate token expiration handling in auth module"');
    });
});

// ---------------------------------------------------------------------------

describe('extractRunningShellTasks', () => {
    it('returns empty string when there are no tasks', () => {
        expect(extractRunningShellTasks([])).toBe('');
    });

    it('returns empty string when no tasks are in running state', () => {
        const tasks: ShellTask[] = [
            { id: '1', command: 'echo 1', shell: 'bash', status: 'completed', output: '' },
            { id: '2', command: 'echo 2', shell: 'bash', status: 'failed', output: '' },
            { id: '3', command: 'echo 3', shell: 'bash', status: 'killed', output: '' },
            { id: '4', command: 'echo 4', shell: 'bash', status: 'timed_out', output: '' },
        ];
        expect(extractRunningShellTasks(tasks)).toBe('');
    });

    it('formats running tasks including cwd and non-main owner', () => {
        const tasks: ShellTask[] = [
            { id: 'sh-1', command: 'npm start', shell: 'bash', status: 'running', output: '', cwd: '/workspace/app' },
            { id: 'sh-2', command: 'cargo build', shell: 'bash', status: 'running', output: '', owner: 'sa-agent-1' },
            { id: 'sh-3', command: 'echo done', shell: 'bash', status: 'completed', output: '' },
        ];
        const result = extractRunningShellTasks(tasks);
        expect(result).toContain('Running Shell Tasks:');
        expect(result).toContain("- ID: sh-1 | Command: 'npm start' | Cwd: /workspace/app | Status: running");
        expect(result).toContain("- ID: sh-2 | Command: 'cargo build' | Owner: sa-agent-1 | Status: running");
        expect(result).not.toContain('sh-3');
    });
});

// ---------------------------------------------------------------------------

describe('extractTodos', () => {
    it('returns empty string when tasks array is empty', () => {
        expect(extractTodos([])).toBe('');
    });

    it('formats todos with status, name, and description', () => {
        const tasks: Task[] = [
            { id: 'task-1', name: 'Database setup', description: 'Run migrations', status: 'completed', createdAt: '', updatedAt: '' },
            { id: 'task-2', name: 'API endpoints', description: 'Create user route', status: 'in-progress', createdAt: '', updatedAt: '' },
            { id: 'task-3', name: 'Documentation', description: 'Write README', status: 'pending', createdAt: '', updatedAt: '' },
        ];
        const result = extractTodos(tasks);
        expect(result).toContain('Todos (Tasks):');
        expect(result).toContain('- ID: task-1 | [completed] Database setup: Run migrations');
        expect(result).toContain('- ID: task-2 | [in-progress] API endpoints: Create user route');
        expect(result).toContain('- ID: task-3 | [pending] Documentation: Write README');
    });

    it('omits description when identical to name or empty', () => {
        const tasks: Task[] = [
            { id: 'task-1', name: 'Same description', description: 'Same description', status: 'pending', createdAt: '', updatedAt: '' },
            { id: 'task-2', name: 'No description', description: '', status: 'in-progress', createdAt: '', updatedAt: '' },
        ];
        const result = extractTodos(tasks);
        expect(result).toContain('- ID: task-1 | [pending] Same description\n');
        expect(result).toContain('- ID: task-2 | [in-progress] No description');
    });

    it('falls back to sessionStore tasks when tasks argument is omitted', () => {
        mockGetSnapshot.mockReturnValue(makeSession({
            tasks: [{ id: 'task-snap', name: 'Snapshot task', description: '', status: 'pending', createdAt: '', updatedAt: '' }],
        }));
        const result = extractTodos();
        expect(result).toContain('- ID: task-snap | [pending] Snapshot task');
    });
});

// ---------------------------------------------------------------------------

describe('extractRunningSubagents', () => {
    it('returns empty string when subagents list is empty', () => {
        expect(extractRunningSubagents([])).toBe('');
    });

    it('filters out non-running subagents and formats running ones', () => {
        const subagents: SubAgentInfo[] = [
            {
                id: 'sa-1',
                role: 'researcher',
                prompt: 'Check auth middleware implementation details in src/auth.ts',
                permissions: 'read_only',
                status: 'running',
                startTime: Date.now(),
                currentTool: 'read_file',
            },
            {
                id: 'sa-2',
                role: 'tester',
                prompt: 'Run tests',
                permissions: 'full',
                status: 'done',
                startTime: Date.now(),
            },
        ];
        const result = extractRunningSubagents(subagents);
        expect(result).toContain('Running Subagents:');
        expect(result).toContain('- ID: sa-1 | Role: researcher | Current Tool: read_file | Status: running | Prompt: "Check auth middleware implementation details in src/auth.ts"');
        expect(result).not.toContain('sa-2');
    });

    it('truncates long subagent prompts', () => {
        const subagents: SubAgentInfo[] = [
            {
                id: 'sa-long',
                role: 'analyst',
                prompt: 'A'.repeat(200),
                permissions: 'read_only',
                status: 'running',
                startTime: Date.now(),
            },
        ];
        const result = extractRunningSubagents(subagents);
        expect(result).toContain('...');
        expect(result.length).toBeLessThan(250);
    });
});

// ---------------------------------------------------------------------------

describe('extractActiveTasksAndSubagents', () => {
    it('returns empty string when all lists are empty', () => {
        expect(extractActiveTasksAndSubagents({ shellTasks: [], tasks: [], subagents: [] })).toBe('');
    });

    it('combines running shell tasks, todos, and running subagents', () => {
        const result = extractActiveTasksAndSubagents({
            shellTasks: [{ id: 'sh-1', command: 'npm test', shell: 'bash', status: 'running', output: '' }],
            tasks: [{ id: 't-1', name: 'Task', description: '', status: 'pending', createdAt: '', updatedAt: '' }],
            subagents: [{ id: 'sa-1', role: 'helper', prompt: 'Do work', permissions: 'full', status: 'running', startTime: 0 }],
        });
        expect(result).toContain('Running Shell Tasks:');
        expect(result).toContain('Todos (Tasks):');
        expect(result).toContain('Running Subagents:');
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
            expect(result.summary).toContain('A concise summary');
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

    it('passes the previous summary, scoped transcript, empty runtime, focus, and budget as tagged inputs', async () => {
        const messages = buildConversation(30);
        const flags = [compactionFlag({ messageIndex: 10, summary: 'Preserve user constraints.' })];
        let prompt = '';
        const provider = fakeProvider('Updated summary');
        const chat = provider.chat.bind(provider);
        provider.chat = (options) => {
            prompt = options.messages[1]!.content;
            return chat(options);
        };

        const result = await compactMessages(messages, flags, {
            provider, model: 'test-model', keepRecentCount: 5,
            retentionFocus: 'Authentication', maxTokens: 1800,
            shellTasks: [], tasks: [], subagents: [],
            strategy: 'transcript',
        });

        expect(result.success).toBe(true);
        expect(prompt).toContain('<previous_summary>\nPreserve user constraints.');
        expect(prompt).toContain('<retention_focus>\nAuthentication');
        expect(prompt).toContain('No running shell tasks, todos, or running subagents.');
        expect(prompt).toContain('ASSISTANT: Message 10');
        expect(prompt).not.toContain('USER: Message 9');
        expect(prompt).not.toContain('USER: Message 25');
        expect(prompt).toContain('Budget: about 1800 tokens.');
    });

    describe('provider error handling', () => {
        it.each([
            { content: summaryResponse('Truncated'), stopReason: 'max_tokens' },
            { content: summaryResponse('Missing stop reason') },
            { content: 'Missing next steps', stopReason: 'end_turn' },
        ])('rejects invalid summaries without updating session: %j', async (chunk) => {
            const session = makeSession({ messages: buildConversation(20) });
            mockGetSnapshot.mockReturnValue(session);
            const provider = fakeProvider('unused');
            provider.chat = async function* () { yield chunk; };

            const result = await compactSession({ session, provider, model: 'test-model', baseDelayMs: 0 });

            expect(result.success).toBe(false);
            expect(result.summary).toBeUndefined();
            expect(result.error).toContain('invalid summary or incomplete response');
            expect(mockUpdateSession).not.toHaveBeenCalled();
            expect(session.flags).toEqual([]);
            expect(session.messages).toHaveLength(20);
        });

        it('preserves history when provider throws', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, [], {
                provider: errorProvider('Connection refused'),
                model: 'test-model',
                baseDelayMs: 0,
            });

            expect(result.success).toBe(false);
            expect(result.summary).toBeUndefined();
            expect(result.messageIndex).toBeUndefined();
            expect(result.error).toBe('Compaction failed; history preserved: Connection refused');
        });

        it('returns error when provider returns empty response', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            const result = await compactMessages(messages, [], {
                provider: emptyProvider(),
                model: 'test-model',
                baseDelayMs: 0,
            });

            expect(result.success).toBe(false);
            expect(result.error).toContain('empty response');
        });

        it('retries when summary is incomplete and succeeds on a subsequent attempt', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let callCount = 0;
            const retryProvider: AIProvider = {
                name: 'retry-provider',
                displayName: 'Retry Test',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    callCount++;
                    if (callCount === 1) {
                        yield { content: summaryResponse('Truncated attempt 1', options.messages[1]?.content), stopReason: 'max_tokens' };
                    } else {
                        yield { content: summaryResponse('Success attempt 2', options.messages[1]?.content), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                    }
                },
            };

            const onStatus = vi.fn();
            const result = await compactMessages(messages, [], {
                provider: retryProvider,
                model: 'test-model',
                baseDelayMs: 0,
                onStatus,
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('Success attempt 2');
            expect(callCount).toBe(2);
            expect(onStatus).toHaveBeenCalledWith('Compaction failed (attempt 1). Retrying...');
        });

        it('retries when response is empty and succeeds on a subsequent attempt', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let callCount = 0;
            const retryProvider: AIProvider = {
                name: 'retry-empty-provider',
                displayName: 'Retry Empty Test',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    callCount++;
                    if (callCount === 1) {
                        yield { content: '   ' };
                    } else {
                        yield { content: summaryResponse('Success after empty', options.messages[1]?.content), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                    }
                },
            };

            const onStatus = vi.fn();
            const result = await compactMessages(messages, [], {
                provider: retryProvider,
                model: 'test-model',
                baseDelayMs: 0,
                onStatus,
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('Success after empty');
            expect(callCount).toBe(2);
            expect(onStatus).toHaveBeenCalledWith('Compaction failed (attempt 1). Retrying...');
        });

        it('retries up to maxAttempts and fails when all attempts return incomplete summaries', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let callCount = 0;
            const incompleteProvider: AIProvider = {
                name: 'incomplete-provider',
                displayName: 'Incomplete Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat() {
                    callCount++;
                    yield { content: summaryResponse(`Attempt ${callCount}`), stopReason: 'max_tokens' };
                },
            };

            const onStatus = vi.fn();
            const result = await compactMessages(messages, [], {
                provider: incompleteProvider,
                model: 'test-model',
                maxAttempts: 3,
                baseDelayMs: 0,
                onStatus,
            });

            expect(result.success).toBe(false);
            expect(result.summary).toBeUndefined();
            expect(callCount).toBe(3);
            expect(result.error).toContain('invalid summary or incomplete response');
            expect(onStatus).toHaveBeenCalledWith('Compaction failed (attempt 1). Retrying...');
            expect(onStatus).toHaveBeenCalledWith('Compaction failed (attempt 2). Retrying...');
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

        expect(chunks.join('')).toContain('chunk content');
    });

    it('sends tagged runtime state to the summarizer and extracts its summary', async () => {
        const messages = buildConversation(20);
        mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

        const shellTasks: ShellTask[] = [
            { id: 'sh-active', command: 'npm test', shell: 'bash', status: 'running', output: '' },
            { id: 'sh-done', command: 'npm build', shell: 'bash', status: 'completed', output: '' },
        ];
        const tasks: Task[] = [
            { id: 't-active', name: 'Build UI', description: 'Add buttons', status: 'in-progress', createdAt: '', updatedAt: '' },
        ];
        const subagents: SubAgentInfo[] = [
            { id: 'sa-active', role: 'reviewer', prompt: 'Review PR', permissions: 'read_only', status: 'running', startTime: 0 },
        ];

        let receivedPrompt = '';
        const provider: AIProvider = {
            name: 'test',
            displayName: 'Test',
            isConfigured: () => true,
            listModels: async () => [],
            async *chat(opts: any) {
                receivedPrompt = opts.messages[opts.messages.length - 1]?.content || '';
                yield { content: summaryResponse('LLM generated summary.', receivedPrompt), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 20, total_tokens: 20 } };
            },
        };

        const result = await compactMessages(messages, [], {
            provider,
            model: 'test-model',
            shellTasks,
            tasks,
            subagents,
        });

        expect(result.success).toBe(true);
        expect(result.summary).toContain('LLM generated summary.');
        expect(result.summary).toContain('## Runtime');
        expect(result.summary).toContain("- ID: sh-active | Command: 'npm test' | Status: running");
        expect(result.summary).not.toContain('sh-done');
        expect(result.summary).toContain('- ID: t-active | [in-progress] Build UI: Add buttons');
        expect(result.summary).toContain('- ID: sa-active | Role: reviewer | Status: running | Prompt: "Review PR"');

        expect(receivedPrompt).toContain('<runtime_state>');
        expect(receivedPrompt).toContain('sh-active');
        expect(receivedPrompt).toContain('t-active');
        expect(receivedPrompt).toContain('sa-active');
        expect(receivedPrompt).not.toContain('sh-done');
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
        expect(result.summary).toContain('Session summary');
        expect(mockUpdateSession).toHaveBeenCalledTimes(1);

        // Verify the updater function creates proper flags
        const updater = mockUpdateSession.mock.calls[0][0];
        const updated = updater(session);
        const compFlags = updated.flags.filter((f: SessionFlag) => f.subtype === 'compaction');
        const ctxFlags = updated.flags.filter((f: SessionFlag) => f.subtype === 'context_level');
        expect(compFlags).toHaveLength(1);
        expect(ctxFlags).toHaveLength(1);
        expect(compFlags[0].summary).toBe(result.summary);
        expect(result.tokenCount).toBeDefined();
        expect(updated.lastPromptTokens).toBe(result.tokenCount);
        expect(result.session).toBeDefined();
        expect(result.session?.lastPromptTokens).toBe(result.tokenCount);
    });

    it('does not mutate options.session in place and preserves immutability', async () => {
        const initialTokens = 1234;
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: initialTokens,
            contextLength: 100000,
            flags: [],
        });
        mockGetSnapshot.mockReturnValue(session);

        const result = await compactSession({
            provider: fakeProvider('Immutability test', 50),
            model: 'test-model',
            session,
            keepRecentCount: 5,
        });

        expect(result.success).toBe(true);
        // The input session must NOT be mutated in place
        expect(session.lastPromptTokens).toBe(initialTokens);
        // The returned result has the updated immutable session and tokenCount
        expect(result.session).toBeDefined();
        expect(result.session?.lastPromptTokens).toBe(result.tokenCount);
        expect(result.session?.lastPromptTokens).not.toBe(initialTokens);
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

        const onStatus = vi.fn();
        const onStreamingChange = vi.fn();

        await compactSession({
            provider: fakeProvider('System trigger'),
            model: 'test-model',
            session,
            trigger: 'system',
            onStatus,
            onStreamingChange,
        });

        expect(onStatus).toHaveBeenCalledWith('auto-compacting session...');
        // system trigger should NOT call onStreamingChange
        expect(onStreamingChange).not.toHaveBeenCalled();
    });

    it('sets streaming for user-triggered compaction and resets on completion', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
        });
        mockGetSnapshot.mockReturnValue(session);

        const onStatus = vi.fn();
        const onStreamingChange = vi.fn();

        await compactSession({
            provider: fakeProvider('User trigger'),
            model: 'test-model',
            session,
            trigger: 'user',
            onStatus,
            onStreamingChange,
        });

        expect(onStreamingChange).toHaveBeenCalledWith(true);
        expect(onStreamingChange).toHaveBeenCalledWith(false);
        expect(onStatus).toHaveBeenCalledWith('Ready');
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

    it('includes active shell tasks, session todos, and running subagents in the session compaction summary', async () => {
        const session = makeSession({
            messages: buildConversation(20),
            lastPromptTokens: undefined as any,
            tasks: [
                { id: 'task-100', name: 'Refactor code', description: 'Clean up imports', status: 'in-progress', createdAt: '', updatedAt: '' },
            ],
        });
        mockGetSnapshot.mockReturnValue(session);

        const result = await compactSession({
            provider: fakeProvider('Compacted session summary'),
            model: 'test-model',
            session,
            shellTasks: [
                { id: 'sh-bg', command: 'make run', shell: 'bash', status: 'running', output: '' },
            ],
            subagents: [
                { id: 'sa-bg', role: 'tester', prompt: 'Run e2e tests', permissions: 'full', status: 'running', startTime: 0 },
            ],
        });

        expect(result.success).toBe(true);
        expect(result.summary).toContain('Compacted session summary');
        expect(result.summary).toContain('## Runtime');
        expect(result.summary).toContain("- ID: sh-bg | Command: 'make run' | Status: running");
        expect(result.summary).toContain('- ID: task-100 | [in-progress] Refactor code: Clean up imports');
        expect(result.summary).toContain('- ID: sa-bg | Role: tester | Status: running | Prompt: "Run e2e tests"');

        const updater = mockUpdateSession.mock.calls[0][0];
        const updated = updater(session);
        const compFlag = updated.flags.find((f: SessionFlag) => f.subtype === 'compaction') as CompactionFlag;
        expect(compFlag.summary).toBe(result.summary);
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
        expect(result.newCompactionFlag?.summary).toContain('Auto summary');
        expect(result.compactedTokens).toBeDefined();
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

    it('is decoupled from sessionStore: does not call updateSession or mutate sessionStore', async () => {
        const messages = buildConversation(20);
        const cliSession = makeSession({
            id: 'cli-session',
            messages: [{ role: 'user', content: 'cli-user-message' }],
            flags: [],
        });
        mockGetSnapshot.mockReturnValue(cliSession);

        const result = await prepareEffectiveMessages({
            history: messages,
            flags: [],
            usageRatio: 0.85,
            provider: fakeProvider('Isolated summary'),
            model: 'test-model',
            currentTokens: 50000,
        });

        expect(mockUpdateSession).not.toHaveBeenCalled();
        expect(result.newCompactionFlag).toBeDefined();
        expect(result.newCompactionFlag?.summary).toContain('Isolated summary');
        expect(result.effectiveMessages.some(m => m.content?.includes('[CONVERSATION HISTORY COMPACTED]'))).toBe(true);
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
                yield { content: summaryResponse('summary content'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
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

    describe('second path: cache compaction', () => {
        it('uses running messages as prefix and attaches a compaction user message at the end', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let chatMessages: ChatMessage[] = [];
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    chatMessages = [...options.messages];
                    yield { content: summaryResponse('Cache summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                },
            };

            const result = await compactMessages(messages, [], {
                provider,
                model: 'test-model',
                strategy: 'cache',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('Cache summary');

            // Running messages prefix: only up to split point (20 - 5 = 15 messages) + 1 compact user message
            expect(chatMessages.length).toBe(16);
            // First message is original system message, NOT compactSystemPrompt
            expect(chatMessages[0]?.role).toBe('system');
            expect(chatMessages[0]?.content).toBe('You are a helpful assistant.');
            // Messages 1..14 match original conversation turns up to the split point
            for (let i = 1; i < 15; i++) {
                expect(chatMessages[i]?.role).toBe(messages[i]?.role);
                expect(chatMessages[i]?.content).toBe(messages[i]?.content);
            }
            // The attached message at the end is a user message telling the model to compact
            const lastMsg = chatMessages[15]!;
            expect(lastMsg.role).toBe('user');
            expect(lastMsg.content).toContain('Summarize and compact the conversation history above');
            expect(lastMsg.content).toContain('## Rules');
            expect(lastMsg.content).toContain('## Output');
            expect(lastMsg.content).toContain('## Next Steps');
        });

        it('uses custom effectiveMessages when provided in options', async () => {
            const messages = buildConversation(10);
            const customEffective: ChatMessage[] = [
                msg('system', 'Custom sys'),
                msg('user', 'Custom u1'),
                msg('assistant', 'Custom a1'),
            ];

            let chatMessages: ChatMessage[] = [];
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    chatMessages = [...options.messages];
                    yield { content: summaryResponse('Custom effective summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 40, total_tokens: 40 } };
                },
            };

            const result = await compactMessages(messages, [], {
                provider,
                model: 'test-model',
                strategy: 'cache',
                effectiveMessages: customEffective,
                keepRecentCount: 2,
            });

            expect(result.success).toBe(true);
            expect(chatMessages).toHaveLength(4);
            expect(chatMessages[0]?.content).toBe('Custom sys');
            expect(chatMessages[1]?.content).toBe('Custom u1');
            expect(chatMessages[2]?.content).toBe('Custom a1');
            expect(chatMessages[3]?.role).toBe('user');
            expect(chatMessages[3]?.content).toContain('Summarize and compact the conversation history above');
        });

        it('compactMessagesWithCache helper function delegates with strategy: cache', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let attachedMsgContent = '';
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    attachedMsgContent = options.messages[options.messages.length - 1]?.content || '';
                    yield { content: summaryResponse('Helper summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 30, total_tokens: 30 } };
                },
            };

            const result = await compactMessagesWithCache(messages, [], {
                provider,
                model: 'test-model',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('Helper summary');
            expect(attachedMsgContent).toContain('Summarize and compact the conversation history above');
        });

        it('injects active runtime state and focus into the attached user prompt', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let attachedPrompt = '';
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    attachedPrompt = options.messages[options.messages.length - 1]?.content || '';
                    yield { content: summaryResponse('With runtime'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 30, total_tokens: 30 } };
                },
            };

            const mockShellTasks: ShellTask[] = [
                {
                    id: 'task-99',
                    command: 'npm run dev',
                    cwd: '/app',
                    owner: 'main',
                    status: 'running',
                    startTime: Date.now(),
                    output: [],
                    isBackground: true,
                },
            ];

            const result = await compactMessages(messages, [], {
                provider,
                model: 'test-model',
                strategy: 'cache',
                keepRecentCount: 5,
                shellTasks: mockShellTasks,
                retentionFocus: 'Server architecture',
                maxTokens: 1500,
            });

            expect(result.success).toBe(true);
            expect(attachedPrompt).toContain('<runtime_state>');
            expect(attachedPrompt).toContain('ID: task-99 | Command: \'npm run dev\'');
            expect(attachedPrompt).toContain('<retention_focus>\nServer architecture\n</retention_focus>');
            expect(attachedPrompt).toContain('Budget: about 1500 tokens.');
        });

        it('compactSessionWithCache updates session store and flags', async () => {
            const session = makeSession({ messages: buildConversation(20) });
            mockGetSnapshot.mockReturnValue(session);

            const result = await compactSessionWithCache({
                session,
                provider: fakeProvider('Session cache summary', 75),
                model: 'test-model',
                keepRecentCount: 5,
            });

            expect(result.success).toBe(true);
            expect(result.summary).toContain('Session cache summary');
            expect(mockUpdateSession).toHaveBeenCalled();
        });

        it('prepareEffectiveMessages passes strategy: cache to compactMessages', async () => {
            const messages = buildConversation(20);
            let usedStrategy: string | undefined;

            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    const lastMsg = options.messages[options.messages.length - 1]?.content || '';
                    if (lastMsg.includes('Summarize and compact the conversation history above')) {
                        usedStrategy = 'cache';
                    }
                    yield { content: summaryResponse('Auto cache summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                },
            };

            const result = await prepareEffectiveMessages({
                history: messages,
                flags: [],
                usageRatio: 0.9,
                provider,
                model: 'test-model',
                strategy: 'cache',
            });

            expect(result.newCompactionFlag).toBeDefined();
            expect(usedStrategy).toBe('cache');
        });

        it('passes tools and toolChoice: none to provider.chat when tools are present in cache strategy', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let receivedChatOptions: any = null;
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    receivedChatOptions = options;
                    yield { content: summaryResponse('Cache summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                },
            };

            const sampleTools: any[] = [
                {
                    type: 'function',
                    function: {
                        name: 'sample_tool',
                        description: 'A tool for testing',
                        parameters: { type: 'object', properties: {} },
                    },
                },
            ];

            const result = await compactMessages(messages, [], {
                provider,
                model: 'test-model',
                strategy: 'cache',
                keepRecentCount: 5,
                tools: sampleTools,
            });

            expect(result.success).toBe(true);
            expect(receivedChatOptions).not.toBeNull();
            expect(receivedChatOptions.tools).toEqual(sampleTools);
            expect(receivedChatOptions.toolChoice).toBe('none');
        });

        it('does not pass tools or toolChoice when strategy is transcript', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: undefined as any }));

            let receivedChatOptions: any = null;
            const provider: AIProvider = {
                name: 'transcript-provider',
                displayName: 'Transcript Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    receivedChatOptions = options;
                    yield { content: summaryResponse('Transcript summary'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                },
            };

            const sampleTools: any[] = [
                {
                    type: 'function',
                    function: {
                        name: 'sample_tool',
                        description: 'A tool for testing',
                        parameters: { type: 'object', properties: {} },
                    },
                },
            ];

            const result = await compactMessages(messages, [], {
                provider,
                model: 'test-model',
                strategy: 'transcript',
                keepRecentCount: 5,
                tools: sampleTools,
            });

            expect(result.success).toBe(true);
            expect(receivedChatOptions).not.toBeNull();
            expect(receivedChatOptions.tools).toBeUndefined();
            expect(receivedChatOptions.toolChoice).toBeUndefined();
        });

        it('prepareEffectiveMessages forwards tools to compactMessages', async () => {
            const messages = buildConversation(20);
            mockGetSnapshot.mockReturnValue(makeSession({ lastPromptTokens: 20000 }));

            let receivedChatOptions: any = null;
            const provider: AIProvider = {
                name: 'cache-provider',
                displayName: 'Cache Provider',
                isConfigured: () => true,
                listModels: async () => [],
                async *chat(options) {
                    receivedChatOptions = options;
                    yield { content: summaryResponse('Auto summary with tools'), stopReason: 'end_turn', usage: { prompt_tokens: 0, completion_tokens: 50, total_tokens: 50 } };
                },
            };

            const sampleTools: any[] = [
                {
                    type: 'function',
                    function: {
                        name: 'active_tool',
                        description: 'Active tool description',
                        parameters: { type: 'object', properties: {} },
                    },
                },
            ];

            const result = await prepareEffectiveMessages({
                history: messages,
                flags: [],
                usageRatio: 0.9,
                provider,
                model: 'test-model',
                strategy: 'cache',
                tools: sampleTools,
            });

            expect(result.newCompactionFlag).toBeDefined();
            expect(receivedChatOptions).not.toBeNull();
            expect(receivedChatOptions.tools).toEqual(sampleTools);
            expect(receivedChatOptions.toolChoice).toBe('none');
        });
    });
});
