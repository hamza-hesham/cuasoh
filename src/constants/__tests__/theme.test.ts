import { afterEach, describe, it, expect } from "vitest";
import {
    ANSI16_DARK_BRAND,
    BAKERY_STATUS_PHRASES,
    BRAND,
    DARK_BRAND,
    LIGHT_BRAND,
    formatBrandedStatus,
    getActiveTheme,
    parseColorFgBg,
    parseThemeOverride,
    refreshTerminalTheme,
    resetThemeState,
    setColorLevelOverride,
    setThemePreference,
} from "../theme.js";
import {
    CROISSANT_PALETTE,
    DARK_CROISSANT_PALETTE,
    LIGHT_CROISSANT_PALETTE,
} from "../asciiArt.js";
import { getSystemPrompt } from "../prompts.js";
import { buildSubAgentPrompt } from "../../tools/subagent/prompts.js";
import { resolveSettings, sanitizeSettings } from "../../helpers/settings.js";
import { getPulseSteps } from "../../components/ui/Spinner.js";

const origCuasohTheme = process.env.CUASOH_THEME;
const origColorFgBg = process.env.COLORFGBG;

afterEach(() => {
    if (origCuasohTheme === undefined) delete process.env.CUASOH_THEME;
    else process.env.CUASOH_THEME = origCuasohTheme;
    if (origColorFgBg === undefined) delete process.env.COLORFGBG;
    else process.env.COLORFGBG = origColorFgBg;
    resetThemeState();
});

