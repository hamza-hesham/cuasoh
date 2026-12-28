import chalk from 'chalk';

/**
 * Cuasoh Code visual identity tokens, terminal theme detection (dark/light/16-color),
 * and status classification helpers.
 */

export type ThemePreference = 'auto' | 'dark' | 'light';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_PRESETS = ['auto', 'dark', 'light'] as const;

export interface BrandPalette {
    /** Primary golden-butter brand chrome: headers, quick keys, tool names, H1, active accents */
    readonly gold: string;
    /** Bright flaky highlight (dark) / deep espresso contrast (light): croissant peak luminance */
    readonly cream: string;
    /** Shimmer crest on the croissant mascot */
    readonly gleam: string;
    /** Secondary warm accent: plan mode, inline code, notices, input tokens, pending tasks */
    readonly butter: string;
    /** Rich toasted amber: build mode border/badge (distinct from plan butter) */
    readonly buildAmber: string;
    /** Toasted crust: panel borders, blockquotes, croissant mid-tone */
    readonly amber: string;
    /** Caramelized crust: croissant outer edge, subtle code block borders */
    readonly crust: string;
    /** Warm peach-gold (dark) / terracotta (light) for the user message label */
    readonly warmUser: string;
    /** Fresh-baked green: ready state, auto-accept, output tokens, success */
    readonly baked: string;
    /** Plum/berry jam: git branch, cost/spend, env-key badges, compaction dividers */
    readonly berry: string;
    /** Destructive / error / aborted accent */
    readonly danger: string;
    /** Diff added-line background (undefined on 16-color terminals) */
    readonly diffAddBg: string | undefined;
    /** Diff removed-line background (undefined on 16-color terminals) */
    readonly diffDelBg: string | undefined;
}

export const DARK_BRAND: BrandPalette = {
    gold: '#F5B041',
    cream: '#FFF1CC',
    gleam: '#FFFBEB',
    butter: '#FDE68A',
    buildAmber: '#F59E0B',
    amber: '#D97706',
    crust: '#92400E',
    warmUser: '#FDBA74',
    baked: '#4ADE80',
    berry: '#C084FC',
    danger: '#F87171',
    diffAddBg: '#0d2818',
    diffDelBg: '#2d0f0f',
};

/**
 * Light-terminal palette tuned so every text token meets WCAG AA (>= 4.5:1)
 * on both pure white (#FFFFFF) and warm off-white (#FAF8F5) terminal themes.
 */
export const LIGHT_BRAND: BrandPalette = {
    gold: '#B45309',
    cream: '#451A03',
    gleam: '#78350F',
    butter: '#A16207',
    buildAmber: '#C2410C',
    amber: '#B45309',
    crust: '#78350F',
    warmUser: '#9A3412',
    baked: '#15803D',
    berry: '#7E22CE',
    danger: '#DC2626',
    diffAddBg: '#DCFCE7',
    diffDelBg: '#FEE2E2',
};

/**
 * 16-color ANSI fallbacks so terminals with chalk.level === 1 never suffer
 * Chalk's RGB-to-16 nearest-match distortion (e.g. #D97706 -> red, #4ADE80 -> cyan).
 */
export const ANSI16_DARK_BRAND: BrandPalette = {
    gold: 'yellow',
    cream: 'white',
    gleam: 'whiteBright',
    butter: 'yellowBright',
    buildAmber: 'yellow',
    amber: 'yellow',
    crust: 'gray',
    warmUser: 'yellow',
    baked: 'green',
    berry: 'magenta',
    danger: 'red',
    diffAddBg: undefined,
    diffDelBg: undefined,
};

export const ANSI16_LIGHT_BRAND: BrandPalette = {
    gold: 'yellow',
    cream: 'black',
    gleam: 'black',
    butter: 'yellow',
    buildAmber: 'yellow',
    amber: 'yellow',
    crust: 'gray',
    warmUser: 'yellow',
    baked: 'green',
    berry: 'magenta',
    danger: 'red',
    diffAddBg: undefined,
    diffDelBg: undefined,
};

export const DARK_GOLDEN_PULSE_COLORS = [
    '#92400E',
    '#B45309',
    '#D97706',
    '#F5B041',
    '#FDE68A',
    '#F5B041',
] as const;

export const LIGHT_GOLDEN_PULSE_COLORS = [
    '#D97706',
    '#B45309',
    '#92400E',
    '#78350F',
    '#451A03',
    '#92400E',
] as const;

