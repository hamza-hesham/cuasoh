import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Text, useInput } from 'ink';
import { COLORS } from '../constants/theme.js';
import {
    getModelCatalogVersion,
    resolveModel,
    resolveModelCost,
    subscribeModelCatalog,
    type ModelCostSpec,
} from '../helpers/models.js';
import { toModelPreferenceKey } from '../helpers/modelSelection.js';
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    formatScrollPosition,
    HighlightedText,
    ViewFrame,
    type FooterHint,
    type ViewTab,
} from './ui/ViewFrame.js';
import { handleListNavKey, handleSearchEditKey, useListCursor } from '../hooks/useListCursor.js';

export interface Model {
    name: string;
    displayName?: string | undefined;
    provider?: string | undefined;
    providerDisplayName?: string | undefined;
    contextLength?: number | undefined;
}

export interface ModelSelectorProps {
    models: Model[];
    activeModel?: string | undefined;
    activeProvider?: string | undefined;
    pinnedModels?: readonly string[] | undefined;
    recentModels?: readonly string[] | undefined;
    onTogglePin?: ((model: Model) => void) | undefined;
    terminalHeight?: number;
    terminalWidth?: number;
    maxVisibleCount?: number;
    listPaddingY?: number;
    onSelect: (model: Model) => void;
    onCancel?: () => void;
    onRefresh?: (() => void) | undefined;
    isRefreshing?: boolean | undefined;
    title?: string;
    titleColor?: string;
    subtitle?: React.ReactNode;
    actionVerb?: string;
    /** Render borderless at full container width (for inline embedding inside wizards). */
    embedded?: boolean;
}

interface ModelMeta {
    ctxLabel: string;
    costLabel: string;
}

interface RowColWidths {
    ctx: number;
    cost: number;
    prov: number;
}

interface ModelRowItem {
    kind: 'model';
    key: string;
    model: Model;
    modelIndex: number;
    showProvider: boolean;
    isPinned: boolean;
}

type DisplayRow =
    | { kind: 'spacer'; id: string }
    | { kind: 'header'; id: string; label: string }
    | ModelRowItem;

interface ParsedSearchQuery {
    providerTokens: string[];
    textTokens: string[];
}

const ALL_PROVIDERS_SCOPE_ID = '__all__';

const getProviderKey = (m: Model): string | undefined =>
    (m.provider?.trim() || m.providerDisplayName?.trim()) || undefined;

const getProviderLabel = (m: Model): string | undefined =>
    (m.providerDisplayName?.trim() || m.provider?.trim()) || undefined;

const getModelKey = (m: Model): string => `${getProviderKey(m) ?? ''}\0${m.name}`;
const getPrefKey = (m: Model): string => toModelPreferenceKey(m.name, m.provider);

function isActiveModelItem(m: Model, activeModel?: string, activeProvider?: string): boolean {
    if (!activeModel || m.name !== activeModel) return false;
    return m.provider && activeProvider ? m.provider === activeProvider : true;
}

function formatCompactContext(n?: number): string {
    if (!n || !Number.isFinite(n) || n <= 0) return '';
    if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
    return n >= 1_000 ? `${Math.round(n / 1_000)}k` : `${n}`;
}

const formatDollarRate = (rate: number): string =>
    Number.isFinite(rate) && rate >= 0
        ? String(Number(rate.toFixed(rate < 0.01 ? 3 : rate < 10 ? 2 : 1)))
        : '';

function formatCompactCost(cost: ModelCostSpec | undefined): string {
    if (!cost) return '';
    if (cost.input === 0 && cost.output === 0) return 'free';
    return `$${formatDollarRate(cost.input)}/$${formatDollarRate(cost.output)}`;
}

function parseSearchQuery(query: string): ParsedSearchQuery {
    const providerTokens: string[] = [];
    const textTokens: string[] = [];
    for (const raw of query.trim().toLowerCase().split(/\s+/)) {
        if (!raw) continue;
        if (raw.startsWith('@')) {
            if (raw.length > 1) providerTokens.push(raw.slice(1));
        } else {
            textTokens.push(raw);
        }
    }
    return { providerTokens, textTokens };
}

