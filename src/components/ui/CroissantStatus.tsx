import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Text } from 'ink';
import { CROISSANT_PALETTE } from '../../constants/asciiArt.js';
import {
    COLORS,
    getActiveTheme,
    isAnsi16Color,
    themeStore,
    type BrandedStatusKind,
} from '../../constants/theme.js';

export type CroissantAnimationMode =
    | 'ready'
    | 'proofing'
    | 'folding'
    | 'baking'
    | 'tool'
    | 'retry'
    | 'aborted';

export interface CroissantCell {
    char: string;
    color: string;
    bold?: boolean;
    dimColor?: boolean;
}

export interface CroissantStatusProps {
    mode: CroissantAnimationMode;
    animated?: boolean;
    interval?: number;
}

export const CROISSANT_GLYPH_WIDTH = 6;

export const CROISSANT_FRAMES: Readonly<Record<CroissantAnimationMode, readonly string[]>> = {
    ready: ['⢴⡎⠿⠿⢱⡦'],
    proofing: [
        ' ⣠⣤⣤⣄ ',
        '⢀⣤⣶⣶⣤⡀',
        '⢠⡶⠲⠖⢶⡄',
        '⢠⡖⠿⠿⢲⡄',
        '⢴⡎⠿⠿⢱⡦',
        '⢴⡏⠿⠿⢹⡦',
        '⢴⡎⠿⠿⢱⡦',
        '⢠⡖⠿⠿⢲⡄',
    ],
    folding: [
        '⢠⣤⣤⣤⣤⡄',
        '⠰⣦⣤⣤⣴⠆',
        '⠠⣶⣲⣖⣶⠄',
        '⢠⡶⠹⠏⢶⡄',
        '⢴⡎⠿⠿⢱⡦',
        '⢴⡛⠽⠯⢛⡦',
        '⢴⡎⠿⠿⢱⡦',
        '⢠⡶⠹⠏⢶⡄',
    ],
    baking: [
        '⢴⡎⠿⠿⢱⡦',
        '⢴⡏⠿⠿⢹⡦',
        '⢴⡛⠽⠯⢛⡦',
        '⢴⡏⠽⠯⢹⡦',
        '⢴⡛⠽⠯⢛⡦',
        '⢴⡏⠿⠿⢹⡦',
    ],
    tool: [
        '⢴⡏⠿⠾⢹⡦',
        '⢴⡛⠽⠯⢛⡦',
        '⢴⡏⠷⠿⢹⡦',
        '⢴⡎⠿⠿⢱⡦',
    ],
    retry: [
        '⢴⡏⠿⠿⠰⡄',
        '⢴⡎⠿⠿⢱⡦',
        '⢠⠆⠿⠿⢹⡦',
        '⢴⡎⠿⠿⢱⡦',
    ],
    aborted: ['⢴⡏⠃⠘⢹⡦'],
};

export const CROISSANT_INTERVALS: Readonly<Record<CroissantAnimationMode, number>> = {
    ready: 0,
    proofing: 160,
    folding: 150,
    baking: 140,
    tool: 115,
    retry: 170,
    aborted: 0,
};

function getBasePalette(mode: CroissantAnimationMode): readonly string[] {
    const isLight = getActiveTheme() === 'light';
    const ansi16 = isAnsi16Color();

    switch (mode) {
        case 'ready':
            return [
                CROISSANT_PALETTE['3']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['6']!,
                CROISSANT_PALETTE['7']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['3']!,
            ];
        case 'proofing':
            return [
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['5']!,
                CROISSANT_PALETTE['6']!,
                CROISSANT_PALETTE['7']!,
                CROISSANT_PALETTE['5']!,
                CROISSANT_PALETTE['4']!,
            ];
        case 'folding':
            return [
                CROISSANT_PALETTE['3']!,
                CROISSANT_PALETTE['5']!,
                CROISSANT_PALETTE['7']!,
                CROISSANT_PALETTE['6']!,
                CROISSANT_PALETTE['5']!,
                CROISSANT_PALETTE['3']!,
            ];
        case 'baking':
            return [
                CROISSANT_PALETTE['3']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['6']!,
                CROISSANT_PALETTE['7']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['3']!,
            ];
        case 'tool':
            return [
                CROISSANT_PALETTE['2']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['5']!,
                CROISSANT_PALETTE['7']!,
                CROISSANT_PALETTE['4']!,
                CROISSANT_PALETTE['2']!,
            ];
        case 'retry':
            if (ansi16) {
                return ['yellow', 'yellow', 'yellowBright', 'yellowBright', 'yellow', 'yellow'];
            }
            return isLight
                ? ['#78350F', '#A16207', '#B45309', '#D97706', '#B45309', '#78350F']
                : ['#B45309', '#EAB308', '#FACC15', '#FEF08A', '#EAB308', '#B45309'];
        case 'aborted':
            if (ansi16) {
                return ['red', 'red', 'red', 'red', 'red', 'red'];
            }
            return isLight
                ? ['#7F1D1D', '#B91C1C', '#DC2626', '#DC2626', '#B91C1C', '#7F1D1D']
                : ['#991B1B', '#DC2626', '#EF4444', '#EF4444', '#DC2626', '#991B1B'];
    }
}