export const ANSI16_GOLDEN_PULSE_COLORS = [
    'gray',
    'yellow',
    'yellow',
    'yellowBright',
    'yellowBright',
    'yellow',
] as const;

export const GOLDEN_PULSE_COLORS = DARK_GOLDEN_PULSE_COLORS;

/** Parses explicit CUASOH_THEME / LITE_CODE_THEME overrides. */
export function parseThemeOverride(value: string | undefined): ResolvedTheme | null {
    if (!value) return null;
    const normalized = value.trim().toLowerCase();
    if (normalized === 'light') return 'light';
    if (normalized === 'dark') return 'dark';
    return null;
}

/**
 * Parses the standard terminal `COLORFGBG` variable (e.g. `"0;15"` -> light,
 * `"15;0"` -> dark, `"0;default;15"` -> light). Supports 16-color and 256-color
 * background indices.
 */
export function parseColorFgBg(value: string | undefined): ResolvedTheme | null {
    if (!value) return null;
    const parts = value.split(';').map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    const bgStr = parts[parts.length - 1]!;
    if (!/^\d+$/.test(bgStr)) return null;
    const bg = Number(bgStr);
    if (!Number.isInteger(bg) || bg < 0 || bg > 255) return null;

    if (bg <= 15) {
        // ANSI 0-6 and 8 (dark gray) are dark; 7 (white/light gray) and 9-15 are light
        return bg === 7 || bg >= 9 ? 'light' : 'dark';
    }
    if (bg >= 232) {
        // xterm 24-step grayscale ramp (232 = dark .. 255 = near white)
        return bg >= 244 ? 'light' : 'dark';
    }
    // xterm 6x6x6 RGB color cube (16..231)
    const idx = bg - 16;
    const r = Math.floor(idx / 36) / 5;
    const g = (Math.floor(idx / 6) % 6) / 5;
    const b = (idx % 6) / 5;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luminance >= 0.5 ? 'light' : 'dark';
}

export interface ThemeSnapshot {
    readonly preference: ThemePreference;
    readonly resolvedTheme: ResolvedTheme;
    readonly colorLevel: number;
    readonly isAnsi16: boolean;
    readonly palette: BrandPalette;
    readonly cacheKey: string;
}

type ThemeListener = () => void;

let themePreference: ThemePreference = 'auto';
let colorLevelOverride: number | null = null;
const themeListeners = new Set<ThemeListener>();

export function getBrandPalette(
    theme: ResolvedTheme,
    colorLevel: number = colorLevelOverride ?? chalk.level,
): BrandPalette {
    if (colorLevel === 1) {
        return theme === 'light' ? ANSI16_LIGHT_BRAND : ANSI16_DARK_BRAND;
    }
    return theme === 'light' ? LIGHT_BRAND : DARK_BRAND;
}

function computeThemeSnapshot(): ThemeSnapshot {
    const envOverride = parseThemeOverride(process.env.CUASOH_THEME ?? process.env.LITE_CODE_THEME);
    const resolvedTheme: ResolvedTheme =
        envOverride ??
        (themePreference !== 'auto' ? themePreference : null) ??
        parseColorFgBg(process.env.COLORFGBG) ??
        'dark';

    const colorLevel = colorLevelOverride ?? chalk.level;
    const isAnsi16 = colorLevel === 1;
    const palette = getBrandPalette(resolvedTheme, colorLevel);
    const cacheKey = `${resolvedTheme}:${isAnsi16 ? '16' : 'rgb'}`;

    return {
        preference: themePreference,
        resolvedTheme,
        colorLevel,
        isAnsi16,
        palette,
        cacheKey,
    };
}

let currentThemeSnapshot: ThemeSnapshot = computeThemeSnapshot();

function notifyThemeListeners(): void {
    const next = computeThemeSnapshot();
    if (
        next.preference === currentThemeSnapshot.preference &&
        next.resolvedTheme === currentThemeSnapshot.resolvedTheme &&
        next.colorLevel === currentThemeSnapshot.colorLevel &&
        next.cacheKey === currentThemeSnapshot.cacheKey
    ) {
        return;
    }
    currentThemeSnapshot = next;
    themeListeners.forEach((listener) => listener());
}

/** Reactive store for active terminal theme (subscribe with useSyncExternalStore). */
export const themeStore = {
    getSnapshot: (): ThemeSnapshot => currentThemeSnapshot,
    subscribe: (listener: ThemeListener): (() => void) => {
        themeListeners.add(listener);
        return () => {
            themeListeners.delete(listener);
        };
    },
};

export function getActiveTheme(): ResolvedTheme {
    return currentThemeSnapshot.resolvedTheme;
}