function filterAndRankModels(models: readonly Model[], { providerTokens, textTokens }: ParsedSearchQuery): Model[] {
    if (providerTokens.length === 0 && textTokens.length === 0) return [...models];
    const fullText = textTokens.join(' ');
    const scored: Array<{ model: Model; score: number }> = [];

    for (const m of models) {
        const name = m.name.toLowerCase();
        const display = (m.displayName || m.name).toLowerCase();
        const prov = m.provider?.toLowerCase();
        const provDisplay = m.providerDisplayName?.toLowerCase();

        if (providerTokens.length > 0 && !providerTokens.every((t) => prov?.includes(t) || provDisplay?.includes(t))) {
            continue;
        }
        const terms = [name, display, prov, provDisplay, prov ? `${prov}/${name}` : undefined];
        if (textTokens.length > 0 && !textTokens.every((t) => terms.some((term) => term?.includes(t)))) {
            continue;
        }

        const score =
            textTokens.length === 0 ? 0
            : name === fullText || display === fullText ? 0
            : name.startsWith(fullText) || display.startsWith(fullText) ? 1
            : name.includes(fullText) || display.includes(fullText) ? 2
            : textTokens.every((t) => name.includes(t) || display.includes(t)) ? 3
            : 4;
        scored.push({ model: m, score });
    }
    return scored.sort((a, b) => a.score - b.score).map((entry) => entry.model);
}

const filterByScope = (list: readonly Model[], scopeId: string): Model[] =>
    scopeId === ALL_PROVIDERS_SCOPE_ID ? (list as Model[]) : list.filter((m) => getProviderKey(m) === scopeId);

function buildDisplayRows(
    models: readonly Model[],
    opts: {
        hasQuery: boolean;
        showAllMultiProvider: boolean;
        providerGroups: readonly ViewTab[];
        pinnedOrder: ReadonlyMap<string, number>;
        recentOrder: ReadonlyMap<string, number>;
        includeSectionGaps: boolean;
    },
): { displayRows: DisplayRow[]; orderedModels: Model[]; modelRowIndices: number[] } {
    const displayRows: DisplayRow[] = [];
    const orderedModels: Model[] = [];
    const modelRowIndices: number[] = [];
    if (models.length === 0) return { displayRows, orderedModels, modelRowIndices };

    const { hasQuery, showAllMultiProvider, providerGroups, pinnedOrder, recentOrder, includeSectionGaps } = opts;
    const isPinned = (m: Model) => pinnedOrder.has(getPrefKey(m));
    const byRank = (order: ReadonlyMap<string, number>) => (a: Model, b: Model) =>
        (order.get(getPrefKey(a)) ?? Number.MAX_SAFE_INTEGER) - (order.get(getPrefKey(b)) ?? Number.MAX_SAFE_INTEGER);

    const pushModel = (model: Model, showProvider: boolean) => {
        modelRowIndices.push(displayRows.length);
        displayRows.push({
            kind: 'model',
            key: getModelKey(model),
            model,
            modelIndex: orderedModels.length,
            showProvider,
            isPinned: isPinned(model),
        });
        orderedModels.push(model);
    };

    const pushSection = (id: string, label: string, items: readonly Model[], showProvider: boolean) => {
        if (items.length === 0) return;
        if (includeSectionGaps && displayRows.length > 0) displayRows.push({ kind: 'spacer', id: `sp:${id}` });
        displayRows.push({ kind: 'header', id, label });
        for (const m of items) pushModel(m, showProvider);
    };

    if (hasQuery) {
        for (const m of models) pushModel(m, showAllMultiProvider);
        return { displayRows, orderedModels, modelRowIndices };
    }

    const pinned = models.filter(isPinned).sort(byRank(pinnedOrder));

    if (showAllMultiProvider) {
        const recent = models.filter((m) => !isPinned(m) && recentOrder.has(getPrefKey(m))).sort(byRank(recentOrder));
        const featuredLabel =
            pinned.length > 0 && recent.length > 0 ? 'Pinned & recent'
            : pinned.length > 0 ? 'Pinned' : 'Recent';
        pushSection('__featured__', featuredLabel, [...pinned, ...recent], true);

        const byProvider = new Map<string, { label: string; items: Model[] }>(
            providerGroups.map((g) => [g.id, { label: g.label, items: [] }]),
        );
        for (const m of models) {
            if (isPinned(m) || recentOrder.has(getPrefKey(m))) continue;
            const pKey = getProviderKey(m) ?? '__other__';
            const bucket = byProvider.get(pKey) ?? { label: getProviderLabel(m) ?? pKey, items: [] };
            if (!byProvider.has(pKey)) byProvider.set(pKey, bucket);
            bucket.items.push(m);
        }
        for (const [pKey, group] of byProvider) pushSection(`provider:${pKey}`, group.label, group.items, false);
        return { displayRows, orderedModels, modelRowIndices };
    }

    if (pinned.length > 0 && pinned.length < models.length) {
        pushSection('__pinned__', 'Pinned', pinned, false);
        pushSection('__models__', 'Models', models.filter((m) => !isPinned(m)), false);
    } else {
        for (const m of models) pushModel(m, false);
    }
    return { displayRows, orderedModels, modelRowIndices };
}

