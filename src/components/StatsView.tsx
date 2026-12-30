import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import {
    exportUsageSnapshot,
    readUsageEvents,
    usageStore,
    type UsageLedgerEvent,
    type UsageSource,
} from '../state/usageStore.js';
import {
    STATS_TIMEFRAMES,
    WEEKDAY_LABELS,
    aggregateUsageEvents,
    buildMonthRuler,
    buildUsageHeatmap,
    getHeatmapLayout,
    getHeatmapLevel,
    getTimeframeStart,
    renderBar,
    renderHeatmapCell,
    type AggregatedStats,
    type DailyStatsBucket,
    type StatsTimeframe,
} from '../helpers/usageStats.js';
import { formatCost } from '../helpers/pricing.js';
import { formatHomePath } from '../helpers/settings.js';
import { formatTokenCount } from './Footer.js';
import { COLORS, getActiveTheme, isAnsi16Color } from '../constants/theme.js';
import { clipText, computeViewLayout, ViewFrame, type FooterHint } from './ui/ViewFrame.js';

export interface StatsViewProps {
    activeSessionId: string;
    initialTimeframe?: StatsTimeframe | undefined;
    onClose: () => void;
    terminalHeight: number;
    terminalWidth: number;
}

const TABS = [
    { id: 'overview', label: 'Overview' },
    { id: 'models', label: 'Models' },
    { id: 'sources', label: 'Sources' },
    { id: 'projects', label: 'Projects' },
    { id: 'tools', label: 'Tools' },
] as const;

type StatsTabId = (typeof TABS)[number]['id'];

const TIMEFRAME_LABELS: Record<StatsTimeframe, string> = {
    session: 'Session',
    today: 'Today',
    '7d': '7d',
    '30d': '30d',
    all: 'All',
};

const SOURCE_LABELS: Record<UsageSource, string> = {
    chat: 'Main Chat',
    subagent: 'Sub-Agents',
    compaction: 'Compaction',
    classifier: 'Tier-3 Classifier',
    system_one: 'System One',
    title: 'Title Agent',
};

const ALL_FOOTER_HINTS: readonly FooterHint[] = [
    { key: '←→/Tab', label: 'section' },
    { key: '1-5/t', label: 'range' },
    { key: '↑↓', label: 'scroll' },
    { key: 'r', label: 'refresh' },
    { key: 'e', label: 'export' },
    { key: 'Esc', label: 'close' },
];

const FOOTER_DROP_PRIORITY = ['r', 'e', '↑↓', '1-5/t', '←→/Tab'] as const;

function selectStatsFooterHints(maxWidth: number): FooterHint[] {
    const hintsWidth = (items: readonly FooterHint[]) =>
        items.reduce((sum, item, idx) => sum + (idx > 0 ? 3 : 0) + item.key.length + 1 + item.label.length, 0);

    let current = [...ALL_FOOTER_HINTS];
    for (const dropKey of FOOTER_DROP_PRIORITY) {
        if (hintsWidth(current) <= maxWidth) break;
        current = current.filter((item) => item.key !== dropKey);
    }
    return current;
}

function padLabel(text: string, width: number): string {
    return clipText(text, width).padEnd(width);
}

function formatMs(ms: number | undefined): string {
    if (ms === undefined || !Number.isFinite(ms)) return '—';
    if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
    return `${Math.round(ms)}ms`;
}

function formatPct(ratio: number): string {
    if (!Number.isFinite(ratio) || ratio <= 0) return '0.0%';
    return `${(ratio * 100).toFixed(1)}%`;
}

// Theme-aware heatmap ramps: dim-to-vibrant green on dark, pale-to-deep forest green on light.
const DARK_HEATMAP_RAMP = [
    { color: '#6b7280', dimColor: true },  // 0: no usage
    { color: '#15803d', dimColor: true },  // 1: light usage
    { color: '#16a34a', dimColor: false }, // 2: moderate usage
    { color: '#22c55e', dimColor: false }, // 3: heavy usage
    { color: '#00e676', dimColor: false }, // 4: heaviest usage
] as const;

const LIGHT_HEATMAP_RAMP = [
    { color: '#9ca3af', dimColor: false }, // 0: no usage
    { color: '#86efac', dimColor: false }, // 1: light usage
    { color: '#22c55e', dimColor: false }, // 2: moderate usage
    { color: '#16a34a', dimColor: false }, // 3: heavy usage
    { color: '#15803d', dimColor: false }, // 4: heaviest usage
] as const;

const ANSI16_HEATMAP_RAMP = [
    { color: 'gray', dimColor: true },
    { color: 'green', dimColor: true },
    { color: 'green', dimColor: false },
    { color: 'greenBright', dimColor: false },
    { color: 'greenBright', dimColor: false },
] as const;

