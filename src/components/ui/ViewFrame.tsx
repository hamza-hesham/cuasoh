import React from 'react';
import { Box, Text } from 'ink';
import { COLORS } from '../../constants/theme.js';
import { CroissantBackdrop } from './CroissantBackdrop.js';

export const DEFAULT_VIEW_MAX_WIDTH = 96;
export const DEFAULT_VIEW_MAX_BODY_ROWS = 16;

export interface ViewTab {
    id: string;
    label: string;
}

export interface FooterHint {
    key: string;
    label: string;
    /** Highlight key in bold (defaults to true except arrow pairs like ↑↓ / ←→). */
    bold?: boolean | undefined;
}

export interface ViewSearchProps {
    query: string;
    placeholder?: string | undefined;
    countText?: string | undefined;
    /** Show the active block cursor (defaults to `query.length > 0`). */
    active?: boolean | undefined;
}

export interface ViewLayoutOptions {
    terminalWidth?: number | undefined;
    terminalHeight?: number | undefined;
    /** Render borderless at full container width (for inline embedding inside wizards). */
    embedded?: boolean | undefined;
    maxWidth?: number | undefined;
    maxBodyRows?: number | undefined;
    /** Cap standalone body rows (defaults to 16; pass `null` to fill terminal budget). */
    maxBodyRowsCap?: number | null | undefined;
    hasSubtitle?: boolean | undefined;
    hasSearch?: boolean | undefined;
    hasFooter?: boolean | undefined;
    bodyPaddingY?: number | undefined;
    extraChromeRows?: number | undefined;
}

export interface ViewFrameLayout {
    cardWidth: number;
    padX: number;
    innerWidth: number;
    bodyMaxRows: number;
}

export interface ViewFrameProps extends Omit<ViewLayoutOptions, 'hasSubtitle' | 'hasSearch' | 'hasFooter'> {
    title: string;
    titleColor?: string | undefined;
    /** Quiet text shown after the title (e.g. "(refreshing…)"). Included in tab-fit width math. */
    titleMeta?: string | undefined;
    /** Optional header tabs (inline when space allows, otherwise compact `<tabHintKey>: <label>`). */
    tabs?: readonly ViewTab[] | undefined;
    activeTabId?: string | undefined;
    tabHintKey?: string | undefined;
    maxInlineTabs?: number | undefined;
    /** Custom right-aligned header content (used when `tabs` is empty or omitted). */
    headerRight?: React.ReactNode | undefined;
    subtitle?: React.ReactNode | undefined;
    search?: ViewSearchProps | undefined;
    footerHints?: readonly FooterHint[] | undefined;
    footerRight?: string | undefined;
    borderColor?: string | undefined;
    /** Render dimmed croissant ASCII art in free space around standalone cards (default true). */
    backdrop?: boolean | undefined;
    children: React.ReactNode | ((layout: ViewFrameLayout) => React.ReactNode);
}

export function clipText(value: string, maxLength: number): string {
    if (maxLength <= 0) return '';
    if (value.length <= maxLength) return value;
    return maxLength === 1 ? '…' : value.slice(0, maxLength - 1) + '…';
}

export function computeViewLayout(options: ViewLayoutOptions = {}): ViewFrameLayout {
    const availCols = options.terminalWidth || 80;
    const availRows = options.terminalHeight || 24;
    const embedded = options.embedded ?? false;
    const cardWidth = embedded ? availCols : Math.min(availCols, options.maxWidth ?? DEFAULT_VIEW_MAX_WIDTH);
    const padX = embedded ? 0 : (cardWidth >= 52 ? 2 : 1);
    const innerWidth = Math.max(16, cardWidth - padX * 2);

    // Standalone borders (2) + header (1) + optional subtitle/search + top hairline (1) + optional footer+hairline (2).
    const chromeRows =
        (embedded ? 0 : 2) +
        1 +
        (options.hasSubtitle ? 1 : 0) +
        (options.hasSearch ? 1 : 0) +
        1 +
        ((options.hasFooter ?? true) ? 2 : 0) +
        (options.bodyPaddingY ?? 0) * 2 +
        (options.extraChromeRows ?? 0);

    const usableRows = Math.max(10, availRows - 1);
    const outerMarginRows = !embedded && availRows >= 28 ? 2 : 0;
    const maxRowsBudget = Math.max(3, usableRows - outerMarginRows - chromeRows);
    const cap = options.maxBodyRowsCap === undefined ? DEFAULT_VIEW_MAX_BODY_ROWS : options.maxBodyRowsCap;
    const bodyMaxRows = options.maxBodyRows !== undefined
        ? Math.max(3, options.maxBodyRows)
        : embedded || cap === null
            ? maxRowsBudget
            : Math.min(cap, maxRowsBudget);

    return { cardWidth, padX, innerWidth, bodyMaxRows };
}