function ModelRow({
    row,
    isSelected,
    isActive,
    meta,
    highlightTokens,
    innerWidth,
    colWidths,
}: {
    row: ModelRowItem;
    isSelected: boolean;
    isActive: boolean;
    meta: ModelMeta | undefined;
    highlightTokens: readonly string[];
    innerWidth: number;
    colWidths: RowColWidths;
}) {
    const { model: m, showProvider, isPinned } = row;
    const activeText = isActive ? ' ●' : '';
    const pinText = isPinned ? ' ★' : '';
    const rightWidth = colWidths.ctx + colWidths.cost + colWidths.prov;
    const maxNameLen = Math.max(8, innerWidth - (2 + activeText.length + pinText.length) - (rightWidth > 0 ? rightWidth + 1 : 0));
    const clippedName = clipText(m.displayName || m.name, maxNameLen);

    const rawProv = showProvider ? (getProviderLabel(m) ?? '') : '';
    const rightCols = [
        colWidths.ctx > 0 && { key: 'ctx', text: (meta?.ctxLabel ?? '').padStart(colWidths.ctx), highlight: isSelected },
        colWidths.cost > 0 && { key: 'cost', text: (meta?.costLabel ?? '').padStart(colWidths.cost), highlight: isSelected },
        colWidths.prov > 0 && { key: 'prov', text: clipText(rawProv, Math.max(1, colWidths.prov - 2)).padStart(colWidths.prov), highlight: false },
    ].filter((c): c is { key: string; text: string; highlight: boolean } => Boolean(c));

    return (
        <Box flexDirection="row" justifyContent="space-between" width="100%" flexShrink={0}>
            <Box flexDirection="row" flexShrink={1}>
                <Text color={isSelected ? COLORS.focus : COLORS.muted} bold={isSelected}>
                    {isSelected ? '› ' : '  '}
                </Text>
                <HighlightedText text={clippedName} tokens={highlightTokens} selected={isSelected} />
                {activeText ? <Text color={COLORS.plan}>{activeText}</Text> : null}
                {pinText ? <Text color={COLORS.focus}>{pinText}</Text> : null}
            </Box>
            {rightCols.length > 0 ? (
                <Box flexDirection="row" flexShrink={0}>
                    {rightCols.map((col) => (
                        <Text key={col.key} {...(col.highlight ? {} : { color: COLORS.muted })}>
                            {col.text}
                        </Text>
                    ))}
                </Box>
            ) : null}
        </Box>
    );
}

