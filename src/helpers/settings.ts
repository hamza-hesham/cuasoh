import * as os from "os";
import * as path from "path";
import { COMPACTION_BUDGET, COMPACTION_THRESHOLD } from "../constants/defaults.js";
import { THEME_PRESETS, type ThemePreference } from "../constants/theme.js";

export { THEME_PRESETS, type ThemePreference };

export type SettingScope = "global" | "session";
export type SettingSource = "session" | "global" | "default";

/**
 * Settings shared by the global config and individual sessions.
 *
 * A session value always wins over the global value, which in turn wins over
 * the compiled default. Fields are optional so older config/session files
 * continue to load and so the settings screen can show what is inherited.
 */
export interface SettingsValues {
    /** Context usage ratio (0..1) that triggers automatic compaction. */
    compactionThreshold?: number | undefined;
    /** Tokens preserved after a compaction. */
    compactionBudget?: number | undefined;
    /** Overrides the model-derived context window. */
    contextWindow?: number | undefined;
    /** Overrides the model-derived per-turn output token limit. */
    maxTokens?: number | undefined;
    /** When false, automatic compaction is disabled (manual /compact still works). */
    autoCompact?: boolean | undefined;
    maxConcurrentSubagents?: number | undefined;
    autoAcceptEdits?: boolean | undefined;
    /** Run tools without confirmations or the shell classifier. */
    skipPermissions?: boolean | undefined;
    /** Terminal color theme preference: auto-detect, dark, or light. */
    theme?: ThemePreference | undefined;
}

export type GlobalSettings = SettingsValues;

export type SettingKey = keyof SettingsValues;

export interface ResolvedSettings {
    compactionThreshold: number;
    compactionBudget: number;
    contextWindow?: number | undefined;
    maxTokens?: number | undefined;
    maxConcurrentSubagents: number;
    autoCompact: boolean;
    autoAcceptEdits: boolean;
    skipPermissions: boolean;
    theme: ThemePreference;
}

export const DEFAULT_SETTINGS: ResolvedSettings = {
    compactionThreshold: COMPACTION_THRESHOLD,
    compactionBudget: COMPACTION_BUDGET,
    autoCompact: true,
    maxConcurrentSubagents: 8,
    autoAcceptEdits: false,
    skipPermissions: false,
    theme: "auto",
};

export const COMPACTION_THRESHOLD_PRESETS = [0.5, 0.6, 0.7, 0.8, 0.9] as const;
export const COMPACTION_BUDGET_PRESETS = [4_000, 8_000, 10_000, 16_000, 32_000, 64_000] as const;
export const CONTEXT_WINDOW_PRESETS = [32_768, 65_536, 131_072, 200_000, 400_000, 1_000_000] as const;
export const MAX_CONCURRENT_SUBAGENTS_PRESETS = [1, 2, 4, 8, 16] as const;
export const SYSTEM_ONE_THRESHOLD_PRESETS = [0.15, 0.2, 0.3, 0.5, 0.7] as const;
export const SYSTEM_ONE_LOW_THRESHOLD_PRESETS = [0.05, 0.1, 0.15, 0.25] as const;
export const SYSTEM_ONE_HIGH_THRESHOLD_PRESETS = [0.4, 0.5, 0.6, 0.75, 0.9] as const;

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function finiteNumber(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    return value;
}

/**
 * Drops invalid values and clamps valid ones so a hand-edited config can never
 * put the agent loop into a nonsensical state.
 */
