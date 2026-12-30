import React, { useMemo, useSyncExternalStore } from 'react';
import { Box, Text } from 'ink';
import chalk from 'chalk';
import { ASCII_ART_VARIANTS } from '../../constants/asciiArtVariants.js';
import { COLORS, getActiveTheme, isAnsi16Color, themeStore } from '../../constants/theme.js';

/** Real tilted croissant motif from `asciiArtVariants.ts` (`warmDiagonalCompact`, 20x12 pixels -> 20x6 cells). */
const TILTED_CROISSANT_PIXELS: readonly string[] = ASCII_ART_VARIANTS.warmDiagonalCompact.pixels;
export const CROISSANT_MOTIF_WIDTH = TILTED_CROISSANT_PIXELS[0]?.length ?? 20;
export const CROISSANT_MOTIF_HEIGHT = Math.ceil(TILTED_CROISSANT_PIXELS.length / 2);

/** Wide, airy brick-staggered wallpaper grid spacing (cols x rows). */
export const CROISSANT_GRID_STEP_X = 40;
export const CROISSANT_GRID_STEP_Y = 12;
export const CROISSANT_GRID_STAGGER_X = 20;

/** Minimum side-wing width so tiny 1-5 col edge slivers aren't drawn beside near-full-width cards. */
export const BACKDROP_MIN_SIDE_WING_WIDTH = 6;

/** Softly recessed dark palette (~14% blend of `DARK_CROISSANT_PALETTE` onto dark ground). */
const DARK_BACKDROP_PALETTE: Readonly<Record<string, string>> = {
    '1': '#1B1510',
    '2': '#221810',
    '3': '#291B10',
    '4': '#2F1F11',
    '5': '#332312',
    '6': '#382917',
    '7': '#3C2F1E',
    '8': '#413628',
};

/** Softly recessed warm-parchment palette for light terminals. */
const LIGHT_BACKDROP_PALETTE: Readonly<Record<string, string>> = {
    '1': '#DED6CC',
    '2': '#E2D9CE',
    '3': '#E6DDD1',
    '4': '#EAE1D5',
    '5': '#EDE4D9',
    '6': '#F0E8DE',
    '7': '#F3ECE3',
    '8': '#F6F0E8',
};

interface BackdropCell {
    /** Never emits `█` (U+2588) so backdrop cells never collide with SearchBar's cursor glyph. */
    glyph: '▀' | '▄' | '▓';
    fg: string | undefined;
    bg: string | undefined;
}

/**
 * Builds a single continuous `(width x height)` wallpaper grid of tilted
 * croissants laid out in a uniform brick-staggered grid pattern.
 */
export function buildCroissantGrid(
    width: number,
    height: number,
    palette: Readonly<Record<string, string>> | null,
): Array<Array<BackdropCell | null>> {
    if (width <= 0 || height <= 0) return [];
    const grid: Array<Array<BackdropCell | null>> = Array.from(
        { length: height },
        () => Array<BackdropCell | null>(width).fill(null),
    );

    const originX = 2;
    let rowIdx = 0;
    for (let gy = 0; gy < height; gy += CROISSANT_GRID_STEP_Y) {
        const stagger = rowIdx % 2 === 1 ? CROISSANT_GRID_STAGGER_X : 0;
        const startX = originX + stagger - CROISSANT_GRID_STEP_X;
        for (let gx = startX; gx < width; gx += CROISSANT_GRID_STEP_X) {
            for (let py = 0; py < TILTED_CROISSANT_PIXELS.length; py += 2) {
                const r = gy + (py >> 1);
                if (r < 0 || r >= height) continue;
                const row = grid[r]!;
                const topRow = TILTED_CROISSANT_PIXELS[py] ?? '';
                const botRow = TILTED_CROISSANT_PIXELS[py + 1] ?? '';

                for (let x = 0; x < CROISSANT_MOTIF_WIDTH; x++) {
                    const c = gx + x;
                    if (c < 0 || c >= width) continue;
                    const t = topRow[x] ?? '.';
                    const b = botRow[x] ?? '.';
                    const hasT = t !== '.' && t !== ' ';
                    const hasB = b !== '.' && b !== ' ';
                    if (!hasT && !hasB) continue;

                    if (!palette) {
                        // ANSI-16 fallback: foreground-only glyphs, never colored background cells or `█`.
                        const glyph: '▀' | '▄' | '▓' = hasT && hasB ? '▓' : hasT ? '▀' : '▄';
                        row[c] = { glyph, fg: undefined, bg: undefined };
                        continue;
                    }

                    const fgTop = hasT ? palette[t] : undefined;
                    const fgBot = hasB ? palette[b] : undefined;
                    if (fgTop && !fgBot) {
                        row[c] = { glyph: '▀', fg: fgTop, bg: undefined };
                    } else if (!fgTop && fgBot) {
                        row[c] = { glyph: '▄', fg: fgBot, bg: undefined };
                    } else if (fgTop && fgBot) {
                        // Always use `▀` with fg+bg (even when fgTop === fgBot) so `█` is never emitted.
                        row[c] = { glyph: '▀', fg: fgTop, bg: fgBot };
                    }
                }
            }
        }
        rowIdx += 1;
    }

    return grid;
}

