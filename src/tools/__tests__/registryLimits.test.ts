import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ToolRegistry } from '../registry.js';
import { ToolError } from '../types.js';

describe('ToolRegistry Limits & Finalize', () => {
    let registry: ToolRegistry;

    beforeEach(() => {
        registry = new ToolRegistry();
        registry.setGlobalPolicy({ maxChars: 50 });
    });

    it('finalizes successful handler results exceeding limit', async () => {
        registry.register({
            name: 'verbose_tool',
            description: 'Returns long output',
            parameters: { type: 'object', properties: {} },
            handler: () => ({
                content: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8',
                status: 'success',
            }),
        });

        const result = await registry.dispatch('verbose_tool', {}, {});
        expect(result.status).toBe('success');
        expect(result.metadata?.truncated).toBe(true);
        expect(result.metadata?.originalLength).toBeGreaterThan(50);
        expect(result.content).toContain('chars omitted');
    });

    it('finalizes thrown error results (bounds stderr in err.message)', async () => {
        registry.register({
            name: 'throwing_tool',
            description: 'Throws error',
            parameters: { type: 'object', properties: {} },
            handler: () => {
                throw new Error('A'.repeat(200));
            },
        });

        const result = await registry.dispatch('throwing_tool', {}, {});
        expect(result.status).toBe('error');
        expect(result.metadata?.truncated).toBe(true);
        expect(result.content.length).toBeLessThan(200);
    });

    it('finalizes denied verdicts', async () => {
        registry.register({
            name: 'denied_tool',
            description: 'Always denied',
            parameters: { type: 'object', properties: {} },
            guard: () => ({ action: 'deny', reason: 'D'.repeat(200) }),
            handler: () => ({ content: 'never reached', status: 'success' }),
        });

        const result = await registry.dispatch('denied_tool', {}, {});
        expect(result.status).toBe('denied');
        expect(result.metadata?.truncated).toBe(true);
    });

    it('respects per-tool output policy overrides over global', async () => {
        registry.register({
            name: 'custom_policy_tool',
            description: 'Has higher cap',
            parameters: { type: 'object', properties: {} },
            output: {
                maxChars: 150,
                strategy: 'tail',
                hint: 'Custom recovery hint',
            },
            handler: () => ({
                content: 'Line 1\nLine 2\n' + 'B'.repeat(80),
                status: 'success',
            }),
        });

        const result = await registry.dispatch('custom_policy_tool', {}, {});
        // Length ~95 chars is <= 150 (tool's limit) even though > 50 (global limit)
        expect(result.metadata?.truncated).toBeFalsy();
    });

    it('preserves ANSI/CR/repeated lines when output.sanitize is false while still fixing lone surrogates', async () => {
        registry.setGlobalPolicy({ maxChars: 500 });
        registry.register({
            name: 'verbatim_tool',
            description: 'Returns verbatim text',
            parameters: { type: 'object', properties: {} },
            output: { sanitize: false, spill: false },
            handler: () => ({
                content: '\x1b[31mred\x1b[0m\nfoo\rbar\nsame\nsame\nbad\uD800surrogate',
                status: 'success',
            }),
        });

        const result = await registry.dispatch('verbatim_tool', {}, {});
        expect(result.content).toBe('\x1b[31mred\x1b[0m\nfoo\rbar\nsame\nsame\nbad\uFFFDsurrogate');
    });

    it('includes finalize time in returned result metadata duration', async () => {
        let now = 1_000;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            registry.setGlobalPolicy({ maxChars: 500, spill: false });
            registry.register({
                name: 'slow_finalize_tool',
                description: 'Advances clock during sanitization',
                parameters: { type: 'object', properties: {} },
                output: { maxChars: 500, spill: false },
                handler: () => ({
                    // Simulate time spent inside finalize()/sanitizeOutput().
                    content: {
                        toWellFormed: () => {
                            now += 500;
                            return 'ok';
                        },
                    } as unknown as string,
                    status: 'success',
                }),
            });

            const result = await registry.dispatch('slow_finalize_tool', {}, {});
            expect(result.content).toBe('ok');
            expect(result.metadata?.durationMs).toBe(500);
        } finally {
            nowSpy.mockRestore();
        }
    });

    it('omits empty numeric strings instead of coercing them to 0', async () => {
        let received: Record<string, any> | undefined;
        registry.register({
            name: 'range_tool',
            description: 'Takes optional numbers',
            parameters: {
                type: 'object',
                properties: {
                    startLine: { type: 'number' },
                    endLine: { type: 'number' },
                },
            },
            handler: (args) => {
                received = args;
                return { content: 'ok', status: 'success' };
            },
        });

        await registry.dispatch('range_tool', { startLine: '', endLine: '  ' }, {});
        expect(received?.startLine).toBeUndefined();
        expect(received?.endLine).toBeUndefined();

        await registry.dispatch('range_tool', { startLine: ' 12 ', endLine: '20' }, {});
        expect(received?.startLine).toBe(12);
        expect(received?.endLine).toBe(20);
    });
});