export function sanitizeSettings(input: SettingsValues | undefined): SettingsValues {
    if (!input) return {};
    const out: SettingsValues = {};

    const threshold = finiteNumber(input.compactionThreshold);
    if (threshold !== undefined) out.compactionThreshold = clamp(threshold, 0.1, 0.95);

    const budget = finiteNumber(input.compactionBudget);
    if (budget !== undefined) out.compactionBudget = Math.round(clamp(budget, 1_000, 500_000));

    const contextWindow = finiteNumber(input.contextWindow);
    if (contextWindow !== undefined) out.contextWindow = Math.round(clamp(contextWindow, 1_000, 10_000_000));

    const maxTokens = finiteNumber(input.maxTokens);
    if (maxTokens !== undefined && maxTokens > 0) out.maxTokens = Math.round(clamp(maxTokens, 1, 1_000_000));

    const maxConcurrentSubagents = finiteNumber(input.maxConcurrentSubagents);
    if (maxConcurrentSubagents !== undefined) {
        out.maxConcurrentSubagents = Math.round(clamp(maxConcurrentSubagents, 1, 50));
    }
    if (typeof input.autoCompact === "boolean") out.autoCompact = input.autoCompact;
    if (typeof input.autoAcceptEdits === "boolean") out.autoAcceptEdits = input.autoAcceptEdits;
    if (typeof input.skipPermissions === "boolean") {
        out.skipPermissions = input.skipPermissions;
    }
    if (input.theme === "auto" || input.theme === "dark" || input.theme === "light") {
        out.theme = input.theme;
    }

    return out;
}

/**
 * Resolves settings using session → global → compiled default precedence.
 */
export function resolveSettings(
    globalSettings: SettingsValues | undefined,
    sessionSettings: SettingsValues | undefined,
): ResolvedSettings {
    const globalSanitized = sanitizeSettings(globalSettings);
    const sessionSanitized = sanitizeSettings(sessionSettings);

    return {
        compactionThreshold:
            sessionSanitized.compactionThreshold ??
            globalSanitized.compactionThreshold ??
            DEFAULT_SETTINGS.compactionThreshold,
        compactionBudget:
            sessionSanitized.compactionBudget ??
            globalSanitized.compactionBudget ??
            DEFAULT_SETTINGS.compactionBudget,
        contextWindow:
            sessionSanitized.contextWindow ??
            globalSanitized.contextWindow ??
            DEFAULT_SETTINGS.contextWindow,
        maxTokens:
            sessionSanitized.maxTokens ??
            globalSanitized.maxTokens ??
            DEFAULT_SETTINGS.maxTokens,
        maxConcurrentSubagents:
            sessionSanitized.maxConcurrentSubagents ??
            globalSanitized.maxConcurrentSubagents ??
            DEFAULT_SETTINGS.maxConcurrentSubagents,
        autoCompact:
            sessionSanitized.autoCompact ??
            globalSanitized.autoCompact ??
            DEFAULT_SETTINGS.autoCompact,
        autoAcceptEdits:
            sessionSanitized.autoAcceptEdits ??
            globalSanitized.autoAcceptEdits ??
            DEFAULT_SETTINGS.autoAcceptEdits,
        skipPermissions:
            sessionSanitized.skipPermissions ??
            globalSanitized.skipPermissions ??
            DEFAULT_SETTINGS.skipPermissions,
        theme:
            sessionSanitized.theme ??
            globalSanitized.theme ??
            DEFAULT_SETTINGS.theme,
    };
}

export function getSettingSource(
    key: SettingKey,
    globalSettings: SettingsValues | undefined,
    sessionSettings: SettingsValues | undefined,
): SettingSource {
    if (sanitizeSettings(sessionSettings)[key] !== undefined) return "session";
    if (sanitizeSettings(globalSettings)[key] !== undefined) return "global";
    return "default";
}

type SettingsListener = () => void;

let cachedGlobalSettings: SettingsValues = {};
const settingsListeners = new Set<SettingsListener>();

/** Single source of truth for global settings across React and non-React consumers. */
export const globalSettingsStore = {
    getSnapshot: (): SettingsValues => cachedGlobalSettings,
    subscribe: (listener: SettingsListener): (() => void) => {
        settingsListeners.add(listener);
        return () => {
            settingsListeners.delete(listener);
        };
    },
    set: (settings: SettingsValues | undefined): void => {
        cachedGlobalSettings = sanitizeSettings(settings);
        settingsListeners.forEach(listener => listener());
    },
};

/** Keeps the last loaded config settings available to all consumers. */
export function setGlobalSettings(settings: SettingsValues | undefined): void {
    globalSettingsStore.set(settings);
}

export function getGlobalSettings(): SettingsValues {
    return globalSettingsStore.getSnapshot();
}

export function getResolvedSettings(sessionSettings: SettingsValues | undefined): ResolvedSettings {
    return resolveSettings(globalSettingsStore.getSnapshot(), sessionSettings);
}