function styleRun(text: string, fg: string | undefined, bg: string | undefined): string {
    if (!fg && !bg) return text;
    if (fg && bg) return chalk.hex(fg).bgHex(bg)(text);
    if (fg) return chalk.hex(fg)(text);
    return chalk.bgHex(bg!)(text);
}

/**
 * Slices a rectangular region from the full-screen croissant grid into a
 * single run-length-batched ANSI string (trimmed per line so empty spaces add
 * zero escape-code overhead).
 */
function renderGridSlice(
    grid: readonly (readonly (BackdropCell | null)[])[],
    colStart: number,
    colEnd: number,
    rowStart: number,
    rowEnd: number,
): string {
    if (colEnd <= colStart || rowEnd <= rowStart) return '';
    const lines: string[] = [];
    let hasAnyGlyph = false;

    for (let r = rowStart; r < rowEnd; r++) {
        const row = grid[r];
        if (!row) {
            lines.push('');
            continue;
        }
        let lastNonEmpty = colStart - 1;
        for (let c = Math.min(colEnd, row.length) - 1; c >= colStart; c--) {
            if (row[c] !== null) {
                lastNonEmpty = c;
                break;
            }
        }
        if (lastNonEmpty < colStart) {
            lines.push('');
            continue;
        }
        hasAnyGlyph = true;

        let line = '';
        let runText = '';
        let runFg: string | undefined;
        let runBg: string | undefined;

        const flush = () => {
            if (runText.length > 0) {
                line += styleRun(runText, runFg, runBg);
                runText = '';
            }
        };

        for (let c = colStart; c <= lastNonEmpty; c++) {
            const cell = row[c] ?? null;
            const ch = cell ? cell.glyph : ' ';
            const fg = cell ? cell.fg : undefined;
            const bg = cell ? cell.bg : undefined;
            if (fg === runFg && bg === runBg) {
                runText += ch;
            } else {
                flush();
                runFg = fg;
                runBg = bg;
                runText = ch;
            }
        }
        flush();
        lines.push(line);
    }

    return hasAnyGlyph ? lines.join('\n') : '';
}

const BackdropAbsolutePane = React.memo(function BackdropAbsolutePane({
    text,
    width,
    ansi16,
    borderColor,
}: {
    text: string;
    width: number;
    ansi16: boolean;
    borderColor: string;
}) {
    if (!text) return null;
    return (
        <Box position="absolute" flexDirection="column" width={width}>
            {ansi16 ? (
                <Text color={borderColor} dimColor>{text}</Text>
            ) : (
                <Text>{text}</Text>
            )}
        </Box>
    );
});

const BackdropBottomAnchoredPane = React.memo(function BackdropBottomAnchoredPane({
    text,
    width,
    height,
    ansi16,
    borderColor,
}: {
    text: string;
    width: number;
    height: number;
    ansi16: boolean;
    borderColor: string;
}) {
    if (!text) return null;
    return (
        <Box flexShrink={0} flexDirection="column" width={width} height={height}>
            {ansi16 ? (
                <Text color={borderColor} dimColor>{text}</Text>
            ) : (
                <Text>{text}</Text>
            )}
        </Box>
    );
});

interface BackdropSlices {
    left: string;
    right: string;
    top: string;
    bottom: string;
}

const SLICE_CACHE_MAX = 32;
const sliceCache = new Map<string, BackdropSlices>();

function getCachedBackdropSlices(
    canvasWidth: number,
    canvasHeight: number,
    cardWidth: number,
    leftW: number,
    showLeft: boolean,
    showRight: boolean,
    centerBandRows: number,
    botStartRow: number,
    palette: Readonly<Record<string, string>> | null,
    cacheKey: string,
): BackdropSlices {
    const key = `${canvasWidth}x${canvasHeight}:${cardWidth}:${cacheKey}:${chalk.level}`;
    const cached = sliceCache.get(key);
    if (cached) return cached;

    const grid = buildCroissantGrid(canvasWidth, canvasHeight, palette);
    const slices: BackdropSlices = {
        left: showLeft ? renderGridSlice(grid, 0, leftW, 0, canvasHeight) : '',
        right: showRight ? renderGridSlice(grid, leftW + cardWidth, canvasWidth, 0, canvasHeight) : '',
        top: renderGridSlice(grid, leftW, leftW + cardWidth, 0, centerBandRows),
        bottom: renderGridSlice(grid, leftW, leftW + cardWidth, botStartRow, canvasHeight),
    };
    if (sliceCache.size >= SLICE_CACHE_MAX) {
        const oldest = sliceCache.keys().next().value;
        if (oldest !== undefined) sliceCache.delete(oldest);
    }
    sliceCache.set(key, slices);
    return slices;
}

