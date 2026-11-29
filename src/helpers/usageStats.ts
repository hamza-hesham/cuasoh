import * as path from "path";
import type { ClassifierTier } from "../tools/types.js";
import type { LlmUsageEvent, ToolUsageEvent, UsageLedgerEvent, UsageSource } from "../state/usageStore.js";

export type StatsTimeframe = "session" | "today" | "7d" | "30d" | "all";

export const STATS_TIMEFRAMES: readonly StatsTimeframe[] = ["session", "today", "7d", "30d", "all"];

export interface TotalsStats {
    requests: number;
    sessions: number;
    activeDays: number;
    tokensIn: number;
    tokensOut: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    tokensReasoning: number;
    totalTokens: number;
    cacheHitRate: number;
    costUsd: number;
    cacheSavingsUsd: number;
    unpricedRequests: number;
    avgDurationMs: number;
    avgTtftMs: number | undefined;
    avgTokPerSec: number | undefined;
}

export interface ModelStatsRow {
    key: string;
    provider: string;
    model: string;
    requests: number;
    tokensIn: number;
    tokensOut: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    totalTokens: number;
    costUsd: number;
    unpricedRequests: number;
    avgTokPerSec: number | undefined;
}

export interface ProviderStatsRow {
    provider: string;
    requests: number;
    totalTokens: number;
    costUsd: number;
    unpricedRequests: number;
}

export interface SourceStatsRow {
    source: UsageSource;
    requests: number;
    tokensIn: number;
    tokensOut: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    totalTokens: number;
    costUsd: number;
    unpricedRequests: number;
    shareOfCost: number;
    shareOfTokens: number;
}

export interface ProjectStatsRow {
    projectPath: string;
    projectName: string;
    sessions: number;
    requests: number;
    totalTokens: number;
    costUsd: number;
    unpricedRequests: number;
}

export interface DailyStatsBucket {
    date: string;
    requests: number;
    totalTokens: number;
    costUsd: number;
    toolCalls: number;
}

export interface ToolStatsRow {
    toolName: string;
    calls: number;
    successCalls: number;
    errorCalls: number;
    deniedCalls: number;
    avgDurationMs: number;
}

export interface ClassifierStats {
    total: number;
    tiers: Record<ClassifierTier, number>;
    actions: { allow: number; confirm: number; deny: number };
    topCategories: Array<{ category: string; count: number }>;
}

export interface ToolSummaryStats {
    totalCalls: number;
    successCalls: number;
    errorCalls: number;
    deniedCalls: number;
    avgDurationMs: number;
    byTool: ToolStatsRow[];
    classifier: ClassifierStats;
}

export interface AggregatedStats {
    timeframe: StatsTimeframe;
    totals: TotalsStats;
    byModel: ModelStatsRow[];
    byProvider: ProviderStatsRow[];
    bySource: SourceStatsRow[];
    byProject: ProjectStatsRow[];
    daily: DailyStatsBucket[];
    tools: ToolSummaryStats;
}

/**
 * Formats a Date into local `YYYY-MM-DD` for daily activity bucketing.
 */