function getHeatmapRamp() {
    if (isAnsi16Color()) return ANSI16_HEATMAP_RAMP;
    return getActiveTheme() === 'light' ? LIGHT_HEATMAP_RAMP : DARK_HEATMAP_RAMP;
}

function ProgressBar({
    ratio,
    width,
    color = COLORS.focus,
}: {
    ratio: number;
    width: number;
    color?: string;
}) {
    const bar = renderBar(ratio, width);
    const filledCount = bar.indexOf('░');
    const filled = filledCount === -1 ? bar : bar.slice(0, filledCount);
    const empty = filledCount === -1 ? '' : bar.slice(filledCount);
    return (
        <>
            {filled.length > 0 && <Text color={color}>{filled}</Text>}
            {empty.length > 0 && (
                <Text dimColor color={COLORS.muted}>
                    {empty}
                </Text>
            )}
        </>
    );
}

/** A bucket with no requests, tokens, cost, or tool calls is an empty day. */
function isEmptyDay(bucket: DailyStatsBucket | undefined): boolean {
    if (!bucket) return true;
    return bucket.requests === 0 && bucket.totalTokens === 0 && bucket.costUsd === 0 && bucket.toolCalls === 0;
}

function UsageHeatmap({
    daily,
    useCost,
    maxMetric,
    weeks,
    cellWidth,
    range,
    compact,
}: {
    daily: DailyStatsBucket[];
    useCost: boolean;
    maxMetric: number;
    weeks: number;
    cellWidth: number;
    range?: { start: string; end: string } | undefined;
    compact: boolean;
}) {
    const grid = useMemo(() => buildUsageHeatmap(daily, weeks), [daily, weeks]);
    const monthRuler = useMemo(() => {
        const firstRow = grid[0];
        return firstRow ? buildMonthRuler(firstRow.map((cell) => cell.date), cellWidth, range) : '';
    }, [grid, cellWidth, range]);

    // Legend swatches reuse the grid's own slot renderer so the key matches the
    // cells exactly; wide cells would make the key unreadable, so cap it.
    const swatchWidth = Math.min(cellWidth, 4);
    const peakLabel = useCost ? formatCost(maxMetric, { compact: true }) : formatTokenCount(maxMetric);

    const heatmapRamp = getHeatmapRamp();

    return (
        <Box flexDirection="column" width="100%">
            <Text dimColor color={COLORS.muted} wrap="truncate-end">
                {' '.repeat(4)}{monthRuler}
            </Text>
            {grid.map((cells, weekday) => (
                <Text key={WEEKDAY_LABELS[weekday]} wrap="truncate-end">
                    <Text dimColor color={COLORS.muted}>{WEEKDAY_LABELS[weekday] ?? ''}{' '.repeat(Math.max(1, 4 - (WEEKDAY_LABELS[weekday]?.length ?? 3)))}</Text>
                    {cells.map((cell) => {
                        const outside =
                            range !== undefined && (cell.date < range.start || cell.date > range.end);
                        const empty = !outside && isEmptyDay(cell.bucket);
                        const rawLevel = getHeatmapLevel(cell.bucket, maxMetric, useCost);
                        const level = !outside && !empty && rawLevel === 0 ? 1 : rawLevel;
                        const state = outside ? 'outside' : empty ? 'empty' : 'filled';
                        const swatch = state === 'filled' ? (heatmapRamp[level] ?? heatmapRamp[0]) : heatmapRamp[0];
                        return (
                            <Text
                                key={cell.date}
                                dimColor={swatch.dimColor}
                                color={swatch.color}
                            >
                                {renderHeatmapCell(state, cellWidth)}
                            </Text>
                        );
                    })}
                </Text>
            ))}
            <Text wrap="truncate-end">
                {' '.repeat(4)}
                <Text color={COLORS.muted}>Less </Text>
                {[1, 2, 3, 4].map((level) => {
                    const swatch = heatmapRamp[level] ?? heatmapRamp[0];
                    return (
                        <Text key={level} dimColor={swatch.dimColor} color={swatch.color}>
                            {renderHeatmapCell('filled', swatchWidth)}
                        </Text>
                    );
                })}
                <Text color={COLORS.muted}>More</Text>
                {!compact && (
                    <>
                        <Text color={COLORS.muted}>{'   '}</Text>
                        <Text dimColor={heatmapRamp[0].dimColor} color={heatmapRamp[0].color}>·</Text>
                        <Text color={COLORS.muted}> none</Text>
                        {maxMetric > 0 && (
                            <>
                                <Text color={COLORS.muted}> · peak </Text>
                                <Text color={heatmapRamp[4].color}>{peakLabel}</Text>
                            </>
                        )}
                    </>
                )}
            </Text>
        </Box>
    );
}