function getRowKind(row: unknown): unknown {
    return row !== null && typeof row === 'object' && 'kind' in row
        ? (row as { kind?: unknown }).kind
        : undefined;
}

/**
 * Computes a centered [startRow, endRow) slice that keeps section headers above
 * the focused row and avoids leading spacers or orphan trailing headers/spacers.
 */
export function computeVisibleRowWindow(
    rows: readonly unknown[],
    selectedRowIndex: number,
    visibleRowCount: number,
): { startRow: number; endRow: number } {
    if (rows.length === 0 || visibleRowCount <= 0) return { startRow: 0, endRow: 0 };
    if (rows.length <= visibleRowCount) return { startRow: 0, endRow: rows.length };
    const safeSel = Math.max(0, Math.min(selectedRowIndex, rows.length - 1));
    let startRow = Math.max(0, Math.min(safeSel - Math.floor(visibleRowCount / 2), rows.length - visibleRowCount));

    if (safeSel > 0 && getRowKind(rows[safeSel - 1]) === 'header' && safeSel - 1 < startRow) {
        startRow = safeSel - 1;
    }
    if (startRow < safeSel && getRowKind(rows[startRow]) === 'spacer') {
        startRow += 1;
    }

    let endRow = Math.min(rows.length, startRow + visibleRowCount);
    while (endRow > startRow + 1) {
        const trailingKind = getRowKind(rows[endRow - 1]);
        if (trailingKind !== 'header' && trailingKind !== 'spacer') break;
        endRow -= 1;
    }

    return { startRow, endRow };
}

export function formatScrollPosition(
    selectedIndex: number,
    totalCount: number,
    canScrollUp: boolean,
    canScrollDown: boolean,
): string {
    if ((!canScrollUp && !canScrollDown) || totalCount <= 0) return '';
    return `${canScrollUp ? '↑' : ''}${canScrollDown ? '↓' : ''} ${selectedIndex + 1}/${totalCount}`;
}

export function fitFooterHints(items: readonly FooterHint[], maxWidth: number): FooterHint[] {
    const fitted: FooterHint[] = [];
    let used = 0;
    for (const item of items) {
        const sep = fitted.length > 0 ? 3 : 0; // ' · '
        const itemLen = item.key.length + 1 + item.label.length;
        if (fitted.length > 0 && used + sep + itemLen > maxWidth) break;
        fitted.push(item);
        used += sep + itemLen;
    }
    return fitted;
}

export function splitHighlightSegments(
    text: string,
    tokens: readonly string[],
): Array<{ text: string; match: boolean }> {
    const cleanTokens = tokens.map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (cleanTokens.length === 0 || text.length === 0) return [{ text, match: false }];

    const lower = text.toLowerCase();
    const mask = new Uint8Array(text.length);
    for (const token of cleanTokens) {
        for (let pos = lower.indexOf(token); pos !== -1; pos = lower.indexOf(token, pos + 1)) {
            mask.fill(1, pos, pos + token.length);
        }
    }

    const segments: Array<{ text: string; match: boolean }> = [];
    let start = 0;
    let current = mask[0] === 1;
    for (let i = 1; i < text.length; i++) {
        const next = mask[i] === 1;
        if (next !== current) {
            segments.push({ text: text.slice(start, i), match: current });
            start = i;
            current = next;
        }
    }
    segments.push({ text: text.slice(start), match: current });
    return segments;
}

