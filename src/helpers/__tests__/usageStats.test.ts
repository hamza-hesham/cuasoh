import { describe, it, expect } from 'vitest';
import {
    aggregateUsageEvents,
    buildMonthRuler,
    buildUsageHeatmap,
    getHeatmapLayout,
    getHeatmapLevel,
    getTimeframeStart,
    renderBar,
    renderHeatmapCell,
} from '../usageStats.js';
import type { UsageLedgerEvent } from '../../state/usageStore.js';

const NOW = new Date(2026, 10, 25, 14, 0, 0, 0); // 2026-11-25 14:00 local

function makeSampleEvents(): UsageLedgerEvent[] {
    const todayIso = new Date(2026, 10, 25, 10, 0, 0, 0).toISOString();
    const yesterdayIso = new Date(2026, 10, 24, 10, 0, 0, 0).toISOString();
    const oldIso = new Date(2026, 9, 1, 10, 0, 0, 0).toISOString();

    return [
        {
            v: 1,
            kind: 'llm',
            ts: todayIso,
            sessionId: 's1',
            projectPath: '/home/user/proj-alpha',
            source: 'chat',
            agentId: 'main',
            provider: 'anthropic',
            model: 'claude-sonnet-4',
            tokensIn: 1000,
            tokensOut: 500,
            tokensCacheRead: 2000,
            tokensCacheWrite: 500,
            tokensReasoning: 100,
            costUsd: 0.25,
            cacheSavingsUsd: 0.05,
            costSource: 'estimated',
            durationMs: 2000,
            ttftMs: 300,
        },
        {
            v: 1,
            kind: 'llm',
            ts: todayIso,
            sessionId: 's1',
            projectPath: '/home/user/proj-alpha',
            source: 'subagent',
            agentId: 'sa-1',
            provider: 'openai',
            model: 'gpt-4o',
            tokensIn: 800,
            tokensOut: 200,
            tokensCacheRead: 0,
            tokensCacheWrite: 0,
            costUsd: 0.10,
            costSource: 'estimated',
            durationMs: 1000,
            ttftMs: 100,
        },
        {
            v: 1,
            kind: 'llm',
            ts: yesterdayIso,
            sessionId: 's2',
            projectPath: '/home/user/proj-beta',
            source: 'classifier',
            provider: 'ollama',
            model: 'qwen3:8b',
            tokensIn: 400,
            tokensOut: 100,
            tokensCacheRead: 0,
            tokensCacheWrite: 0,
            costUsd: 0,
            costSource: 'local',
            durationMs: 500,
        },
        {
            v: 1,
            kind: 'llm',
            ts: oldIso,
            sessionId: 's0',
            projectPath: '/home/user/proj-old',
            source: 'compaction',
            provider: 'custom',
            model: 'unknown-m',
            tokensIn: 200,
            tokensOut: 50,
            tokensCacheRead: 0,
            tokensCacheWrite: 0,
            costSource: 'unknown',
        },
        {
            v: 1,
            kind: 'tool',
            ts: todayIso,
            sessionId: 's1',
            projectPath: '/home/user/proj-alpha',
            toolName: 'run_shell',
            status: 'success',
            durationMs: 120,
            classifierTier: 'system_one',
            classifierCategory: 'safe_local',
            guardAction: 'allow',
        },
        {
            v: 1,
            kind: 'tool',
            ts: todayIso,
            sessionId: 's1',
            projectPath: '/home/user/proj-alpha',
            toolName: 'run_shell',
            status: 'denied',
            durationMs: 40,
            classifierTier: 'llm',
            classifierCategory: 'destructive',
            guardAction: 'deny',
        },
        {
            v: 1,
            kind: 'tool',
            ts: yesterdayIso,
            sessionId: 's2',
            projectPath: '/home/user/proj-beta',
            toolName: 'read_file',
            status: 'error',
            durationMs: 20,
        },
    ];
}