function getRetryShimmerColor(): string {
    if (isAnsi16Color()) {
        return getActiveTheme() === 'light' ? 'black' : 'whiteBright';
    }
    return getActiveTheme() === 'light' ? '#451A03' : '#FEF9C3';
}

const FOLDING_SHIMMER_CYCLE = [0, 1, 2, 3, 4, 5, 4, 3, 2, 1] as const;
const RETRY_SHIMMER_CYCLE = [1, 2, 4, 3] as const;

export function resolveCroissantMode(
    kind: BrandedStatusKind,
    isStreaming: boolean,
): { mode: CroissantAnimationMode; animated: boolean } {
    if (isStreaming) {
        switch (kind) {
            case 'loading':
            case 'fetching':
                return { mode: 'proofing', animated: true };
            case 'thinking':
                return { mode: 'folding', animated: true };
            case 'generating':
                return { mode: 'baking', animated: true };
            case 'tool':
                return { mode: 'tool', animated: true };
            case 'retry':
                return { mode: 'retry', animated: true };
            default:
                return { mode: 'baking', animated: true };
        }
    }

    switch (kind) {
        case 'aborted':
            return { mode: 'aborted', animated: false };
        case 'retry':
            return { mode: 'retry', animated: false };
        case 'fetching':
            return { mode: 'proofing', animated: true };
        default:
            return { mode: 'ready', animated: false };
    }
}

export function getCroissantFrameCells(
    mode: CroissantAnimationMode,
    tick: number,
    animated = true,
): CroissantCell[] {
    const frames = CROISSANT_FRAMES[mode];
    const palette = getBasePalette(mode);
    const normalizedTick = ((tick % frames.length) + frames.length) % frames.length;
    const rawTick = tick < 0 ? Math.abs(tick) : tick;
    const frame = (animated ? frames[normalizedTick] : frames[0]) ?? frames[0]!;
    const chars = Array.from(frame);

    const canShimmer = animated && mode !== 'ready' && mode !== 'aborted';
    const shimmerPos = (() => {
        if (!canShimmer) return -1;
        switch (mode) {
            case 'baking':
                return rawTick % 8;
            case 'folding':
                return FOLDING_SHIMMER_CYCLE[rawTick % FOLDING_SHIMMER_CYCLE.length] ?? -1;
            case 'proofing':
                return rawTick % 6;
            case 'tool':
                return rawTick % 6;
            case 'retry':
                return RETRY_SHIMMER_CYCLE[rawTick % RETRY_SHIMMER_CYCLE.length] ?? -1;
        }
    })();

    return chars.map((char, idx) => {
        const baseColor = palette[idx % palette.length] ?? COLORS.focus;
        if (char === ' ') {
            return { char, color: baseColor };
        }

        if (mode === 'aborted') {
            return { char, color: baseColor, bold: true };
        }

        if (canShimmer) {
            if (mode === 'baking') {
                if (idx === shimmerPos) {
                    return { char, color: COLORS.shimmer, bold: true };
                }
                if (idx === shimmerPos - 1) {
                    return { char, color: CROISSANT_PALETTE['8']! };
                }
            } else if (mode === 'proofing') {
                if (idx === shimmerPos) {
                    return { char, color: CROISSANT_PALETTE['8']!, bold: true };
                }
            } else if (mode === 'retry') {
                if (idx === shimmerPos) {
                    return { char, color: getRetryShimmerColor(), bold: true };
                }
            } else if (idx === shimmerPos) {
                return { char, color: COLORS.shimmer, bold: true };
            }
        }

        return { char, color: baseColor };
    });
}

export const CroissantStatus = React.memo(function CroissantStatus({
    mode,
    animated = true,
    interval,
}: CroissantStatusProps) {
    const themeSnap = useSyncExternalStore(
        themeStore.subscribe,
        themeStore.getSnapshot,
        themeStore.getSnapshot,
    );
    const frames = CROISSANT_FRAMES[mode];
    const animInterval = interval ?? CROISSANT_INTERVALS[mode];
    const shouldAnimate = Boolean(animated && frames.length > 1 && animInterval > 0);
    const [tick, setTick] = useState(0);

    useEffect(() => {
        setTick(0);
        if (!shouldAnimate) return;
        const id = setInterval(() => {
            setTick((prev) => prev + 1);
        }, animInterval);
        return () => clearInterval(id);
    }, [mode, shouldAnimate, animInterval]);

    const cells = useMemo(
        () => getCroissantFrameCells(mode, tick, shouldAnimate),
        [mode, tick, shouldAnimate, themeSnap.cacheKey],
    );

    return (
        <Box flexShrink={0}>
            <Text wrap="truncate">
                {cells.map((cell, idx) => (
                    <Text
                        key={idx}
                        color={cell.color}
                        {...(cell.bold ? { bold: true } : {})}
                        {...(cell.dimColor ? { dimColor: true } : {})}
                    >
                        {cell.char}
                    </Text>
                ))}
            </Text>
        </Box>
    );
});

export default CroissantStatus;