export interface ModelRef {
    provider: string;
    model: string;
}

export function formatModelRef(provider: string, model: string): string {
    return `${provider}::${model}`;
}

export function parseModelRef(ref: string | undefined): ModelRef | undefined {
    if (!ref) return undefined;
    const separator = ref.indexOf("::");
    if (separator <= 0) return undefined;
    const provider = ref.slice(0, separator).trim();
    const model = ref.slice(separator + 2).trim();
    if (!provider || !model) return undefined;
    return { provider, model };
}

/**
 * Returns the next preset after `current`, wrapping to the first one. Values
 * that are not in the preset list advance to the next larger entry.
 */
export function nextPreset<T extends number | string>(
    presets: readonly T[],
    current: T | undefined,
): T | undefined {
    if (presets.length === 0) return undefined;
    if (current === undefined) return presets[0];

    if (typeof current === "number") {
        const nextLarger = presets.find(p => typeof p === "number" && p > current + 1e-9);
        return nextLarger ?? presets[0];
    }

    const index = presets.indexOf(current);
    return presets[(index + 1) % presets.length];
}

/**
 * Returns the previous preset before `current`, wrapping to the last one. Values
 * that are not in the preset list step down to the next smaller entry.
 */
export function prevPreset<T extends number | string>(
    presets: readonly T[],
    current: T | undefined,
): T | undefined {
    if (presets.length === 0) return undefined;
    if (current === undefined) return presets[presets.length - 1];

    if (typeof current === "number") {
        for (let i = presets.length - 1; i >= 0; i--) {
            const p = presets[i];
            if (typeof p === "number" && p < current - 1e-9) return p;
        }
        return presets[presets.length - 1];
    }

    const index = presets.indexOf(current);
    if (index === -1) return presets[presets.length - 1];
    return presets[(index - 1 + presets.length) % presets.length];
}

/**
 * Parses a percentage or ratio string (e.g. "70%", "70", "0.7") into a clamped [min, max] ratio.
 */
export function parseThresholdInput(raw: string, min = 0.1, max = 0.95): number | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const hasPercent = trimmed.endsWith("%");
    const numStr = hasPercent ? trimmed.slice(0, -1).trim() : trimmed;
    const parsed = Number(numStr);
    if (!Number.isFinite(parsed)) return undefined;
    const ratio = hasPercent || parsed > 1 ? parsed / 100 : parsed;
    if (ratio < 0 || ratio > 1) return undefined;
    return clamp(Math.round(ratio * 1000) / 1000, min, max);
}

/**
 * Parses a token/char count with optional k/m suffix (e.g. "32k", "1.5M", "131072")
 * and clamps it to [min, max].
 */
export function parseTokenCountInput(raw: string, min = 1_000, max = 10_000_000): number | undefined {
    const cleaned = raw.trim().replace(/[_,]/g, "").toLowerCase();
    if (!cleaned) return undefined;
    const match = cleaned.match(/^(\d+(?:\.\d+)?)([km])?$/);
    if (!match) return undefined;
    const base = Number(match[1]);
    if (!Number.isFinite(base) || base <= 0) return undefined;
    const mult = match[2] === "m" ? 1_000_000 : match[2] === "k" ? 1_000 : 1;
    return Math.round(clamp(base * mult, min, max));
}

export function parseCountInput(raw: string, min = 1, max = 50): number | undefined {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return undefined;
    return Math.round(clamp(parsed, min, max));
}

export function formatHomePath(filePath: string): string {
    const home = os.homedir();
    if (filePath === home) return "~";
    if (filePath.startsWith(home + path.sep)) {
        return `~/${path.relative(home, filePath)}`;
    }
    return filePath;
}

export function maskSecret(value: string | undefined): string {
    if (!value) return "—";
    if (value.length <= 8) return "••••";
    return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export function formatTokenCount(value: number): string {
    if (value >= 1_000_000) {
        return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
    }
    if (value >= 1_000) {
        return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}k`;
    }
    return String(value);
}

export function formatThreshold(value: number): string {
    return `${Math.round(value * 100)}%`;
}