export function isAnsi16Color(): boolean {
    return currentThemeSnapshot.isAnsi16;
}

export function getThemeCacheKey(): string {
    return currentThemeSnapshot.cacheKey;
}

export function getGoldenPulseColors(): readonly string[] {
    if (currentThemeSnapshot.isAnsi16) {
        return ANSI16_GOLDEN_PULSE_COLORS;
    }
    return currentThemeSnapshot.resolvedTheme === 'light'
        ? LIGHT_GOLDEN_PULSE_COLORS
        : DARK_GOLDEN_PULSE_COLORS;
}

export function setThemePreference(preference: ThemePreference | undefined): void {
    const next: ThemePreference =
        preference === 'light' || preference === 'dark' || preference === 'auto'
            ? preference
            : 'auto';
    themePreference = next;
    notifyThemeListeners();
}

export function setColorLevelOverride(level: number | null): void {
    colorLevelOverride = level;
    notifyThemeListeners();
}

export function refreshTerminalTheme(): void {
    notifyThemeListeners();
}

export function resetThemeState(): void {
    themePreference = 'auto';
    colorLevelOverride = null;
    currentThemeSnapshot = computeThemeSnapshot();
    themeListeners.forEach((listener) => listener());
}

/**
 * Live brand token facade: reads from the currently active dark, light, or
 * 16-color palette so every component adapts without prop drilling.
 */
export const BRAND: BrandPalette = {
    get gold() { return currentThemeSnapshot.palette.gold; },
    get cream() { return currentThemeSnapshot.palette.cream; },
    get gleam() { return currentThemeSnapshot.palette.gleam; },
    get butter() { return currentThemeSnapshot.palette.butter; },
    get buildAmber() { return currentThemeSnapshot.palette.buildAmber; },
    get amber() { return currentThemeSnapshot.palette.amber; },
    get crust() { return currentThemeSnapshot.palette.crust; },
    get warmUser() { return currentThemeSnapshot.palette.warmUser; },
    get baked() { return currentThemeSnapshot.palette.baked; },
    get berry() { return currentThemeSnapshot.palette.berry; },
    get danger() { return currentThemeSnapshot.palette.danger; },
    get diffAddBg() { return currentThemeSnapshot.palette.diffAddBg; },
    get diffDelBg() { return currentThemeSnapshot.palette.diffDelBg; },
};

export const BAKERY_STATUS_PHRASES = {
    loading: ['Proofing…', 'Preheating…', 'Warming the oven…'],
    thinking: ['Folding layers…', 'Laminating thoughts…', 'Proofing layers…'],
    generating: ['Baking…', 'Glazing…', 'Crisping edges…'],
} as const;

export type BrandedStatusKind =
    | 'ready'
    | 'loading'
    | 'thinking'
    | 'generating'
    | 'tool'
    | 'retry'
    | 'fetching'
    | 'aborted'
    | 'other';

export interface BrandedStatus {
    label: string;
    kind: BrandedStatusKind;
}

/**
 * Translates raw engine/UI status strings into Cuasoh Code status copy,
 * keeping error/interrupt/network states explicit and unambiguous.
 */
export function formatBrandedStatus(rawStatus: string, phaseIndex = 0): BrandedStatus {
    const trimmed = rawStatus.trim();
    const lower = trimmed.toLowerCase();

    if (lower === 'ready') {
        return { label: 'Fresh & ready', kind: 'ready' };
    }
    if (lower === 'aborted') {
        return { label: 'Aborted', kind: 'aborted' };
    }
    if (lower === 'loading...') {
        const list = BAKERY_STATUS_PHRASES.loading;
        return { label: list[phaseIndex % list.length]!, kind: 'loading' };
    }
    if (lower === 'thinking...') {
        const list = BAKERY_STATUS_PHRASES.thinking;
        return { label: list[phaseIndex % list.length]!, kind: 'thinking' };
    }
    if (lower === 'generating...') {
        const list = BAKERY_STATUS_PHRASES.generating;
        return { label: list[phaseIndex % list.length]!, kind: 'generating' };
    }
    if (trimmed.startsWith('Running:')) {
        const toolName = trimmed.slice('Running:'.length).trim();
        return { label: `Baking · ${toolName}`, kind: 'tool' };
    }
    if (trimmed.startsWith('Retrying')) {
        return { label: trimmed, kind: 'retry' };
    }
    if (lower.startsWith('fetching')) {
        return { label: trimmed, kind: 'fetching' };
    }
    return { label: rawStatus, kind: 'other' };
}