export function ModelSelector({
    models,
    activeModel,
    activeProvider,
    pinnedModels,
    recentModels,
    onTogglePin,
    terminalHeight,
    terminalWidth,
    maxVisibleCount,
    listPaddingY,
    onSelect,
    onCancel,
    onRefresh,
    isRefreshing = false,
    title = 'Select model',
    titleColor = COLORS.focus,
    subtitle,
    actionVerb = 'select',
    embedded = false,
}: ModelSelectorProps) {
    const catalogVersion = useSyncExternalStore(subscribeModelCatalog, getModelCatalogVersion, getModelCatalogVersion);

    const providerGroups = useMemo<ViewTab[]>(() => {
        const seen = new Map<string, string>();
        for (const m of models) {
            const key = getProviderKey(m);
            if (key && !seen.has(key)) seen.set(key, getProviderLabel(m) ?? key);
        }
        return [...seen].map(([id, label]) => ({ id, label }));
    }, [models]);

    const hasMultipleProviders = providerGroups.length > 1;
    const scopes = useMemo<ViewTab[]>(
        () => (hasMultipleProviders ? [{ id: ALL_PROVIDERS_SCOPE_ID, label: 'All' }, ...providerGroups] : []),
        [hasMultipleProviders, providerGroups],
    );

    const [query, setQuery] = useState('');
    const [selectedScopeId, setSelectedScopeId] = useState<string>(ALL_PROVIDERS_SCOPE_ID);

    const safeScopeIndex = Math.max(0, scopes.findIndex((s) => s.id === selectedScopeId));
    const activeScope = scopes[safeScopeIndex];
    const activeScopeId = activeScope?.id ?? ALL_PROVIDERS_SCOPE_ID;

    useEffect(() => {
        if (selectedScopeId !== ALL_PROVIDERS_SCOPE_ID && !scopes.some((s) => s.id === selectedScopeId)) {
            setSelectedScopeId(ALL_PROVIDERS_SCOPE_ID);
        }
    }, [scopes, selectedScopeId]);

    const pinnedOrder = useMemo(() => new Map((pinnedModels ?? []).map((k, i) => [k, i])), [pinnedModels]);
    const recentOrder = useMemo(() => new Map((recentModels ?? []).map((k, i) => [k, i])), [recentModels]);
    const parsedQuery = useMemo(() => parseSearchQuery(query), [query]);
    const hasQuery = query.trim().length > 0;

    const scopeTotalCount = useMemo(() => filterByScope(models, activeScopeId).length, [models, activeScopeId]);
    const searchMatchedModels = useMemo(() => filterAndRankModels(models, parsedQuery), [models, parsedQuery]);
    const scopedFilteredModels = useMemo(
        () => filterByScope(searchMatchedModels, activeScopeId),
        [searchMatchedModels, activeScopeId],
    );

    const includeSectionGaps = (terminalHeight || 24) >= 18 && (maxVisibleCount === undefined || maxVisibleCount >= 8);
    const { displayRows, orderedModels, modelRowIndices } = useMemo(
        () => buildDisplayRows(scopedFilteredModels, {
            hasQuery,
            showAllMultiProvider: hasMultipleProviders && activeScopeId === ALL_PROVIDERS_SCOPE_ID,
            providerGroups,
            pinnedOrder,
            recentOrder,
            includeSectionGaps,
        }),
        [scopedFilteredModels, hasQuery, hasMultipleProviders, activeScopeId, providerGroups, pinnedOrder, recentOrder, includeSectionGaps],
    );

    const cursor = useListCursor({
        items: orderedModels,
        getKey: getModelKey,
        isActive: (m) => isActiveModelItem(m, activeModel, activeProvider),
        followActive: !hasQuery,
    });

    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        embedded,
        hasSubtitle: Boolean(subtitle),
        hasSearch: true,
        hasFooter: true,
        bodyPaddingY: listPaddingY,
        maxBodyRows: maxVisibleCount,
    });

    const updateQuery = (next: string | ((prev: string) => string)) => {
        setQuery(next);
        cursor.reset();
    };

    const cycleScope = (delta: 1 | -1) => {
        if (scopes.length === 0) return;
        const nextScope = scopes[(safeScopeIndex + delta + scopes.length) % scopes.length]!;
        const nextList = filterByScope(searchMatchedModels, nextScope.id);
        const nextActive = !hasQuery ? nextList.find((m) => isActiveModelItem(m, activeModel, activeProvider)) : undefined;
        cursor.reset(nextActive ? getModelKey(nextActive) : null);
        setSelectedScopeId(nextScope.id);
    };

    useInput((input, key) => {
        const lower = input.toLowerCase();
        if (key.escape) {
            if (query.length > 0) updateQuery('');
            else onCancel?.();
            return;
        }
        if (key.return) {
            if (cursor.item) onSelect(cursor.item);
            return;
        }
        if (onRefresh && !isRefreshing && key.ctrl && lower === 'r') {
            onRefresh();
            return;
        }
        if (onTogglePin && cursor.item && key.ctrl && lower === 's') {
            cursor.anchorTo(getModelKey(cursor.item), cursor.index);
            onTogglePin(cursor.item);
            return;
        }
        if (hasMultipleProviders && (key.tab || key.leftArrow || key.rightArrow)) {
            cycleScope(key.leftArrow || (key.tab && key.shift) ? -1 : 1);
            return;
        }
        if (handleListNavKey(input, key, cursor, layout.bodyMaxRows - 2)) return;
        handleSearchEditKey(input, key, query, updateQuery);
    });

    const metaByKey = useMemo(() => {
        const map = new Map<string, ModelMeta>();
        for (const m of models) {
            const key = getModelKey(m);
            if (map.has(key)) continue;
            const ctx = m.contextLength ?? resolveModel(m.name).contextLength;
            const isOllama = m.provider?.toLowerCase() === 'ollama';
            map.set(key, {
                ctxLabel: formatCompactContext(ctx),
                costLabel: isOllama ? 'local' : formatCompactCost(resolveModelCost(m.name, m.provider)),
            });
        }
        return map;
    }, [models, catalogVersion]);

    const { startRow, endRow } = computeVisibleRowWindow(
        displayRows,
        modelRowIndices[cursor.index] ?? 0,
        layout.bodyMaxRows,
    );
    const visibleRows = displayRows.slice(startRow, endRow);

    let maxCtxLen = 0;
    let maxCostLen = 0;
    for (const m of orderedModels) {
        const meta = metaByKey.get(getModelKey(m));
        if (!meta) continue;
        if (meta.ctxLabel.length > maxCtxLen) maxCtxLen = meta.ctxLabel.length;
        if (meta.costLabel.length > maxCostLen) maxCostLen = meta.costLabel.length;
    }
    let maxProvLen = 0;
    for (const r of visibleRows) {
        if (r.kind === 'model' && r.showProvider) {
            const len = getProviderLabel(r.model)?.length ?? 0;
            if (len > maxProvLen) maxProvLen = len;
        }
    }
    const colWidths: RowColWidths = {
        ctx: maxCtxLen > 0 && layout.innerWidth >= 48 ? Math.max(4, maxCtxLen) : 0,
        cost: maxCostLen > 0 && layout.innerWidth >= 62 ? Math.min(13, Math.max(5, maxCostLen)) + 2 : 0,
        prov: maxProvLen > 0 && layout.innerWidth >= 42 ? Math.min(15, Math.max(8, maxProvLen)) + 2 : 0,
    };

    const isScoped = activeScopeId !== ALL_PROVIDERS_SCOPE_ID;
    const emptyFilterMessage = activeScope && isScoped
        ? (hasQuery ? `No models match "${query.trim()}" in ${activeScope.label}.` : `No models in ${activeScope.label}.`)
        : `No models match "${query.trim()}".`;

    const footerHints: FooterHint[] = [
        ...(orderedModels.length > 0 ? [{ key: '↑↓', label: 'move' }, { key: 'Enter', label: actionVerb }] : []),
        ...(hasMultipleProviders ? [{ key: 'Tab', label: 'scope' }] : []),
        ...(onTogglePin && orderedModels.length > 0 ? [{ key: 'Ctrl+S', label: 'star' }] : []),
        ...(onRefresh ? [{ key: 'Ctrl+R', label: 'refresh' }] : []),
        ...(query.length > 0 ? [{ key: 'Esc', label: 'clear' }] : onCancel ? [{ key: 'Esc', label: 'close' }] : []),
    ];

    return (
        <ViewFrame
            title={title}
            titleColor={titleColor}
            titleMeta={isRefreshing ? '(refreshing…)' : undefined}
            tabs={scopes}
            activeTabId={activeScopeId}
            subtitle={subtitle}
            search={{
                query,
                placeholder: 'filter models…',
                countText: hasQuery ? `${orderedModels.length}/${scopeTotalCount}` : `${orderedModels.length}`,
            }}
            footerHints={footerHints}
            footerRight={formatScrollPosition(cursor.index, orderedModels.length, startRow > 0, endRow < displayRows.length)}
            terminalWidth={terminalWidth}
            terminalHeight={terminalHeight}
            bodyPaddingY={listPaddingY ?? 0}
            maxBodyRows={maxVisibleCount}
            embedded={embedded}
        >
            {models.length === 0 ? (
                <Text color={COLORS.muted}>No models found.</Text>
            ) : orderedModels.length === 0 ? (
                <Text color={COLORS.muted}>{emptyFilterMessage}</Text>
            ) : (
                visibleRows.map((row) => {
                    if (row.kind === 'spacer') return <Text key={row.id}> </Text>;
                    if (row.kind === 'header') {
                        return (
                            <Box key={`hdr:${row.id}`} flexDirection="row" width="100%" flexShrink={0}>
                                <Text color={COLORS.muted}>{clipText(row.label, Math.max(4, layout.innerWidth))}</Text>
                            </Box>
                        );
                    }
                    return (
                        <ModelRow
                            key={`m:${row.key}:${row.modelIndex}`}
                            row={row}
                            isSelected={row.modelIndex === cursor.index}
                            isActive={isActiveModelItem(row.model, activeModel, activeProvider)}
                            meta={metaByKey.get(row.key)}
                            highlightTokens={parsedQuery.textTokens}
                            innerWidth={layout.innerWidth}
                            colWidths={colWidths}
                        />
                    );
                })
            )}
        </ViewFrame>
    );
}