function formatLocalDateKey(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/** Local midnight for a `YYYY-MM-DD` key (parsing the key itself would treat it as UTC). */
function parseLocalDateKey(dateKey: string): Date {
    const [y, m, d] = dateKey.split("-").map(Number);
    return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** Monday-based weekday index: Mon = 0 … Sun = 6. */
function getWeekdayIndex(dateKey: string): number {
    return (parseLocalDateKey(dateKey).getDay() + 6) % 7;
}

export const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export interface UsageHeatmapCell {
    date: string;
    bucket: DailyStatsBucket | undefined;
}

/**
 * Builds a Monday-first grid of consecutive days ending on the latest daily bucket.
 * Rows are weekdays, columns are weeks, matching the calendar-block layout.
 */
export function buildUsageHeatmap(
    daily: DailyStatsBucket[],
    weeks: number,
): UsageHeatmapCell[][] {
    const grid: UsageHeatmapCell[][] = WEEKDAY_LABELS.map(() => []);
    if (daily.length === 0 || weeks <= 0) return grid;

    const byDate = new Map(daily.map((bucket) => [bucket.date, bucket]));
    const end = parseLocalDateKey(daily[daily.length - 1]!.date);
    const endMonday = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    endMonday.setDate(endMonday.getDate() - getWeekdayIndex(formatLocalDateKey(endMonday)));
    const start = new Date(endMonday);
    start.setDate(start.getDate() - (weeks - 1) * 7);

    for (let i = 0; i < weeks * 7; i++) {
        const day = new Date(start);
        day.setDate(start.getDate() + i);
        const date = formatLocalDateKey(day);
        const weekday = getWeekdayIndex(date);
        grid[weekday]!.push({ date, bucket: byDate.get(date) });
    }
    return grid;
}

const HEATMAP_MIN_CELL_WIDTH = 2;
const HEATMAP_MAX_CELL_WIDTH = 6;
const HEATMAP_LABEL_WIDTH = 4;

export interface HeatmapLayout {
    weeks: number;
    cellWidth: number;
}

/**
 * Rounds a candidate slot width to an even number so the glyph field is always
 * odd: that is what lets a dot sit exactly in the middle of its slot.
 */
function evenSlotWidth(value: number): number {
    return Math.max(HEATMAP_MIN_CELL_WIDTH, Math.min(HEATMAP_MAX_CELL_WIDTH, Math.floor(value / 2) * 2));
}

/**
 * Number of Monday-aligned week columns needed to show every day of the range.
 * A 7-day range usually spans two columns because the range rarely starts on a
 * Monday, which is what keeps the grid an honest calendar instead of inventing
 * extra weeks of days the range never covered.
 */
function getHeatmapWeekSpan(daily: DailyStatsBucket[]): number {
    if (daily.length === 0) return 1;
    const startMonday = parseLocalDateKey(daily[0]!.date);
    startMonday.setDate(startMonday.getDate() - getWeekdayIndex(daily[0]!.date));
    const endMonday = parseLocalDateKey(daily[daily.length - 1]!.date);
    endMonday.setDate(endMonday.getDate() - getWeekdayIndex(daily[daily.length - 1]!.date));
    const weeks = Math.round((endMonday.getTime() - startMonday.getTime()) / (7 * 86_400_000)) + 1;
    return Math.max(1, weeks);
}

/**
 * Chooses the heatmap geometry for a line width. `weeks` counts calendar week
 * columns (one Mon–Sun row each), derived from the range's day span so the grid
 * holds exactly the days that were aggregated — no phantom weeks full of days
 * the range never covered. Every day gets the same slot width, which is what
 * keeps the gap between two dots identical to the gap between two blocks, and
 * slots grow to fill the line so short ranges read as a large grid.
 */
export function getHeatmapLayout(daily: DailyStatsBucket[], maxLineWidth: number): HeatmapLayout {
    const available = Math.max(1, maxLineWidth - HEATMAP_LABEL_WIDTH);
    const spanWeeks = getHeatmapWeekSpan(daily);
    const maxWeeks = Math.max(1, Math.floor(available / HEATMAP_MIN_CELL_WIDTH));
    const weeks = Math.min(maxWeeks, spanWeeks);
    const cellWidth = evenSlotWidth(Math.floor(available / weeks));
    return { weeks, cellWidth };
}

/**
 * Renders a single day slot: a block spanning the slot (minus its gap) for days
 * with activity, a dot centred in the same slot for days inside the range with
 * no activity, and blanks for calendar padding that falls outside the range.
 * Trailing gap included, so concatenated slots produce even spacing.
 */
export function renderHeatmapCell(
    state: "filled" | "empty" | "outside",
    cellWidth: number,
): string {
    const field = Math.max(1, cellWidth - 1);
    if (state === "outside") return " ".repeat(cellWidth);
    if (state === "empty") {
        const left = Math.floor((field - 1) / 2);
        return " ".repeat(left) + "·" + " ".repeat(field - 1 - left) + " ";
    }
    return "█".repeat(field) + " ";
}

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * Builds the month ruler drawn above the heatmap. A column is labelled with the
 * month that owns most of its in-range days, so a week straddling a boundary
 * takes the name of the month it actually reports on; columns entirely outside
 * the range get no label. Names shift right when they would touch the previous
 * label and are dropped when there is no room left on the line.
 */
export function buildMonthRuler(
    columnDates: string[],
    cellWidth: number,
    range?: { start: string; end: string },
): string {
    const width = columnDates.length * cellWidth;
    const chars: string[] = new Array(width).fill(" ");
    let cursor = 0;

    let lastMonth = 0;
    for (let column = 0; column < columnDates.length; column++) {
        const counts = new Map<number, number>();
        const weekStart = parseLocalDateKey(columnDates[column]!);
        for (let offset = 0; offset < 7; offset++) {
            const day = new Date(weekStart);
            day.setDate(weekStart.getDate() + offset);
            const key = formatLocalDateKey(day);
            if (range && (key < range.start || key > range.end)) continue;
            const month = day.getMonth() + 1;
            counts.set(month, (counts.get(month) ?? 0) + 1);
        }

        let dominant = 0;
        let best = 0;
        for (const [month, count] of counts) {
            if (count > best) {
                best = count;
                dominant = month;
            }
        }
        if (dominant === 0) continue;

        // Only the first column of a month run carries the label.
        if (dominant === lastMonth) continue;
        lastMonth = dominant;

        const label = MONTH_LABELS[dominant - 1] ?? "";
        const start = Math.max(column * cellWidth, cursor);
        if (label && start + label.length <= width) {
            for (let c = 0; c < label.length; c++) {
                chars[start + c] = label[c]!;
            }
            cursor = start + label.length + 1;
        }
    }

    return chars.join("").replace(/\s+$/, "");
}

/** Maps a daily bucket to the 0–4 intensity used by the heatmap color ramp. */
export function getHeatmapLevel(
    bucket: DailyStatsBucket | undefined,
    maxMetric: number,
    useCost: boolean,
): number {
    if (!bucket || maxMetric <= 0) return 0;
    const value = useCost ? bucket.costUsd : bucket.totalTokens;
    if (!Number.isFinite(value) || value <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, value / maxMetric));
    return Math.max(1, Math.min(4, Math.ceil(ratio * 4)));
}

/**
 * Computes the inclusive start timestamp (local midnight) for a timeframe window.
 */
export function getTimeframeStart(timeframe: StatsTimeframe, now: Date = new Date()): Date | undefined {
    if (timeframe === "session" || timeframe === "all") return undefined;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    if (timeframe === "today") return start;
    if (timeframe === "7d") {
        start.setDate(start.getDate() - 6);
        return start;
    }
    start.setDate(start.getDate() - 29);
    return start;
}

/**
 * Renders a fixed-width horizontal Unicode bar (`█` / `░`) for a 0..1 ratio.
 */
export function renderBar(ratio: number, width: number): string {
    const safeWidth = Math.max(1, Math.floor(width));
    const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
    const filled = Math.round(clamped * safeWidth);
    return "█".repeat(filled) + "░".repeat(safeWidth - filled);
}

function formatTimeframeFilter(
    events: UsageLedgerEvent[],
    timeframe: StatsTimeframe,
    sessionId: string | undefined,
    now: Date,
): UsageLedgerEvent[] {
    if (timeframe === "session") {
        return sessionId ? events.filter((e) => e.sessionId === sessionId) : [];
    }
    const since = getTimeframeStart(timeframe, now);
    const sinceMs = since?.getTime();
    const untilMs = now.getTime();
    return events.filter((e) => {
        const tsMs = Date.parse(e.ts);
        if (Number.isNaN(tsMs)) return false;
        if (sinceMs !== undefined && tsMs < sinceMs) return false;
        return tsMs <= untilMs;
    });
}

function buildDailySeries(
    llmEvents: LlmUsageEvent[],
    toolEvents: ToolUsageEvent[],
    timeframe: StatsTimeframe,
    now: Date,
): DailyStatsBucket[] {
    const map = new Map<string, DailyStatsBucket>();

    const ensureBucket = (dateKey: string): DailyStatsBucket => {
        let bucket = map.get(dateKey);
        if (!bucket) {
            bucket = { date: dateKey, requests: 0, totalTokens: 0, costUsd: 0, toolCalls: 0 };
            map.set(dateKey, bucket);
        }
        return bucket;
    };

    if (timeframe === "7d" || timeframe === "30d") {
        const days = timeframe === "7d" ? 7 : 30;
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
            ensureBucket(formatLocalDateKey(d));
        }
    }

    for (const ev of llmEvents) {
        const d = new Date(ev.ts);
        if (Number.isNaN(d.getTime())) continue;
        const bucket = ensureBucket(formatLocalDateKey(d));
        bucket.requests += 1;
        bucket.totalTokens +=
            Math.max(0, Number(ev.tokensIn) || 0) +
            Math.max(0, Number(ev.tokensOut) || 0) +
            Math.max(0, Number(ev.tokensCacheRead) || 0) +
            Math.max(0, Number(ev.tokensCacheWrite) || 0);
        if (typeof ev.costUsd === "number" && Number.isFinite(ev.costUsd)) {
            bucket.costUsd += ev.costUsd;
        }
    }

    for (const ev of toolEvents) {
        const d = new Date(ev.ts);
        if (Number.isNaN(d.getTime())) continue;
        const bucket = ensureBucket(formatLocalDateKey(d));
        bucket.toolCalls += 1;
    }

    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Aggregates raw LLM and tool ledger events into dashboard KPIs, breakdowns, and daily trends.
 */
export function aggregateUsageEvents(
    events: UsageLedgerEvent[],
    options: {
        timeframe: StatsTimeframe;
        sessionId?: string | undefined;
        now?: Date | undefined;
    },
): AggregatedStats {
    const now = options.now ?? new Date();
    const filtered = formatTimeframeFilter(events, options.timeframe, options.sessionId, now);

    const llmEvents: LlmUsageEvent[] = [];
    const toolEvents: ToolUsageEvent[] = [];
    for (const ev of filtered) {
        if (ev.kind === "llm") llmEvents.push(ev);
        else if (ev.kind === "tool") toolEvents.push(ev);
    }

    const sessionIds = new Set<string>();
    const activeDayKeys = new Set<string>();

    let tokensIn = 0;
    let tokensOut = 0;
    let tokensCacheRead = 0;
    let tokensCacheWrite = 0;
    let tokensReasoning = 0;
    let costUsd = 0;
    let cacheSavingsUsd = 0;
    let unpricedRequests = 0;
    let durationSum = 0;
    let durationCount = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let speedOutTokens = 0;
    let speedDurationMs = 0;

    const modelMap = new Map<
        string,
        ModelStatsRow & { speedOutTokens: number; speedDurationMs: number }
    >();
    const providerMap = new Map<string, ProviderStatsRow>();
    const sourceMap = new Map<UsageSource, SourceStatsRow>();
    const projectMap = new Map<string, ProjectStatsRow & { sessionSet: Set<string> }>();

    for (const ev of llmEvents) {
        if (ev.sessionId) sessionIds.add(ev.sessionId);
        const parsedDate = new Date(ev.ts);
        if (!Number.isNaN(parsedDate.getTime())) {
            activeDayKeys.add(formatLocalDateKey(parsedDate));
        }

        const evIn = Math.max(0, ev.tokensIn || 0);
        const evOut = Math.max(0, ev.tokensOut || 0);
        const evCacheRead = Math.max(0, ev.tokensCacheRead || 0);
        const evCacheWrite = Math.max(0, ev.tokensCacheWrite || 0);
        const evReasoning = Math.max(0, ev.tokensReasoning || 0);
        const evTotal = evIn + evOut + evCacheRead + evCacheWrite;
        const evCost = typeof ev.costUsd === "number" && Number.isFinite(ev.costUsd) ? ev.costUsd : undefined;
        const evSavings =
            typeof ev.cacheSavingsUsd === "number" && Number.isFinite(ev.cacheSavingsUsd)
                ? ev.cacheSavingsUsd
                : 0;

        tokensIn += evIn;
        tokensOut += evOut;
        tokensCacheRead += evCacheRead;
        tokensCacheWrite += evCacheWrite;
        tokensReasoning += evReasoning;
        if (evCost !== undefined) {
            costUsd += evCost;
        } else {
            unpricedRequests += 1;
        }
        cacheSavingsUsd += evSavings;

        if (typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0) {
            durationSum += ev.durationMs;
            durationCount += 1;
            if (ev.durationMs > 0 && evOut > 0) {
                speedOutTokens += evOut;
                speedDurationMs += ev.durationMs;
            }
        }
        if (typeof ev.ttftMs === "number" && Number.isFinite(ev.ttftMs) && ev.ttftMs >= 0) {
            ttftSum += ev.ttftMs;
            ttftCount += 1;
        }

        // By Model
        const modelKey = `${ev.provider}::${ev.model}`;
        let modelRow = modelMap.get(modelKey);
        if (!modelRow) {
            modelRow = {
                key: modelKey,
                provider: ev.provider,
                model: ev.model,
                requests: 0,
                tokensIn: 0,
                tokensOut: 0,
                tokensCacheRead: 0,
                tokensCacheWrite: 0,
                totalTokens: 0,
                costUsd: 0,
                unpricedRequests: 0,
                avgTokPerSec: undefined,
                speedOutTokens: 0,
                speedDurationMs: 0,
            };
            modelMap.set(modelKey, modelRow);
        }
        modelRow.requests += 1;
        modelRow.tokensIn += evIn;
        modelRow.tokensOut += evOut;
        modelRow.tokensCacheRead += evCacheRead;
        modelRow.tokensCacheWrite += evCacheWrite;
        modelRow.totalTokens += evTotal;
        if (evCost !== undefined) modelRow.costUsd += evCost;
        else modelRow.unpricedRequests += 1;
        if (typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs > 0 && evOut > 0) {
            modelRow.speedOutTokens += evOut;
            modelRow.speedDurationMs += ev.durationMs;
        }

        // By Provider
        let provRow = providerMap.get(ev.provider);
        if (!provRow) {
            provRow = { provider: ev.provider, requests: 0, totalTokens: 0, costUsd: 0, unpricedRequests: 0 };
            providerMap.set(ev.provider, provRow);
        }
        provRow.requests += 1;
        provRow.totalTokens += evTotal;
        if (evCost !== undefined) provRow.costUsd += evCost;
        else provRow.unpricedRequests += 1;

        // By Source
        let srcRow = sourceMap.get(ev.source);
        if (!srcRow) {
            srcRow = {
                source: ev.source,
                requests: 0,
                tokensIn: 0,
                tokensOut: 0,
                tokensCacheRead: 0,
                tokensCacheWrite: 0,
                totalTokens: 0,
                costUsd: 0,
                unpricedRequests: 0,
                shareOfCost: 0,
                shareOfTokens: 0,
            };
            sourceMap.set(ev.source, srcRow);
        }
        srcRow.requests += 1;
        srcRow.tokensIn += evIn;
        srcRow.tokensOut += evOut;
        srcRow.tokensCacheRead += evCacheRead;
        srcRow.tokensCacheWrite += evCacheWrite;
        srcRow.totalTokens += evTotal;
        if (evCost !== undefined) srcRow.costUsd += evCost;
        else srcRow.unpricedRequests += 1;

        // By Project
        const projPath = ev.projectPath || "(unknown)";
        let projRow = projectMap.get(projPath);
        if (!projRow) {
            const name = projPath === "(unknown)" ? "(unknown)" : path.basename(projPath) || projPath;
            projRow = {
                projectPath: projPath,
                projectName: name,
                sessions: 0,
                requests: 0,
                totalTokens: 0,
                costUsd: 0,
                unpricedRequests: 0,
                sessionSet: new Set<string>(),
            };
            projectMap.set(projPath, projRow);
        }
        projRow.requests += 1;
        projRow.totalTokens += evTotal;
        if (evCost !== undefined) projRow.costUsd += evCost;
        else projRow.unpricedRequests += 1;
        if (ev.sessionId) projRow.sessionSet.add(ev.sessionId);
    }

    const totalTokens = tokensIn + tokensOut + tokensCacheRead + tokensCacheWrite;
    const totalInput = tokensIn + tokensCacheRead + tokensCacheWrite;
    const cacheHitRate = totalInput > 0 ? tokensCacheRead / totalInput : 0;

    const byModel: ModelStatsRow[] = Array.from(modelMap.values())
        .map(({ speedOutTokens: sout, speedDurationMs: sdur, ...row }) => ({
            ...row,
            avgTokPerSec: sdur > 0 ? (sout / sdur) * 1000 : undefined,
        }))
        .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

    const byProvider = Array.from(providerMap.values()).sort(
        (a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens,
    );

    const bySource = Array.from(sourceMap.values())
        .map((row) => ({
            ...row,
            shareOfCost: costUsd > 0 ? row.costUsd / costUsd : 0,
            shareOfTokens: totalTokens > 0 ? row.totalTokens / totalTokens : 0,
        }))
        .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

    const byProject: ProjectStatsRow[] = Array.from(projectMap.values())
        .map(({ sessionSet, ...row }) => ({
            ...row,
            sessions: sessionSet.size,
        }))
        .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

    // Tool & Classifier aggregation
    let toolSuccess = 0;
    let toolError = 0;
    let toolDenied = 0;
    let toolDurationSum = 0;

    const toolMap = new Map<string, ToolStatsRow & { durationSum: number }>();
    const classifierTiers: Record<ClassifierTier, number> = {
        static: 0,
        system_one: 0,
        llm: 0,
        "skip-permission": 0,
    };
    const classifierActions = { allow: 0, confirm: 0, deny: 0 };
    const categoryCounts = new Map<string, number>();
    let classifierTotal = 0;

    for (const ev of toolEvents) {
        if (ev.sessionId) sessionIds.add(ev.sessionId);
        const parsedDate = new Date(ev.ts);
        if (!Number.isNaN(parsedDate.getTime())) {
            activeDayKeys.add(formatLocalDateKey(parsedDate));
        }

        if (ev.status === "success") toolSuccess += 1;
        else if (ev.status === "error") toolError += 1;
        else if (ev.status === "denied") toolDenied += 1;
        toolDurationSum += ev.durationMs || 0;

        let toolRow = toolMap.get(ev.toolName);
        if (!toolRow) {
            toolRow = {
                toolName: ev.toolName,
                calls: 0,
                successCalls: 0,
                errorCalls: 0,
                deniedCalls: 0,
                avgDurationMs: 0,
                durationSum: 0,
            };
            toolMap.set(ev.toolName, toolRow);
        }
        toolRow.calls += 1;
        if (ev.status === "success") toolRow.successCalls += 1;
        else if (ev.status === "error") toolRow.errorCalls += 1;
        else if (ev.status === "denied") toolRow.deniedCalls += 1;
        toolRow.durationSum += ev.durationMs || 0;

        if (ev.classifierTier) {
            classifierTotal += 1;
            classifierTiers[ev.classifierTier] = (classifierTiers[ev.classifierTier] ?? 0) + 1;
            if (ev.guardAction) {
                classifierActions[ev.guardAction] = (classifierActions[ev.guardAction] ?? 0) + 1;
            }
            if (ev.classifierCategory) {
                categoryCounts.set(
                    ev.classifierCategory,
                    (categoryCounts.get(ev.classifierCategory) ?? 0) + 1,
                );
            }
        }
    }

    const byTool: ToolStatsRow[] = Array.from(toolMap.values())
        .map(({ durationSum: dSum, ...row }) => ({
            ...row,
            avgDurationMs: row.calls > 0 ? dSum / row.calls : 0,
        }))
        .sort((a, b) => b.calls - a.calls || b.avgDurationMs - a.avgDurationMs);

    const topCategories = Array.from(categoryCounts.entries())
        .map(([category, count]) => ({ category, count }))
        .sort((a, b) => b.count - a.count);

    return {
        timeframe: options.timeframe,
        totals: {
            requests: llmEvents.length,
            sessions: sessionIds.size,
            activeDays: activeDayKeys.size,
            tokensIn,
            tokensOut,
            tokensCacheRead,
            tokensCacheWrite,
            tokensReasoning,
            totalTokens,
            cacheHitRate,
            costUsd,
            cacheSavingsUsd,
            unpricedRequests,
            avgDurationMs: durationCount > 0 ? durationSum / durationCount : 0,
            avgTtftMs: ttftCount > 0 ? ttftSum / ttftCount : undefined,
            avgTokPerSec: speedDurationMs > 0 ? (speedOutTokens / speedDurationMs) * 1000 : undefined,
        },
        byModel,
        byProvider,
        bySource,
        byProject,
        daily: buildDailySeries(llmEvents, toolEvents, options.timeframe, now),
        tools: {
            totalCalls: toolEvents.length,
            successCalls: toolSuccess,
            errorCalls: toolError,
            deniedCalls: toolDenied,
            avgDurationMs: toolEvents.length > 0 ? toolDurationSum / toolEvents.length : 0,
            byTool,
            classifier: {
                total: classifierTotal,
                tiers: classifierTiers,
                actions: classifierActions,
                topCategories,
            },
        },
    };
}