/**
 * Renders a continuous full-screen brick-staggered grid (`40×12`) of softly
 * dimmed `warmDiagonalCompact` croissants (`20×6` from `asciiArtVariants.ts`)
 * behind a centered `ViewFrame` card.
 *
 * Uses a single-pass 3-column layout: full-height left & right wings at exact
 * global coordinates, plus a center column whose top strip starts at row `0`
 * and whose bottom strip is bottom-anchored (`justifyContent="flex-end"`) so
 * all four regions share exact global `(col, row)` alignment with zero seam,
 * zero second-pass flash, and zero bleed-through inside the card.
 */
export function CroissantBackdrop({
    canvasWidth,
    canvasHeight,
    cardWidth,
    children,
}: {
    canvasWidth: number;
    canvasHeight: number;
    cardWidth: number;
    children: React.ReactNode;
}) {
    const themeSnapshot = useSyncExternalStore(
        themeStore.subscribe,
        themeStore.getSnapshot,
        themeStore.getSnapshot,
    );

    const ansi16 = isAnsi16Color();
    const themeMode = getActiveTheme();
    const palette = ansi16
        ? null
        : themeMode === 'light'
            ? LIGHT_BACKDROP_PALETTE
            : DARK_BACKDROP_PALETTE;

    const leftW = Math.max(0, Math.floor((canvasWidth - cardWidth) / 2));
    const rightW = Math.max(0, canvasWidth - cardWidth - leftW);
    const showLeft = leftW >= BACKDROP_MIN_SIDE_WING_WIDTH;
    const showRight = rightW >= BACKDROP_MIN_SIDE_WING_WIDTH;
    // Standalone ViewFrame is always >= 4 rows tall (borders + header + hairline), so top/bottom bands need at most half the remaining height.
    const centerBandRows = Math.min(canvasHeight, Math.max(1, Math.ceil((canvasHeight - 4) / 2) + 1));
    const botStartRow = canvasHeight - centerBandRows;

    const slices = useMemo(
        () => getCachedBackdropSlices(
            canvasWidth,
            canvasHeight,
            cardWidth,
            leftW,
            showLeft,
            showRight,
            centerBandRows,
            botStartRow,
            palette,
            themeSnapshot.cacheKey,
        ),
        [canvasWidth, canvasHeight, cardWidth, leftW, showLeft, showRight, centerBandRows, botStartRow, palette, themeSnapshot.cacheKey],
    );

    const borderColor = COLORS.border;

    return (
        <Box flexDirection="row" width={canvasWidth} height={canvasHeight}>
            {leftW > 0 ? (
                <Box width={leftW} height={canvasHeight} flexShrink={0} overflowY="hidden">
                    {showLeft ? (
                        <BackdropAbsolutePane text={slices.left} width={leftW} ansi16={ansi16} borderColor={borderColor} />
                    ) : null}
                </Box>
            ) : null}

            <Box flexDirection="column" width={cardWidth} height={canvasHeight} flexShrink={0}>
                {/* 1000 vs 1001 avoids Yoga's half-pixel .5 rounding drift on odd free-row counts. */}
                <Box flexGrow={1000} flexShrink={1} flexBasis={0} width={cardWidth} overflowY="hidden">
                    <BackdropAbsolutePane text={slices.top} width={cardWidth} ansi16={ansi16} borderColor={borderColor} />
                </Box>

                <Box flexShrink={0}>{children}</Box>

                <Box
                    flexDirection="column"
                    flexGrow={1001}
                    flexShrink={1}
                    flexBasis={0}
                    width={cardWidth}
                    overflowY="hidden"
                    justifyContent="flex-end"
                >
                    <BackdropBottomAnchoredPane
                        text={slices.bottom}
                        width={cardWidth}
                        height={centerBandRows}
                        ansi16={ansi16}
                        borderColor={borderColor}
                    />
                </Box>
            </Box>

            {rightW > 0 ? (
                <Box width={rightW} height={canvasHeight} flexShrink={0} overflowY="hidden">
                    {showRight ? (
                        <BackdropAbsolutePane text={slices.right} width={rightW} ansi16={ansi16} borderColor={borderColor} />
                    ) : null}
                </Box>
            ) : null}
        </Box>
    );
}