export function StatsView({
    activeSessionId,
    initialTimeframe = '7d',
    onClose,
    terminalHeight,
    terminalWidth,
}: StatsViewProps) {
    const usageVersion = useSyncExternalStore(
        usageStore.subscribe,
        usageStore.getSnapshot,
        usageStore.getSnapshot,
    );

    const [timeframe, setTimeframe] = useState<StatsTimeframe>(initialTimeframe);
    const [tabIndex, setTabIndex] = useState(0);
    const loadedScopeRef = useRef<string | null>(null);
    const prevRefreshTickRef = useRef(0);
    const [events, setEvents] = useState<UsageLedgerEvent[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshTick, setRefreshTick] = useState(0);
    const [exportNote, setExportNote] = useState<string | null>(null);
    const [scrollOffset, setScrollOffset] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const scrollRef = useRef<ScrollViewRef>(null);

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        hasSubtitle: true,
        hasFooter: true,
        maxBodyRowsCap: null,
        extraChromeRows: exportNote ? 1 : 0,
    });
    const isNarrow = layout.innerWidth < 74;
    const isVeryNarrow = layout.innerWidth < 54;
    const maxLineWidth = layout.innerWidth;

    useEffect(() => {
        let cancelled = false;
        const scopeKey = `${timeframe}:${activeSessionId}`;
        const isScopeChange = loadedScopeRef.current !== scopeKey;
        const isManualRefresh = prevRefreshTickRef.current !== refreshTick;
        prevRefreshTickRef.current = refreshTick;

        if (isScopeChange) {
            setLoading(true);
        }

        const runLoad = () => {
            const since = getTimeframeStart(timeframe);
            readUsageEvents({
                ...(since ? { since } : {}),
                ...(timeframe === 'session' ? { sessionId: activeSessionId } : {}),
            })
                .then((loaded) => {
                    if (!cancelled) {
                        loadedScopeRef.current = scopeKey;
                        setEvents(loaded);
                        setLoading(false);
                    }
                })
                .catch(() => {
                    if (!cancelled) {
                        loadedScopeRef.current = scopeKey;
                        setEvents([]);
                        setLoading(false);
                    }
                });
        };

        if (isScopeChange || isManualRefresh) {
            runLoad();
            return () => {
                cancelled = true;
            };
        }

        const timer = setTimeout(runLoad, 200);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [timeframe, activeSessionId, usageVersion, refreshTick]);

    const stats: AggregatedStats = useMemo(
        () => aggregateUsageEvents(events, { timeframe, sessionId: activeSessionId }),
        [events, timeframe, activeSessionId],
    );

    const effectiveViewportHeight = viewportHeight > 0 ? Math.min(viewportHeight, layout.bodyMaxRows) : layout.bodyMaxRows;

    useEffect(() => {
        const ref = scrollRef.current;
        if (!ref) return;
        ref.remeasure();
        const ch = ref.getContentHeight() || contentHeight;
        const measuredVh = ref.getViewportHeight() || viewportHeight;
        const vh = measuredVh > 0 ? Math.min(measuredVh, layout.bodyMaxRows) : layout.bodyMaxRows;
        const maxOffset = Math.max(0, ch - vh);
        if (ref.getScrollOffset() > maxOffset) {
            ref.scrollTo(maxOffset);
        }
    }, [terminalHeight, terminalWidth, tabIndex, timeframe, stats, exportNote, contentHeight, viewportHeight, layout.bodyMaxRows]);

    useEffect(() => {
        scrollRef.current?.scrollTo(0);
        setScrollOffset(0);
    }, [tabIndex, timeframe]);

    const activeTab: StatsTabId = TABS[tabIndex]?.id ?? 'overview';

    const scrollByClamped = useCallback((delta: number) => {
        const ref = scrollRef.current;
        if (!ref) return;
        const current = ref.getScrollOffset();
        const ch = ref.getContentHeight() || contentHeight;
        const measuredVh = ref.getViewportHeight() || viewportHeight;
        const vh = measuredVh > 0 ? Math.min(measuredVh, layout.bodyMaxRows) : layout.bodyMaxRows;
        const maxOffset = Math.max(0, ch - vh);
        const nextOffset = Math.max(0, Math.min(current + delta, maxOffset));
        ref.scrollTo(nextOffset);
    }, [contentHeight, viewportHeight, layout.bodyMaxRows]);

    const handleExport = useCallback(async () => {
        try {
            const exportedPath = await exportUsageSnapshot({
                exportedAt: new Date().toISOString(),
                timeframe,
                sessionId: activeSessionId,
                stats,
            });
            setExportNote(`Exported to ${formatHomePath(exportedPath)}`);
        } catch (err: any) {
            setExportNote(`Export failed: ${err?.message || String(err)}`);
        }
    }, [timeframe, activeSessionId, stats]);

    useInput((input, key) => {
        if (key.escape || input === 'q') {
            onClose();
            return;
        }
        if (key.leftArrow || (key.tab && key.shift)) {
            setTabIndex((prev) => (prev - 1 + TABS.length) % TABS.length);
            return;
        }
        if (key.rightArrow || key.tab) {
            setTabIndex((prev) => (prev + 1) % TABS.length);
            return;
        }
        if (key.upArrow) {
            scrollByClamped(-1);
            return;
        }
        if (key.downArrow) {
            scrollByClamped(1);
            return;
        }
        if (key.pageUp) {
            scrollByClamped(-Math.max(1, Math.floor(layout.bodyMaxRows / 2)));
            return;
        }
        if (key.pageDown) {
            scrollByClamped(Math.max(1, Math.floor(layout.bodyMaxRows / 2)));
            return;
        }
        if (input === '1' || input === '2' || input === '3' || input === '4' || input === '5') {
            const next = STATS_TIMEFRAMES[Number(input) - 1];
            if (next) {
                setExportNote(null);
                setTimeframe(next);
            }
            return;
        }
        if (input === 't') {
            setExportNote(null);
            setTimeframe((prev) => {
                const idx = STATS_TIMEFRAMES.indexOf(prev);
                return STATS_TIMEFRAMES[(idx + 1) % STATS_TIMEFRAMES.length]!;
            });
            return;
        }
        if (input === 'r') {
            setExportNote(null);
            setRefreshTick((t) => t + 1);
            return;
        }
        if (input === 'e' && !loading) {
            void handleExport();
        }
    });

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = contentHeight - scrollOffset > effectiveViewportHeight;
    const barWidth = isVeryNarrow ? 10 : isNarrow ? 14 : 20;
    const footerRight = `${canScrollUp ? '↑' : ''}${canScrollDown ? '↓' : ''}`;
    const footerMaxWidth = Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0));
    const footerHints = selectStatsFooterHints(footerMaxWidth);

    const subtitle = (
        <Box flexDirection="row" width="100%">
            <Text wrap="truncate-end">
                {STATS_TIMEFRAMES.map((tf, idx) => {
                    const active = tf === timeframe;
                    const label = isVeryNarrow ? TIMEFRAME_LABELS[tf] : `${idx + 1}:${TIMEFRAME_LABELS[tf]}`;
                    return (
                        <React.Fragment key={tf}>
                            {idx > 0 ? <Text color={COLORS.muted}>{'  '}</Text> : null}
                            <Text color={active ? COLORS.focus : COLORS.muted} bold={active} underline={active}>
                                {label}
                            </Text>
                        </React.Fragment>
                    );
                })}
            </Text>
        </Box>
    );

    return (
        <ViewFrame
            title={isVeryNarrow ? 'Stats' : 'Usage & Stats'}
            tabs={TABS}
            activeTabId={activeTab}
            tabHintKey="Tab"
            maxInlineTabs={5}
            subtitle={subtitle}
            footerHints={footerHints}
            footerRight={footerRight || undefined}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            maxBodyRowsCap={null}
            extraChromeRows={exportNote ? 1 : 0}
        >
            <Box flexDirection="column" width="100%">
                <Box flexDirection="column" overflow="hidden" height={layout.bodyMaxRows} width="100%">
                    <ScrollView
                        ref={scrollRef}
                        onScroll={setScrollOffset}
                        onContentHeightChange={setContentHeight}
                        onViewportSizeChange={(s) => setViewportHeight(s.height)}
                    >
                        {loading ? (
                            <Text color={COLORS.muted}>Loading usage stats…</Text>
                        ) : (
                            <>
                                {activeTab === 'overview' && (
                                    <OverviewTab
                                        stats={stats}
                                        barWidth={barWidth}
                                        maxLineWidth={maxLineWidth}
                                        isNarrow={isNarrow}
                                    />
                                )}
                                {activeTab === 'models' && (
                                    <ModelsTab
                                        stats={stats}
                                        barWidth={barWidth}
                                        maxLineWidth={maxLineWidth}
                                        isNarrow={isNarrow}
                                    />
                                )}
                                {activeTab === 'sources' && (
                                    <SourcesTab
                                        stats={stats}
                                        barWidth={barWidth}
                                        maxLineWidth={maxLineWidth}
                                        isNarrow={isNarrow}
                                    />
                                )}
                                {activeTab === 'projects' && (
                                    <ProjectsTab
                                        stats={stats}
                                        barWidth={barWidth}
                                        maxLineWidth={maxLineWidth}
                                        isNarrow={isNarrow}
                                    />
                                )}
                                {activeTab === 'tools' && (
                                    <ToolsTab
                                        stats={stats}
                                        barWidth={barWidth}
                                        maxLineWidth={maxLineWidth}
                                    />
                                )}
                            </>
                        )}
                    </ScrollView>
                </Box>

                {exportNote && (
                    <Box width="100%">
                        <Text color={COLORS.plan} wrap="truncate-end">{clipText(exportNote, layout.innerWidth)}</Text>
                    </Box>
                )}
            </Box>
        </ViewFrame>
    );
}

