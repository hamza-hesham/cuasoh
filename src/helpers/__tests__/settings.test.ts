import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPACTION_BUDGET, COMPACTION_THRESHOLD } from "../../constants/defaults.js";
import {
    COMPACTION_BUDGET_PRESETS,
    COMPACTION_THRESHOLD_PRESETS,
    DEFAULT_SETTINGS,
    formatHomePath,
    formatModelRef,
    formatThreshold,
    formatTokenCount,
    getResolvedSettings,
    getSettingSource,
    globalSettingsStore,
    maskSecret,
    nextPreset,
    parseCountInput,
    parseModelRef,
    parseThresholdInput,
    parseTokenCountInput,
    prevPreset,
    resolveSettings,
    sanitizeSettings,
    setGlobalSettings,
} from "../settings.js";

afterEach(() => {
    setGlobalSettings(undefined);
});

describe("resolveSettings", () => {
    it("falls back to compiled defaults", () => {
        expect(resolveSettings(undefined, undefined)).toEqual(DEFAULT_SETTINGS);
        expect(DEFAULT_SETTINGS.compactionThreshold).toBe(COMPACTION_THRESHOLD);
        expect(DEFAULT_SETTINGS.compactionBudget).toBe(COMPACTION_BUDGET);
    });

    it("prefers session values over global values and defaults", () => {
        const resolved = resolveSettings(
            {
                compactionThreshold: 0.7,
                compactionBudget: 16_000,
                contextWindow: 200_000,
                maxTokens: 32_768,
                autoCompact: true,
                autoAcceptEdits: true,
                maxConcurrentSubagents: 16,
            },
            {
                compactionThreshold: 0.5,
                maxTokens: 48_000,
                autoCompact: false,
                maxConcurrentSubagents: 4,
            },
        );

        expect(resolved.compactionThreshold).toBe(0.5);
        expect(resolved.compactionBudget).toBe(16_000);
        expect(resolved.contextWindow).toBe(200_000);
        expect(resolved.maxTokens).toBe(48_000);
        expect(resolved.autoCompact).toBe(false);
        expect(resolved.autoAcceptEdits).toBe(true);
        expect(resolved.maxConcurrentSubagents).toBe(4);
    });

    it("treats explicit false as an override", () => {
        const resolved = resolveSettings(
            { autoCompact: true, autoAcceptEdits: true, skipPermissions: true },
            { autoCompact: false, autoAcceptEdits: false, skipPermissions: false },
        );
        expect(resolved.autoCompact).toBe(false);
        expect(resolved.autoAcceptEdits).toBe(false);
        expect(resolved.skipPermissions).toBe(false);
    });
});

describe("sanitizeSettings", () => {
    it("drops non-numeric, non-finite, and non-positive maxTokens values", () => {
        const sanitized = sanitizeSettings({
            compactionThreshold: Number.NaN,
            compactionBudget: Number.POSITIVE_INFINITY,
            contextWindow: "large" as unknown as number,
            maxTokens: 0,
            maxConcurrentSubagents: Number.NaN,
        });
        expect(sanitized.compactionThreshold).toBeUndefined();
        expect(sanitized.compactionBudget).toBeUndefined();
        expect(sanitized.contextWindow).toBeUndefined();
        expect(sanitized.maxTokens).toBeUndefined();
        expect(sanitized.maxConcurrentSubagents).toBeUndefined();
        expect(sanitizeSettings({ maxTokens: -100 }).maxTokens).toBeUndefined();
        expect(sanitizeSettings({ maxTokens: 2_500_000 }).maxTokens).toBe(1_000_000);
    });

    it("clamps values to safe ranges", () => {
        const sanitized = sanitizeSettings({
            compactionThreshold: 3,
            compactionBudget: 42,
            contextWindow: 99_000_000,
            maxConcurrentSubagents: 99,
        });
        expect(sanitized.compactionThreshold).toBe(0.95);
        expect(sanitized.compactionBudget).toBe(1_000);
        expect(sanitized.contextWindow).toBe(10_000_000);
        expect(sanitized.maxConcurrentSubagents).toBe(50);
    });

    it("ignores invalid string values for numeric settings", () => {
        const sanitized = sanitizeSettings({
            maxConcurrentSubagents: "4" as unknown as number,
        });
        expect(sanitized.maxConcurrentSubagents).toBeUndefined();
    });
});

describe("getSettingSource", () => {
    it("reports session, global, or default", () => {
        expect(getSettingSource("compactionThreshold", { compactionThreshold: 0.7 }, { compactionThreshold: 0.5 })).toBe("session");
        expect(getSettingSource("compactionThreshold", { compactionThreshold: 0.7 }, {})).toBe("global");
        expect(getSettingSource("compactionThreshold", {}, {})).toBe("default");
    });

    it("ignores invalid values that sanitizeSettings drops", () => {
        expect(getSettingSource("contextWindow", { contextWindow: "bad" as unknown as number }, {})).toBe("default");
        expect(getSettingSource("contextWindow", { contextWindow: 200_000 }, { contextWindow: Number.NaN })).toBe("global");
    });
});

describe("globalSettingsStore", () => {
    it("resolves sessions against the single global store and notifies subscribers", () => {
        const listener = vi.fn();
        const unsubscribe = globalSettingsStore.subscribe(listener);
        try {
            setGlobalSettings({ compactionThreshold: 0.6, skipPermissions: true });
            expect(listener).toHaveBeenCalledTimes(1);
            const resolved = getResolvedSettings({ compactionThreshold: 0.5 });
            expect(resolved.compactionThreshold).toBe(0.5);
            expect(resolved.skipPermissions).toBe(true);
        } finally {
            unsubscribe();
        }
    });

    it("sanitizes values before caching", () => {
        setGlobalSettings({ compactionThreshold: 10 });
        expect(getResolvedSettings(undefined).compactionThreshold).toBe(0.95);
    });
});

