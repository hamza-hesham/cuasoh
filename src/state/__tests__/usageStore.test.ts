import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import {
    recordLlmUsage,
    recordToolUsage,
    readUsageEvents,
    flushUsage,
    flushUsageSync,
    coalesceTokenUsage,
    setUsageDirOverride,
    resetUsageStore,
    exportUsageSnapshot,
} from '../usageStore.js';
import {
    saveSession,
    loadSession,
    buildSessionIndex,
    deleteSession,
    type Session,
} from '../sessions.js';
import { updateDynamicModelCatalog, clearDynamicModelCatalog } from '../../helpers/models.js';

describe('state/usageStore', () => {
    let tempDir: string;

    beforeEach(async () => {
        resetUsageStore();
        clearDynamicModelCatalog();
        updateDynamicModelCatalog({
            openai: {
                models: {
                    'gpt-4o': {
                        cost: { input: 2.5, output: 10, cache_read: 1.25 },
                    },
                },
            },
        });
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lite-code-usage-store-'));
        setUsageDirOverride(tempDir);
    });

    afterEach(async () => {
        setUsageDirOverride(null);
        resetUsageStore();
        clearDynamicModelCatalog();
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    it('buffers, flushes, and reads LLM and tool events across monthly JSONL files', async () => {
        const llm1 = recordLlmUsage({
            source: 'chat',
            provider: 'openai',
            model: 'gpt-4o',
            sessionId: 'sess-a',
            projectPath: '/tmp/proj-a',
            agentId: 'main',
            agentMode: 'build',
            durationMs: 1200,
            ttftMs: 250,
            stopReason: 'end_turn',
            ts: '2026-10-31T23:55:00.000Z',
            usage: {
                prompt_tokens: 1000,
                completion_tokens: 200,
                total_tokens: 1200,
                cached_tokens: 400,
            },
        });

        expect(llm1.tokensIn).toBe(600);
        expect(llm1.tokensCacheRead).toBe(400);
        expect(llm1.tokensOut).toBe(200);
        expect(llm1.costSource).toBe('estimated');
        expect(llm1.costUsd).toBeGreaterThan(0);

        recordLlmUsage({
            source: 'subagent',
            provider: 'openai',
            model: 'gpt-4o',
            sessionId: 'sess-a',
            projectPath: '/tmp/proj-a',
            agentId: 'sa-1',
            ts: '2026-11-01T00:05:00.000Z',
            usage: {
                prompt_tokens: 500,
                completion_tokens: 100,
                total_tokens: 600,
            },
        });

        recordToolUsage({
            sessionId: 'sess-a',
            projectPath: '/tmp/proj-a',
            agentId: 'main',
            toolName: 'run_shell',
            status: 'success',
            durationMs: 85,
            classifierTier: 'system_one',
            classifierCategory: 'safe_local',
            guardAction: 'allow',
            ts: '2026-11-01T00:06:00.000Z',
        });

        await flushUsage();

        const files = (await fs.readdir(tempDir)).sort();
        expect(files).toEqual(['events-2026-10.jsonl', 'events-2026-11.jsonl']);

        const all = await readUsageEvents();
        expect(all).toHaveLength(3);
        expect(all[0]?.kind).toBe('llm');
        expect(all[2]?.kind).toBe('tool');

        const novOnly = await readUsageEvents({
            since: new Date('2026-11-01T00:00:00.000Z'),
        });
        expect(novOnly).toHaveLength(2);

        const sessOnly = await readUsageEvents({ sessionId: 'sess-a' });
        expect(sessOnly).toHaveLength(3);
    });

    it('ignores corrupt JSONL lines gracefully and exports snapshots', async () => {
        const ledgerPath = path.join(tempDir, 'events-2026-11.jsonl');
        await fs.writeFile(
            ledgerPath,
            'not-valid-json\n{"v":1,"kind":"llm","ts":"2026-11-10T10:00:00.000Z","source":"chat","provider":"ollama","model":"qwen3","tokensIn":10,"tokensOut":5,"tokensCacheRead":0,"tokensCacheWrite":0,"costUsd":0,"costSource":"local"}\n',
            'utf-8',
        );

        const loaded = await readUsageEvents();
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.kind).toBe('llm');

        const exported = await exportUsageSnapshot({ ok: true });
        expect(exported.startsWith(tempDir)).toBe(true);
        const parsed = JSON.parse(await fs.readFile(exported, 'utf-8'));
        expect(parsed).toEqual({ ok: true });
    });

    it('persists costUsd, tokensCache, and tokensCacheWrite on Session and SessionSummary', async () => {
        const sessionsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lite-code-sess-cost-'));
        const sessDir = path.join(sessionsRoot, 'sess-cost');
        const metaFile = path.join(sessDir, 'session.json');
        const indexFile = path.join(sessionsRoot, 'sessions.index.jsonl');

        const session: Session = {
            id: 'sess-cost',
            title: 'Cost Test',
            createdAt: '2026-11-25T10:00:00.000Z',
            updatedAt: '2026-11-25T10:05:00.000Z',
            tokensIn: 1000,
            tokensOut: 250,
            tokensCache: 400,
            tokensCacheWrite: 150,
            costUsd: 0.1234,
            lastPromptTokens: 1550,
            contextLength: 128000,
            messages: [{ role: 'user', content: 'hi' }],
            tasks: [],
            flags: [],
            agentMode: 'build',
            rootPath: '/tmp/project',
            settings: {},
        };

        try {
            await saveSession(session, metaFile, { immediate: true });
            const loaded = await loadSession(metaFile);
            expect(loaded?.tokensCache).toBe(400);
            expect(loaded?.tokensCacheWrite).toBe(150);
            expect(loaded?.costUsd).toBeCloseTo(0.1234, 6);

            const summaries = await buildSessionIndex(sessionsRoot, indexFile);
            expect(summaries).toHaveLength(1);
            expect(summaries[0]?.tokensCache).toBe(400);
            expect(summaries[0]?.tokensCacheWrite).toBe(150);
            expect(summaries[0]?.costUsd).toBeCloseTo(0.1234, 6);
        } finally {
            await deleteSession(metaFile).catch(() => {});
            await fs.rm(sessionsRoot, { recursive: true, force: true }).catch(() => {});
        }
    });

    it('coalesces streaming usage without clobbering prior non-zero values with zero defaults', () => {
        const first = coalesceTokenUsage(null, {
            prompt_tokens: 1000,
            completion_tokens: 50,
            total_tokens: 1050,
            cached_tokens: 400,
            cache_write_tokens: 200,
            reasoning_tokens: 25,
        });
        const second = coalesceTokenUsage(first, {
            prompt_tokens: 0,
            completion_tokens: 120,
            total_tokens: 120,
            cached_tokens: 0,
        });

        expect(second).toEqual({
            prompt_tokens: 1000,
            completion_tokens: 120,
            total_tokens: 1120,
            cached_tokens: 400,
            cache_write_tokens: 200,
            reasoning_tokens: 25,
        });
    });

    it('flushes buffered writes synchronously via flushUsageSync', async () => {
        recordLlmUsage({
            source: 'chat',
            provider: 'openai',
            model: 'gpt-4o',
            sessionId: 'sess-sync',
            ts: '2026-11-25T10:00:00.000Z',
            usage: {
                prompt_tokens: 200,
                completion_tokens: 50,
                total_tokens: 250,
            },
        });

        flushUsageSync();

        const loaded = await readUsageEvents({ sessionId: 'sess-sync' });
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.kind).toBe('llm');
    });
});