function relativeLuminance(hex: string): number {
    const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(hexA: string, hexB: string): number {
    const l1 = relativeLuminance(hexA);
    const l2 = relativeLuminance(hexB);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

describe("formatBrandedStatus", () => {
    it("maps ready to bakery copy while keeping aborted explicit", () => {
        expect(formatBrandedStatus("Ready")).toEqual({ label: "Fresh & ready", kind: "ready" });
        expect(formatBrandedStatus("ready")).toEqual({ label: "Fresh & ready", kind: "ready" });
        expect(formatBrandedStatus("Aborted")).toEqual({ label: "Aborted", kind: "aborted" });
    });

    it("rotates loading, thinking, and generating phrases across phaseIndex", () => {
        expect(formatBrandedStatus("Loading...", 0)).toEqual({
            label: BAKERY_STATUS_PHRASES.loading[0],
            kind: "loading",
        });
        expect(formatBrandedStatus("Loading...", 1)).toEqual({
            label: BAKERY_STATUS_PHRASES.loading[1],
            kind: "loading",
        });
        expect(formatBrandedStatus("Thinking...", 2)).toEqual({
            label: BAKERY_STATUS_PHRASES.thinking[2],
            kind: "thinking",
        });
        expect(formatBrandedStatus("Generating...", 3)).toEqual({
            label: BAKERY_STATUS_PHRASES.generating[0],
            kind: "generating",
        });
    });

    it("formats tool status and keeps retry, fetching, and unknown statuses explicit", () => {
        expect(formatBrandedStatus("Running: read_file")).toEqual({
            label: "Baking · read_file",
            kind: "tool",
        });
        expect(formatBrandedStatus("Retrying (1/3)...")).toEqual({
            label: "Retrying (1/3)...",
            kind: "retry",
        });
        expect(formatBrandedStatus("Fetching models...")).toEqual({
            label: "Fetching models...",
            kind: "fetching",
        });
        expect(formatBrandedStatus("Custom state")).toEqual({
            label: "Custom state",
            kind: "other",
        });
    });
});

describe("getPulseSteps", () => {
    it("uses the golden palette for gold/amber without invalid Bright suffixes", () => {
        for (const key of ["gold", "amber"]) {
            const steps = getPulseSteps(key);
            expect(steps.length).toBeGreaterThan(0);
            for (const step of steps) {
                expect(step.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
                expect(step.color).not.toContain("Bright");
            }
        }
    });

    it("handles hex colors using BRAND.cream instead of appending Bright", () => {
        const steps = getPulseSteps(BRAND.gold);
        expect(steps.some((s) => s.color === BRAND.cream)).toBe(true);
        for (const step of steps) {
            expect(step.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
            expect(step.color).not.toContain("Bright");
        }
    });
});

describe("terminal theme detection and adaptive palettes", () => {
    it("parses COLORFGBG for 16-color and 256-color backgrounds", () => {
        expect(parseColorFgBg("0;15")).toBe("light");
        expect(parseColorFgBg("0;default;15")).toBe("light");
        expect(parseColorFgBg("0;7")).toBe("light");
        expect(parseColorFgBg("15;0")).toBe("dark");
        expect(parseColorFgBg("7;8")).toBe("dark");
        expect(parseColorFgBg("0;255")).toBe("light");
        expect(parseColorFgBg("15;232")).toBe("dark");
        expect(parseColorFgBg("invalid")).toBeNull();
        expect(parseColorFgBg(undefined)).toBeNull();
    });

    it("parses explicit theme env overrides", () => {
        expect(parseThemeOverride("light")).toBe("light");
        expect(parseThemeOverride(" DARK ")).toBe("dark");
        expect(parseThemeOverride("auto")).toBeNull();
    });

    it("meets WCAG AA (>= 4.5:1) on white and off-white for all LIGHT_BRAND foreground tokens", () => {
        const fgKeys = [
            "gold",
            "cream",
            "gleam",
            "butter",
            "buildAmber",
            "amber",
            "crust",
            "warmUser",
            "baked",
            "berry",
            "danger",
        ] as const;

        for (const key of fgKeys) {
            const hex = LIGHT_BRAND[key];
            expect(contrastRatio(hex, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(hex, "#FAF8F5")).toBeGreaterThanOrEqual(4.5);
        }
    });

    it("switches BRAND and CROISSANT_PALETTE live across dark, light, and 16-color modes", () => {
        delete process.env.CUASOH_THEME;
        delete process.env.COLORFGBG;
        resetThemeState();

        expect(getActiveTheme()).toBe("dark");
        expect(BRAND.gold).toBe(DARK_BRAND.gold);
        expect(CROISSANT_PALETTE["8"]).toBe(DARK_CROISSANT_PALETTE["8"]);

        setThemePreference("light");
        expect(getActiveTheme()).toBe("light");
        expect(BRAND.gold).toBe(LIGHT_BRAND.gold);
        expect(BRAND.diffAddBg).toBe("#DCFCE7");
        expect(CROISSANT_PALETTE["8"]).toBe(LIGHT_CROISSANT_PALETTE["8"]);

        // Auto mode follows COLORFGBG
        setThemePreference("auto");
        process.env.COLORFGBG = "0;15";
        refreshTerminalTheme();
        expect(getActiveTheme()).toBe("light");
        delete process.env.COLORFGBG;
        refreshTerminalTheme();
        expect(getActiveTheme()).toBe("dark");

        // Env override takes precedence over preference
        setThemePreference("dark");
        process.env.CUASOH_THEME = "light";
        refreshTerminalTheme();
        expect(getActiveTheme()).toBe("light");

        // 16-color fallback avoids broken hex downsampling
        delete process.env.CUASOH_THEME;
        setThemePreference("dark");
        setColorLevelOverride(1);
        expect(BRAND.amber).toBe(ANSI16_DARK_BRAND.amber);
        expect(BRAND.amber).not.toBe("red");
        expect(BRAND.baked).toBe("green");
        expect(CROISSANT_PALETTE["1"]).not.toBe("black");
    });
    it("sanitizes and resolves the theme setting across session and global scopes", () => {
        expect(resolveSettings(undefined, undefined).theme).toBe("auto");
        expect(resolveSettings({ theme: "light" }, undefined).theme).toBe("light");
        expect(resolveSettings({ theme: "light" }, { theme: "dark" }).theme).toBe("dark");
        expect(sanitizeSettings({ theme: "neon" as any }).theme).toBeUndefined();
    });
});

describe("Cuasoh Code agent identity prompts", () => {
    it("identifies the primary agent and subagents as Cuasoh Code", async () => {
        const sysPrompt = await getSystemPrompt("sess-id", "/tmp/demo-project");
        expect(sysPrompt).toContain("You are Cuasoh Code");
        expect(sysPrompt).not.toContain("You are Lite Code");

        const subPrompt = buildSubAgentPrompt("researcher", "/tmp/demo-project");
        expect(subPrompt).toContain("called Cuasoh Code");
        expect(subPrompt).not.toContain("lite-code");
    });
});