function OverviewTab({
    stats,
    barWidth,
    maxLineWidth,
    isNarrow,
}: {
    stats: AggregatedStats;
    barWidth: number;
    maxLineWidth: number;
    isNarrow: boolean;
}) {
    const { totals, byModel, bySource, daily, tools } = stats;

    if (totals.requests === 0 && tools.totalCalls === 0) {
        return <Text color={COLORS.muted} wrap="truncate-end">No usage events recorded for this timeframe yet.</Text>;
    }

    const pricedText = totals.requests === totals.unpricedRequests && totals.requests > 0
        ? 'unpriced'
        : formatCost(totals.costUsd);
    const unpricedNote = totals.unpricedRequests > 0 && totals.unpricedRequests < totals.requests
        ? ` (+${totals.unpricedRequests} unpriced)`
        : '';

    const useCost = totals.costUsd > 0;

    const maxModelMetric = Math.max(
        ...byModel.map((m) => (useCost ? m.costUsd : m.totalTokens)),
        0,
    ) || 1;
    const maxDaily = Math.max(
        ...daily.map((d) => (useCost ? d.costUsd : d.totalTokens)),
        0,
    );
    const heatmapLayout = getHeatmapLayout(daily, maxLineWidth);
    const heatmapRange = daily.length > 0
        ? { start: daily[0]!.date, end: daily[daily.length - 1]!.date }
        : undefined;

    return (
        <Box flexDirection="column" width="100%">
            <Text bold wrap="truncate-end">Summary</Text>
            <Text wrap="truncate-end">
                <Text color={COLORS.muted}>  Spend: </Text>
                <Text bold color={COLORS.meta}>{pricedText}</Text>
                {unpricedNote && <Text color={COLORS.muted}>{unpricedNote}</Text>}
                {totals.cacheSavingsUsd > 0 && (
                    <Text color={COLORS.muted}> · Cache saved {formatCost(totals.cacheSavingsUsd)}</Text>
                )}
            </Text>
            <Text wrap="truncate-end">
                <Text color={COLORS.muted}>  Tokens: </Text>
                <Text>↑ {formatTokenCount(totals.tokensIn)}</Text>
                <Text color={COLORS.muted}> (C: {formatTokenCount(totals.tokensCacheRead)}</Text>
                {totals.tokensCacheWrite > 0 && (
                    <Text color={COLORS.muted}> / W: {formatTokenCount(totals.tokensCacheWrite)}</Text>
                )}
                <Text color={COLORS.muted}>)</Text>
                <Text> ↓ {formatTokenCount(totals.tokensOut)}</Text>
                {totals.tokensReasoning > 0 && !isNarrow && (
                    <Text color={COLORS.muted}> (R: {formatTokenCount(totals.tokensReasoning)})</Text>
                )}
                <Text color={COLORS.muted}> · Hit {formatPct(totals.cacheHitRate)}</Text>
            </Text>
            <Text wrap="truncate-end">
                <Text color={COLORS.muted}>  Activity: </Text>
                <Text>{totals.requests} reqs</Text>
                <Text color={COLORS.muted}> · {totals.sessions} sess · {totals.activeDays}d · {tools.totalCalls} tools</Text>
            </Text>
            <Text wrap="truncate-end">
                <Text color={COLORS.muted}>  Perf: </Text>
                <Text>avg {formatMs(totals.avgDurationMs)}</Text>
                <Text color={COLORS.muted}> · TTFT {formatMs(totals.avgTtftMs)}</Text>
                {totals.avgTokPerSec !== undefined && (
                    <Text color={COLORS.muted}> · {totals.avgTokPerSec.toFixed(1)} tok/s</Text>
                )}
            </Text>

            {daily.length > 0 && (
                <Box marginTop={1} width="100%">
                    <UsageHeatmap
                        daily={daily}
                        useCost={useCost}
                        maxMetric={maxDaily}
                        weeks={heatmapLayout.weeks}
                        cellWidth={heatmapLayout.cellWidth}
                        range={heatmapRange}
                        compact={isNarrow}
                    />
                </Box>
            )}

            {byModel.length > 0 && (() => {
                const topModels = byModel.slice(0, 5);
                const inlineBarWidth = Math.min(14, barWidth);
                const modelLabelWidth = Math.min(
                    isNarrow ? 18 : 28,
                    Math.max(8, ...topModels.map((m) => m.model.length)),
                );
                return (
                    <Box flexDirection="column" marginTop={1} width="100%">
                        <Text bold wrap="truncate-end">Top Models</Text>
                        {topModels.map((row) => {
                            const metric = useCost ? row.costUsd : row.totalTokens;
                            const label = padLabel(row.model, modelLabelWidth);
                            const costLabel =
                                row.unpricedRequests === row.requests
                                    ? '—'
                                    : formatCost(row.costUsd, { compact: true });
                            const suffix = ` ${costLabel} · ${formatTokenCount(row.totalTokens)} (${row.requests}r)`;
                            const suffixBudget = Math.max(0, maxLineWidth - 2 - label.length - 1 - inlineBarWidth);
                            return (
                                <Text key={row.key} wrap="truncate-end">
                                    <Text>{`  ${label} `}</Text>
                                    <ProgressBar ratio={metric / maxModelMetric} width={inlineBarWidth} />
                                    <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                                </Text>
                            );
                        })}
                    </Box>
                );
            })()}

            {bySource.length > 0 && (() => {
                const sourceLabelWidth = Math.max(8, ...bySource.map((s) => (SOURCE_LABELS[s.source] ?? s.source).length));
                return (
                    <Box flexDirection="column" marginTop={1} width="100%">
                        <Text bold wrap="truncate-end">By Source</Text>
                        {bySource.map((row) => {
                            const label = padLabel(SOURCE_LABELS[row.source] ?? row.source, sourceLabelWidth);
                            const share = useCost ? row.shareOfCost : row.shareOfTokens;
                            const costLabel =
                                row.unpricedRequests === row.requests
                                    ? '—'
                                    : formatCost(row.costUsd, { compact: true });
                            const suffix = `  ${costLabel} · ${formatTokenCount(row.totalTokens)} (${formatPct(share)})`;
                            const suffixBudget = Math.max(0, maxLineWidth - 2 - label.length);
                            return (
                                <Text key={row.source} wrap="truncate-end">
                                    <Text>{`  ${label}`}</Text>
                                    <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                                </Text>
                            );
                        })}
                    </Box>
                );
            })()}
        </Box>
    );
}