export function HighlightedText({
    text,
    tokens,
    selected = false,
}: {
    text: string;
    tokens?: readonly string[] | undefined;
    selected?: boolean | undefined;
}) {
    const segments = tokens && tokens.length > 0 ? splitHighlightSegments(text, tokens) : [{ text, match: false }];
    return (
        <Text wrap="truncate-end">
            {segments.map((seg, i) => (
                <Text
                    key={i}
                    {...(selected || seg.match ? { color: COLORS.focus } : {})}
                    bold={selected || seg.match}
                    underline={seg.match}
                >
                    {seg.text}
                </Text>
            ))}
        </Text>
    );
}

function HeaderTabs({
    tabs,
    activeTabId,
    tabHintKey,
    maxInlineTabs,
    availableWidth,
}: {
    tabs: readonly ViewTab[];
    activeTabId: string | undefined;
    tabHintKey: string;
    maxInlineTabs: number;
    availableWidth: number;
}) {
    const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTabId));
    const activeTab = tabs[activeIndex];
    const inlineWidth = tabs.reduce((sum, t, i) => sum + t.label.length + (i > 0 ? 2 : 0), 0);

    if (tabs.length <= maxInlineTabs && availableWidth >= inlineWidth) {
        return (
            <Box flexDirection="row" flexShrink={0}>
                {tabs.map((tab, idx) => {
                    const active = tab.id === activeTab?.id;
                    return (
                        <React.Fragment key={tab.id}>
                            {idx > 0 ? <Text>{'  '}</Text> : null}
                            <Text color={active ? COLORS.focus : COLORS.muted} bold={active} underline={active}>
                                {tab.label}
                            </Text>
                        </React.Fragment>
                    );
                })}
            </Box>
        );
    }

    const isNonDefault = activeIndex > 0;
    return (
        <Box flexShrink={0}>
            <Text color={isNonDefault ? COLORS.focus : COLORS.muted} bold={isNonDefault}>
                {`${tabHintKey}: ${clipText(activeTab?.label ?? '', 14)}`}
            </Text>
        </Box>
    );
}

function SearchBar({ search, innerWidth }: { search: ViewSearchProps; innerWidth: number }) {
    const countText = search.countText ?? '';
    const maxLeftLen = Math.max(8, innerWidth - (countText ? 3 + countText.length : 2));
    const visibleQuery = search.query.length > maxLeftLen - 1
        ? `…${search.query.slice(-Math.max(1, maxLeftLen - 2))}`
        : search.query;
    const showCursor = search.active ?? search.query.length > 0;
    const isIdle = search.active === false && search.query.length === 0;

    return (
        <Box flexDirection="row" justifyContent="space-between" width="100%">
            <Box flexDirection="row" flexShrink={1}>
                <Text color={isIdle ? COLORS.muted : COLORS.focus} bold={!isIdle}>{'/'}</Text>
                <Text>{' '}</Text>
                {search.query.length > 0 ? (
                    <>
                        <Text>{visibleQuery}</Text>
                        {showCursor ? <Text color={COLORS.focus}>█</Text> : null}
                    </>
                ) : showCursor ? (
                    <Text color={COLORS.focus}>█</Text>
                ) : (
                    <Text color={COLORS.muted} wrap="truncate-end">
                        {clipText(search.placeholder ?? 'filter…', maxLeftLen)}
                    </Text>
                )}
            </Box>
            {countText ? (
                <Box flexShrink={0}>
                    <Text color={COLORS.muted}>{' '}{countText}</Text>
                </Box>
            ) : null}
        </Box>
    );
}

/**
 * Shared palette/overlay card shell for interactive TUI views: horizontal-only
 * borders, responsive centering (or borderless `embedded` mode), header with
 * inline/compact tabs, optional live search bar, hairlines, and fitted footer hints.
 */
