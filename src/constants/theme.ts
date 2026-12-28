import chalk from 'chalk';

/**
 * Cuasoh Code visual identity tokens, terminal theme detection (dark/light/16-color),
 * and status classification helpers.
 */

export type ThemePreference = 'auto' | 'dark' | 'light';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_PRESETS = ['auto', 'dark', 'light'] as const;

export interface ThemePalette {
    /** accent.build: Build badge, brand mark, user label, skip-permissions */
    readonly build: string;
    /** accent.plan: Plan badge, ready state, success, +diff */
    readonly plan: string;
    /** accent.focus: Tool verbs, active selection, inline code, links */
    readonly focus: string;
    /** chrome.border: Quiet rules & panel seams */
    readonly border: string;
    /** chrome.muted: Timestamps, key hints (incl. Esc), paths */
    readonly muted: string;
    /** meta.accent: Git branch, cost, compaction divider */
    readonly meta: string;
    /** status.danger: Errors, -diff, destructive confirm only */
    readonly danger: string;
    /** Peak highlight (dark) / deep contrast (light): spinner pulse & ASCII art */
    readonly highlight: string;
    /** Shimmer crest on the status mascot */
    readonly shimmer: string;
    /** Diff added-line background (undefined on 16-color terminals) */
    readonly diffAddBg: string | undefined;
    /** Diff removed-line background (undefined on 16-color terminals) */
    readonly diffDelBg: string | undefined;
}

export const DARK_PALETTE: ThemePalette = {
    build: '#E07A5F',
    plan: '#4ADE80',
    focus: '#F5B041',
    border: '#5C4638',
    muted: '#A68A74',
    meta: '#D47490',
    danger: '#F87171',
    highlight: '#FFF1CC',
    shimmer: '#FFFBEB',
    diffAddBg: '#0d2818',
    diffDelBg: '#2d0f0f',
};

/**
 * Light-terminal palette tuned so every text token meets WCAG AA (>= 4.5:1)
 * on both pure white (#FFFFFF) and warm off-white (#FAF8F5) terminal themes.
 * `border` stays intentionally subtle for quiet seams.
 */
export const LIGHT_PALETTE: ThemePalette = {
    build: '#A84A2A',
    plan: '#15803D',
    focus: '#B45309',
    border: '#D6C7B8',
    muted: '#7C6657',
    meta: '#9E3A5E',
    danger: '#DC2626',
    highlight: '#451A03',
    shimmer: '#78350F',
    diffAddBg: '#DCFCE7',
    diffDelBg: '#FEE2E2',
};

/**
 * 16-color ANSI fallbacks so terminals with chalk.level === 1 never suffer
 * Chalk's RGB-to-16 nearest-match distortion.
 */
export const ANSI16_DARK_PALETTE: ThemePalette = {
    build: 'yellow',
    plan: 'green',
    focus: 'yellow',
    border: 'gray',
    muted: 'gray',
    meta: 'magenta',
    danger: 'red',
    highlight: 'white',
    shimmer: 'whiteBright',
    diffAddBg: undefined,
    diffDelBg: undefined,
};

export const ANSI16_LIGHT_PALETTE: ThemePalette = {
    build: 'yellow',
    plan: 'green',
    focus: 'yellow',
    border: 'gray',
    muted: 'gray',
    meta: 'magenta',
    danger: 'red',
    highlight: 'black',
    shimmer: 'black',
    diffAddBg: undefined,
    diffDelBg: undefined,
};

export const DARK_PULSE_COLORS = [
    '#5C4638',
    '#A68A74',
    '#E07A5F',
    '#E8B87D',
    '#FFF1CC',
    '#E8B87D',
] as const;

export const LIGHT_PULSE_COLORS = [
    '#D6C7B8',
    '#A84A2A',
    '#9A5B1A',
    '#7C6657',
    '#451A03',
    '#9A5B1A',
] as const;

export const ANSI16_PULSE_COLORS = [
    'gray',
    'yellow',
    'yellow',
    'yellowBright',
    'yellowBright',
    'yellow',
] as const;

export const PULSE_COLORS = DARK_PULSE_COLORS;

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
    readonly palette: ThemePalette;
    readonly cacheKey: string;
}

type ThemeListener = () => void;

let themePreference: ThemePreference = 'auto';
let colorLevelOverride: number | null = null;
const themeListeners = new Set<ThemeListener>();

export function getThemePalette(
    theme: ResolvedTheme,
    colorLevel: number = colorLevelOverride ?? chalk.level,
): ThemePalette {
    if (colorLevel === 1) {
        return theme === 'light' ? ANSI16_LIGHT_PALETTE : ANSI16_DARK_PALETTE;
    }
    return theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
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
    const palette = getThemePalette(resolvedTheme, colorLevel);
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

export function getPulseColors(): readonly string[] {
    if (currentThemeSnapshot.isAnsi16) {
        return ANSI16_PULSE_COLORS;
    }
    return currentThemeSnapshot.resolvedTheme === 'light'
        ? LIGHT_PULSE_COLORS
        : DARK_PULSE_COLORS;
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
 * Live color token facade: reads from the currently active dark, light, or
 * 16-color palette so every component adapts without prop drilling.
 */
export const COLORS: ThemePalette = {
    get build() { return currentThemeSnapshot.palette.build; },
    get plan() { return currentThemeSnapshot.palette.plan; },
    get focus() { return currentThemeSnapshot.palette.focus; },
    get border() { return currentThemeSnapshot.palette.border; },
    get muted() { return currentThemeSnapshot.palette.muted; },
    get meta() { return currentThemeSnapshot.palette.meta; },
    get danger() { return currentThemeSnapshot.palette.danger; },
    get highlight() { return currentThemeSnapshot.palette.highlight; },
    get shimmer() { return currentThemeSnapshot.palette.shimmer; },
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