function ModelsTab({
    stats,
    barWidth,
    maxLineWidth,
    isNarrow,
}: {
    stats: AggregatedStats;
    barWidth: number;
    maxLineWidth: number;
    isNarrow: boolean;
}) {
    if (stats.byModel.length === 0) {
        return <Text color={COLORS.muted} wrap="truncate-end">No model requests recorded for this timeframe.</Text>;
    }

    const useCost = stats.totals.costUsd > 0;
    const maxMetric = Math.max(...stats.byModel.map((m) => (useCost ? m.costUsd : m.totalTokens)), 0) || 1;
    const maxProvMetric = Math.max(...stats.byProvider.map((p) => (useCost ? p.costUsd : p.totalTokens)), 0) || 1;

    return (
        <Box flexDirection="column" width="100%">
            <Text bold wrap="truncate-end">Models ({stats.byModel.length})</Text>
            {stats.byModel.map((row) => {
                const metric = useCost ? row.costUsd : row.totalTokens;
                const costStr = row.unpricedRequests === row.requests ? 'unpriced' : formatCost(row.costUsd, { compact: true });
                const speedStr = row.avgTokPerSec !== undefined && !isNarrow ? ` · ${row.avgTokPerSec.toFixed(0)} tok/s` : '';
                const head = `  ${row.model} [${row.provider}]`;
                const cachePart =
                    row.tokensCacheWrite > 0
                        ? `C:${formatTokenCount(row.tokensCacheRead)} W:${formatTokenCount(row.tokensCacheWrite)}`
                        : `C:${formatTokenCount(row.tokensCacheRead)}`;
                const suffix = ` ${costStr} · ↑${formatTokenCount(row.tokensIn)} ${cachePart} ↓${formatTokenCount(row.tokensOut)} · ${row.requests}r${speedStr}`;
                const suffixBudget = Math.max(0, maxLineWidth - 4 - barWidth);
                return (
                    <Box key={row.key} flexDirection="column" marginBottom={1} width="100%">
                        <Text bold wrap="truncate-end">{clipText(head, maxLineWidth)}</Text>
                        <Text wrap="truncate-end">
                            <Text>{'    '}</Text>
                            <ProgressBar ratio={metric / maxMetric} width={barWidth} />
                            <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                        </Text>
                    </Box>
                );
            })}

            <Text bold wrap="truncate-end">Providers ({stats.byProvider.length})</Text>
            {(() => {
                const inlineBarWidth = Math.min(14, barWidth);
                const provLabelWidth = Math.min(16, Math.max(8, ...stats.byProvider.map((p) => p.provider.length)));
                return stats.byProvider.map((prov) => {
                    const metric = useCost ? prov.costUsd : prov.totalTokens;
                    const label = padLabel(prov.provider, provLabelWidth);
                    const costStr = prov.unpricedRequests === prov.requests ? 'unpriced' : formatCost(prov.costUsd, { compact: true });
                    const suffix = ` ${costStr} · ${formatTokenCount(prov.totalTokens)} (${prov.requests}r)`;
                    const suffixBudget = Math.max(0, maxLineWidth - 2 - label.length - 1 - inlineBarWidth);
                    return (
                        <Text key={prov.provider} wrap="truncate-end">
                            <Text>{`  ${label} `}</Text>
                            <ProgressBar ratio={metric / maxProvMetric} width={inlineBarWidth} />
                            <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                        </Text>
                    );
                });
            })()}
        </Box>
    );
}