export function ViewFrame({
    title,
    titleColor = COLORS.focus,
    titleMeta,
    tabs,
    activeTabId,
    tabHintKey = 'Tab',
    maxInlineTabs = 6,
    headerRight,
    subtitle,
    search,
    footerHints,
    footerRight,
    borderColor = COLORS.border,
    terminalWidth,
    terminalHeight,
    maxWidth,
    maxBodyRows,
    maxBodyRowsCap,
    bodyPaddingY = 0,
    extraChromeRows = 0,
    embedded = false,
    backdrop = true,
    children,
}: ViewFrameProps) {
    const hasFooter = footerHints !== undefined || Boolean(footerRight);
    const layout = computeViewLayout({
        terminalWidth,
        terminalHeight,
        embedded,
        maxWidth,
        maxBodyRows,
        maxBodyRowsCap,
        hasSubtitle: Boolean(subtitle),
        hasSearch: Boolean(search),
        hasFooter,
        bodyPaddingY,
        extraChromeRows,
    });

    const headerLeftLen = title.length + (titleMeta ? titleMeta.length + 1 : 0);
    const hairline = '─'.repeat(layout.innerWidth);
    const fittedFooter = footerHints
        ? fitFooterHints(footerHints, Math.max(10, layout.innerWidth - (footerRight ? footerRight.length + 2 : 0)))
        : [];
    const body = typeof children === 'function' ? children(layout) : children;

    const card = (
        <Box
            {...(embedded ? {} : { borderStyle: 'single' as const, borderColor })}
            borderLeft={false}
            borderRight={false}
            borderTop={!embedded}
            borderBottom={!embedded}
            flexDirection="column"
            width={embedded ? '100%' : layout.cardWidth}
            paddingX={layout.padX}
            paddingY={0}
        >
            <Box flexDirection="row" justifyContent="space-between" width="100%">
                <Box flexDirection="row" flexShrink={1}>
                    <Text bold color={titleColor}>{title}</Text>
                    {titleMeta ? <Text color={COLORS.muted}> {titleMeta}</Text> : null}
                </Box>
                {tabs && tabs.length > 0 ? (
                    <HeaderTabs
                        tabs={tabs}
                        activeTabId={activeTabId}
                        tabHintKey={tabHintKey}
                        maxInlineTabs={maxInlineTabs}
                        availableWidth={layout.innerWidth - headerLeftLen - 2}
                    />
                ) : headerRight ? (
                    <Box flexShrink={0}>{headerRight}</Box>
                ) : null}
            </Box>

            {subtitle}
            {search ? <SearchBar search={search} innerWidth={layout.innerWidth} /> : null}
            <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>

            <Box flexDirection="column" paddingY={bodyPaddingY}>{body}</Box>

            {hasFooter ? (
                <>
                    <Text color={COLORS.border} dimColor wrap="truncate-end">{hairline}</Text>
                    <Box flexDirection="row" justifyContent="space-between" width="100%">
                        <Text color={COLORS.muted} wrap="truncate-end">
                            {fittedFooter.map((item, idx) => (
                                <React.Fragment key={`${item.key}:${idx}`}>
                                    {idx > 0 ? ' · ' : ''}
                                    <Text bold={item.bold ?? (item.key !== '↑↓' && item.key !== '←→')}>{item.key}</Text>
                                    {' '}{item.label}
                                </React.Fragment>
                            ))}
                        </Text>
                        {footerRight ? <Text color={COLORS.muted}>{' '}{footerRight}</Text> : null}
                    </Box>
                </>
            ) : null}
        </Box>
    );

    if (embedded) return card;

    if (backdrop) {
        const canvasWidth = terminalWidth || 80;
        const canvasHeight = Math.max(1, (terminalHeight || 24) - 1);
        return (
            <CroissantBackdrop
                canvasWidth={canvasWidth}
                canvasHeight={canvasHeight}
                cardWidth={layout.cardWidth}
            >
                {card}
            </CroissantBackdrop>
        );
    }

    return (
        <Box flexDirection="column" width="100%" flexGrow={1} alignItems="center" justifyContent="center">
            {card}
        </Box>
    );
}