describe("nextPreset", () => {
    it("advances to the next larger preset and wraps", () => {
        expect(nextPreset(COMPACTION_THRESHOLD_PRESETS, 0.8)).toBe(0.9);
        expect(nextPreset(COMPACTION_THRESHOLD_PRESETS, 0.9)).toBe(0.5);
        expect(nextPreset(COMPACTION_THRESHOLD_PRESETS, 0.75)).toBe(0.8);
        expect(nextPreset(COMPACTION_BUDGET_PRESETS, 5_000)).toBe(8_000);
        expect(nextPreset(COMPACTION_BUDGET_PRESETS, 1_000_000)).toBe(4_000);
    });

    it("starts at the first preset when no value is set", () => {
        expect(nextPreset(COMPACTION_THRESHOLD_PRESETS, undefined)).toBe(0.5);
    });

    it("cycles string presets", () => {
        expect(nextPreset(["low", "high"] as const, "low")).toBe("high");
        expect(nextPreset(["low", "high"] as const, "high")).toBe("low");
    });

    it("handles empty preset lists", () => {
        expect(nextPreset([], 1)).toBeUndefined();
    });
});

describe("model references", () => {
    it("round-trips provider::model", () => {
        const ref = formatModelRef("anthropic", "claude-sonnet-4");
        expect(ref).toBe("anthropic::claude-sonnet-4");
        expect(parseModelRef(ref)).toEqual({ provider: "anthropic", model: "claude-sonnet-4" });
    });

    it("parses model ids containing the separator", () => {
        expect(parseModelRef("openrouter::meta::llama")).toEqual({ provider: "openrouter", model: "meta::llama" });
    });

    it("rejects malformed references", () => {
        expect(parseModelRef(undefined)).toBeUndefined();
        expect(parseModelRef("")).toBeUndefined();
        expect(parseModelRef("no-separator")).toBeUndefined();
        expect(parseModelRef("::model")).toBeUndefined();
        expect(parseModelRef("provider::")).toBeUndefined();
    });
});

describe("formatting", () => {
    it("formats token counts", () => {
        expect(formatTokenCount(999)).toBe("999");
        expect(formatTokenCount(1_000)).toBe("1k");
        expect(formatTokenCount(1_500)).toBe("1.5k");
        expect(formatTokenCount(10_000)).toBe("10k");
        expect(formatTokenCount(1_000_000)).toBe("1M");
        expect(formatTokenCount(1_250_000)).toBe("1.3M");
    });

    it("formats thresholds as percentages", () => {
        expect(formatThreshold(0.8)).toBe("80%");
        expect(formatThreshold(0.875)).toBe("88%");
    });

    it("masks secrets and formats home paths", () => {
        expect(maskSecret(undefined)).toBe("—");
        expect(maskSecret("short")).toBe("••••");
        expect(maskSecret("sk-or-v1-12345678")).toBe("sk-o••••5678");
        expect(formatHomePath("/tmp/foo")).toBe("/tmp/foo");
    });
});

describe("prevPreset", () => {
    it("steps down to the previous smaller preset and wraps", () => {
        expect(prevPreset(COMPACTION_THRESHOLD_PRESETS, 0.8)).toBe(0.7);
        expect(prevPreset(COMPACTION_THRESHOLD_PRESETS, 0.5)).toBe(0.9);
        expect(prevPreset(COMPACTION_THRESHOLD_PRESETS, 0.75)).toBe(0.7);
        expect(prevPreset(COMPACTION_THRESHOLD_PRESETS, undefined)).toBe(0.9);
        expect(prevPreset(["low", "high"] as const, "low")).toBe("high");
        expect(prevPreset(["low", "high"] as const, "high")).toBe("low");
    });
});

describe("input parsers", () => {
    it("parses threshold percentages and ratios with clamping", () => {
        expect(parseThresholdInput("75%")).toBe(0.75);
        expect(parseThresholdInput("75")).toBe(0.75);
        expect(parseThresholdInput("0.65")).toBe(0.65);
        expect(parseThresholdInput("0.01")).toBe(0.1);
        expect(parseThresholdInput("99%")).toBe(0.95);
        expect(parseThresholdInput("abc")).toBeUndefined();
        expect(parseThresholdInput("150%")).toBeUndefined();
    });

    it("parses whole-number counts with clamping", () => {
        expect(parseCountInput("4")).toBe(4);
        expect(parseCountInput(" 8 ")).toBe(8);
        expect(parseCountInput("99")).toBe(50);
        expect(parseCountInput("0")).toBe(1);
        expect(parseCountInput("2.5")).toBeUndefined();
        expect(parseCountInput("abc")).toBeUndefined();
    });

    it("parses token counts with k/M suffixes", () => {
        expect(parseTokenCountInput("32k")).toBe(32_000);
        expect(parseTokenCountInput("1.5M")).toBe(1_500_000);
        expect(parseTokenCountInput("131_072")).toBe(131_072);
        expect(parseTokenCountInput("100", 1_000, 500_000)).toBe(1_000);
        expect(parseTokenCountInput("nope")).toBeUndefined();
        expect(parseTokenCountInput("-5k")).toBeUndefined();
    });
});