function SourcesTab({
    stats,
    barWidth,
    maxLineWidth,
    isNarrow,
}: {
    stats: AggregatedStats;
    barWidth: number;
    maxLineWidth: number;
    isNarrow: boolean;
}) {
    if (stats.bySource.length === 0) {
        return <Text color={COLORS.muted} wrap="truncate-end">No LLM source activity recorded for this timeframe.</Text>;
    }

    const useCost = stats.totals.costUsd > 0;
    const maxShare = Math.max(
        ...stats.bySource.map((s) => (useCost ? s.shareOfCost : s.shareOfTokens)),
        0,
    ) || 1;

    return (
        <Box flexDirection="column" width="100%">
            <Text bold wrap="truncate-end">Spend & Tokens by Source</Text>
            {stats.bySource.map((row) => {
                const share = useCost ? row.shareOfCost : row.shareOfTokens;
                const label = SOURCE_LABELS[row.source] ?? row.source;
                const head = `  ${label} (${formatPct(share)})`;
                const costStr = row.unpricedRequests === row.requests ? 'unpriced' : formatCost(row.costUsd, { compact: true });
                const cachePart =
                    row.tokensCacheWrite > 0
                        ? `C:${formatTokenCount(row.tokensCacheRead)} W:${formatTokenCount(row.tokensCacheWrite)}`
                        : `C:${formatTokenCount(row.tokensCacheRead)}`;
                const suffix = ` ${costStr} · ${formatTokenCount(row.totalTokens)} tok${!isNarrow ? ` (↑${formatTokenCount(row.tokensIn)} ${cachePart} ↓${formatTokenCount(row.tokensOut)})` : ''} · ${row.requests}r`;
                const suffixBudget = Math.max(0, maxLineWidth - 4 - barWidth);
                return (
                    <Box key={row.source} flexDirection="column" marginBottom={1} width="100%">
                        <Text bold wrap="truncate-end">{clipText(head, maxLineWidth)}</Text>
                        <Text wrap="truncate-end">
                            <Text>{'    '}</Text>
                            <ProgressBar ratio={share / maxShare} width={barWidth} />
                            <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                        </Text>
                    </Box>
                );
            })}
        </Box>
    );
}