describe('helpers/usageStats', () => {
    it('computes timeframe start boundaries accurately', () => {
        expect(getTimeframeStart('session', NOW)).toBeUndefined();
        expect(getTimeframeStart('all', NOW)).toBeUndefined();

        const today = getTimeframeStart('today', NOW)!;
        expect(today.getFullYear()).toBe(2026);
        expect(today.getMonth()).toBe(10);
        expect(today.getDate()).toBe(25);
        expect(today.getHours()).toBe(0);

        const week = getTimeframeStart('7d', NOW)!;
        expect(week.getDate()).toBe(19);
    });

    it('aggregates KPIs, models, sources, projects, daily series, and tools for 7d', () => {
        const stats = aggregateUsageEvents(makeSampleEvents(), {
            timeframe: '7d',
            now: NOW,
        });

        expect(stats.totals.requests).toBe(3);
        expect(stats.totals.sessions).toBe(2);
        expect(stats.totals.activeDays).toBe(2);
        expect(stats.totals.tokensIn).toBe(2200);
        expect(stats.totals.tokensOut).toBe(800);
        expect(stats.totals.tokensCacheRead).toBe(2000);
        expect(stats.totals.tokensCacheWrite).toBe(500);
        expect(stats.totals.tokensReasoning).toBe(100);
        expect(stats.totals.totalTokens).toBe(5500);
        expect(stats.totals.costUsd).toBeCloseTo(0.35, 6);
        expect(stats.totals.cacheSavingsUsd).toBeCloseTo(0.05, 6);
        expect(stats.totals.unpricedRequests).toBe(0);
        // cacheHitRate = 2000 / (2200 + 2000 + 500) = 2000 / 4700
        expect(stats.totals.cacheHitRate).toBeCloseTo(2000 / 4700, 6);
        expect(stats.totals.avgTtftMs).toBe(200);

        expect(stats.byModel.map((m) => m.model)).toEqual([
            'claude-sonnet-4',
            'gpt-4o',
            'qwen3:8b',
        ]);
        expect(stats.bySource.map((s) => s.source)).toEqual(['chat', 'subagent', 'classifier']);
        expect(stats.bySource[0]?.tokensCacheWrite).toBe(500);
        expect(stats.bySource[0]?.unpricedRequests).toBe(0);
        expect(stats.byProject.map((p) => p.projectName)).toEqual(['proj-alpha', 'proj-beta']);
        expect(stats.daily).toHaveLength(7);

        expect(stats.tools.totalCalls).toBe(3);
        expect(stats.tools.successCalls).toBe(1);
        expect(stats.tools.errorCalls).toBe(1);
        expect(stats.tools.deniedCalls).toBe(1);
        expect(stats.tools.classifier.total).toBe(2);
        expect(stats.tools.classifier.tiers.system_one).toBe(1);
        expect(stats.tools.classifier.tiers.llm).toBe(1);
        expect(stats.tools.classifier.actions.allow).toBe(1);
        expect(stats.tools.classifier.actions.deny).toBe(1);
        expect(stats.tools.byTool[0]?.toolName).toBe('run_shell');
        expect(stats.tools.byTool[0]?.calls).toBe(2);
    });

    it('filters strictly by sessionId for session timeframe and tracks unpriced requests in all timeframe', () => {
        const sessionStats = aggregateUsageEvents(makeSampleEvents(), {
            timeframe: 'session',
            sessionId: 's1',
            now: NOW,
        });
        expect(sessionStats.totals.requests).toBe(2);
        expect(sessionStats.totals.costUsd).toBeCloseTo(0.35, 6);
        expect(sessionStats.tools.totalCalls).toBe(2);

        const allStats = aggregateUsageEvents(makeSampleEvents(), {
            timeframe: 'all',
            now: NOW,
        });
        expect(allStats.totals.requests).toBe(4);
        expect(allStats.totals.unpricedRequests).toBe(1);
        expect(allStats.bySource.find((s) => s.source === 'compaction')?.unpricedRequests).toBe(1);
        expect(allStats.byProject.find((p) => p.projectName === 'proj-old')?.unpricedRequests).toBe(1);
    });

    it('guards buildDailySeries against partial ledger events missing token fields', () => {
        const malformed = {
            v: 1,
            kind: 'llm',
            ts: NOW.toISOString(),
            source: 'chat',
            provider: 'openai',
            model: 'gpt-4o',
            tokensIn: 100,
            costSource: 'unknown',
        } as unknown as UsageLedgerEvent;

        const stats = aggregateUsageEvents([malformed], {
            timeframe: 'today',
            now: NOW,
        });
        expect(stats.daily).toHaveLength(1);
        expect(stats.daily[0]?.totalTokens).toBe(100);
        expect(Number.isNaN(stats.daily[0]?.totalTokens)).toBe(false);
    });

    it('renders proportional bars', () => {
        expect(renderBar(0.5, 10)).toBe('█████░░░░░');
        expect(renderBar(0, 4)).toBe('░░░░');
        expect(renderBar(2, 4)).toBe('████');
    });

    it('aligns the heatmap as Monday-first rows ending on the latest day', () => {
        // 2026-11-25 is a Wednesday; a 2-week grid ends on that Saturday week.
        const daily = [
            { date: '2026-11-19', requests: 0, totalTokens: 0, costUsd: 0, toolCalls: 0 },
            { date: '2026-11-25', requests: 1, totalTokens: 500, costUsd: 0.5, toolCalls: 0 },
        ];
        const grid = buildUsageHeatmap(daily, 2);
        expect(grid.map((row) => row.length)).toEqual([2, 2, 2, 2, 2, 2, 2]);
        expect(grid.map((row) => row[1]!.date)).toEqual([
            '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26',
            '2026-11-27', '2026-11-28', '2026-11-29',
        ]);
        expect(grid[2]![1]!.bucket?.totalTokens).toBe(500); // Wed 25th
        expect(grid[6]![1]!.bucket).toBeUndefined(); // future Sunday
    });

    it('buckets heatmap usage into 4 levels', () => {
        expect(getHeatmapLevel(undefined, 100, false)).toBe(0);
        expect(getHeatmapLevel({ date: 'x', requests: 1, totalTokens: 0, costUsd: 0, toolCalls: 0 }, 100, false)).toBe(0);
        const bucket = { date: 'x', requests: 1, totalTokens: 25, costUsd: 0.25, toolCalls: 0 };
        expect(getHeatmapLevel(bucket, 100, false)).toBe(1);
        expect(getHeatmapLevel(bucket, 100, true)).toBe(1);
        expect(getHeatmapLevel(bucket, 25, false)).toBe(4);
        expect(getHeatmapLevel(bucket, 0, true)).toBe(0);
    });

    it('gives every heatmap day the same slot width so spacing is even', () => {
        // Layout always produces even slots, so the glyph field is odd and the
        // dot lands exactly in the middle.
        expect(renderHeatmapCell('empty', 2)).toBe('· ');
        expect(renderHeatmapCell('filled', 2)).toBe('█ ');
        expect(renderHeatmapCell('empty', 4)).toBe(' ·  ');
        expect(renderHeatmapCell('filled', 4)).toBe('███ ');
        expect(renderHeatmapCell('empty', 6)).toBe('  ·   ');
        expect(renderHeatmapCell('filled', 6)).toBe('█████ ');

        // Calendar padding outside the range renders blank, not as an empty day.
        expect(renderHeatmapCell('outside', 4)).toBe('    ');
    });

    it('widens cells for short ranges and shrinks them for long ones', () => {
        const days = (count: number, startDay = 1) =>
            Array.from({ length: count }, (_, i) => {
                const d = new Date(2026, 10, startDay + i);
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                return { date: key, requests: 0, totalTokens: 0, costUsd: 0, toolCalls: 0 };
            });

        // 7 days on a wide line: cells grow to the cap.
        const week = getHeatmapLayout(days(7), 100);
        expect(week.cellWidth).toBe(6);

        // 30 days on a wide line still gets large cells.
        const month = getHeatmapLayout(days(30), 100);
        expect(month.cellWidth).toBe(6);

        // Long ranges fall back to the minimum slot width on a narrow line.
        const quarter = getHeatmapLayout(days(90), 40);
        expect(quarter.cellWidth).toBe(2);

        // Slot widths stay even so dots stay centred, and never overflow the line.
        for (const count of [1, 7, 30, 90, 365]) {
            for (const width of [40, 60, 100, 160]) {
                const layout = getHeatmapLayout(days(count), width);
                expect(layout.cellWidth % 2).toBe(0);
                expect(layout.weeks * layout.cellWidth).toBeLessThanOrEqual(Math.max(1, width - 4));
            }
        }
    });

    it('aligns month labels with the columns that start each month', () => {
        const columns = ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];
        const ruler = buildMonthRuler(columns, 2);
        expect(ruler.slice(0, 3)).toBe('Oct');
        expect(ruler.slice(4, 7)).toBe('Nov');
        expect(ruler.length).toBeLessThanOrEqual(columns.length * 2);

        // Weeks that fall entirely outside the selected range get no label.
        const clipped = buildMonthRuler(columns, 2, { start: '2026-11-01', end: '2026-11-25' });
        expect(clipped).not.toContain('Oct');
        expect(clipped).toContain('Nov');

        // No labels fit into a single-column grid: nothing is drawn, no overflow.
        expect(buildMonthRuler(['2026-11-23'], 2)).toBe('');
    });
});