function ProjectsTab({
    stats,
    barWidth,
    maxLineWidth,
    isNarrow,
}: {
    stats: AggregatedStats;
    barWidth: number;
    maxLineWidth: number;
    isNarrow: boolean;
}) {
    if (stats.byProject.length === 0) {
        return <Text color={COLORS.muted} wrap="truncate-end">No project usage recorded for this timeframe.</Text>;
    }

    const useCost = stats.totals.costUsd > 0;
    const maxMetric = Math.max(...stats.byProject.map((p) => (useCost ? p.costUsd : p.totalTokens)), 0) || 1;

    return (
        <Box flexDirection="column" width="100%">
            <Text bold wrap="truncate-end">Projects ({stats.byProject.length})</Text>
            {stats.byProject.map((row) => {
                const metric = useCost ? row.costUsd : row.totalTokens;
                const pathDisplay = row.projectPath === '(unknown)' ? '' : formatHomePath(row.projectPath);
                const head = `  ${row.projectName}${!isNarrow && pathDisplay ? ` · ${pathDisplay}` : ''}`;
                const costStr = row.unpricedRequests === row.requests ? 'unpriced' : formatCost(row.costUsd, { compact: true });
                const suffix = ` ${costStr} · ${formatTokenCount(row.totalTokens)} · ${row.sessions} sess · ${row.requests}r`;
                const suffixBudget = Math.max(0, maxLineWidth - 4 - barWidth);
                return (
                    <Box key={row.projectPath} flexDirection="column" marginBottom={1} width="100%">
                        <Text bold wrap="truncate-end">{clipText(head, maxLineWidth)}</Text>
                        <Text wrap="truncate-end">
                            <Text>{'    '}</Text>
                            <ProgressBar ratio={metric / maxMetric} width={barWidth} />
                            <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                        </Text>
                    </Box>
                );
            })}
        </Box>
    );
}

function ToolsTab({
    stats,
    barWidth,
    maxLineWidth,
}: {
    stats: AggregatedStats;
    barWidth: number;
    maxLineWidth: number;
}) {
    const { tools } = stats;
    if (tools.totalCalls === 0) {
        return <Text color={COLORS.muted} wrap="truncate-end">No tool calls recorded for this timeframe.</Text>;
    }

    const maxCalls = Math.max(...tools.byTool.map((t) => t.calls), 1);

    return (
        <Box flexDirection="column" width="100%">
            <Text bold wrap="truncate-end">Tool Executions</Text>
            <Text wrap="truncate-end">
                <Text color={COLORS.muted}>  Total: </Text>
                <Text bold>{tools.totalCalls}</Text>
                <Text color={COLORS.plan}> · ✓ {tools.successCalls}</Text>
                <Text color={COLORS.danger}> · ✗ {tools.errorCalls}</Text>
                <Text color={COLORS.muted}> · ⊘ {tools.deniedCalls}</Text>
                <Text color={COLORS.muted}> · avg {formatMs(tools.avgDurationMs)}</Text>
            </Text>

            <Box flexDirection="column" marginTop={1} width="100%">
                <Text bold wrap="truncate-end">Top Tools</Text>
                {(() => {
                    const topTools = tools.byTool.slice(0, 12);
                    const inlineBarWidth = Math.min(14, barWidth);
                    const maxLabelWidth = maxLineWidth < 56 ? 14 : 18;
                    const toolLabelWidth = Math.min(
                        maxLabelWidth,
                        Math.max(8, ...topTools.map((t) => t.toolName.length)),
                    );
                    return topTools.map((row) => {
                        const label = padLabel(row.toolName, toolLabelWidth);
                        const issues = row.errorCalls + row.deniedCalls;
                        const errPart = issues > 0 ? ` · err/den ${issues}` : '';
                        const suffix = ` ${row.calls}x · avg ${formatMs(row.avgDurationMs)}${errPart}`;
                        const suffixBudget = Math.max(0, maxLineWidth - 2 - label.length - 1 - inlineBarWidth);
                        return (
                            <Text key={row.toolName} wrap="truncate-end">
                                <Text>{`  ${label} `}</Text>
                                <ProgressBar ratio={row.calls / maxCalls} width={inlineBarWidth} />
                                <Text color={COLORS.muted}>{clipText(suffix, suffixBudget)}</Text>
                            </Text>
                        );
                    });
                })()}
            </Box>

            <Box flexDirection="column" marginTop={1} width="100%">
                <Text bold wrap="truncate-end">
                    Shell Classifier ({tools.classifier.total} guarded calls)
                </Text>
                {tools.classifier.total === 0 ? (
                    <Text color={COLORS.muted} wrap="truncate-end">  No guarded shell classifier events recorded.</Text>
                ) : (
                    <>
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText(
                                `  Tiers: static ${tools.classifier.tiers.static} · sys1 ${tools.classifier.tiers.system_one} · llm ${tools.classifier.tiers.llm} · skip ${tools.classifier.tiers['skip-permission']}`,
                                maxLineWidth,
                            )}
                        </Text>
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {clipText(
                                `  Verdicts: allow ${tools.classifier.actions.allow} · confirm ${tools.classifier.actions.confirm} · deny ${tools.classifier.actions.deny}`,
                                maxLineWidth,
                            )}
                        </Text>
                        {tools.classifier.topCategories.length > 0 && (
                            <Text color={COLORS.muted} wrap="truncate-end">
                                {clipText(
                                    `  Categories: ${tools.classifier.topCategories
                                        .slice(0, 4)
                                        .map((c) => `${c.category}:${c.count}`)
                                        .join(' · ')}`,
                                    maxLineWidth,
                                )}
                            </Text>
                        )}
                    </>
                )}
            </Box>
        </Box>
    );
}
