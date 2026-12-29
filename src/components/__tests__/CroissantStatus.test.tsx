import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import {
    CROISSANT_FRAMES,
    CROISSANT_GLYPH_WIDTH,
    CroissantStatus,
    getCroissantFrameCells,
    resolveCroissantMode,
    type CroissantAnimationMode,
} from "../ui/CroissantStatus.js";
import StatusBar, { resetStatusBarTimer } from "../StatusBar.js";
import {
    UIProvider,
    setGlobalIsStreaming,
    setGlobalStatus,
} from "../../state/UIProvider.js";
import { sessionStore } from "../../state/SessionProvider.js";
import type { Session } from "../../state/sessions.js";
import {
    resetThemeState,
    setColorLevelOverride,
    setThemePreference,
    type BrandedStatusKind,
} from "../../constants/theme.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    sessionStore._setSession(null);
    resetStatusBarTimer();
    resetThemeState();
});

const flush = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (str: string) => str.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");

const ALL_MODES: readonly CroissantAnimationMode[] = [
    "ready",
    "proofing",
    "folding",
    "baking",
    "tool",
    "retry",
    "aborted",
];

const ANIMATED_MODES: readonly CroissantAnimationMode[] = [
    "proofing",
    "folding",
    "baking",
    "tool",
    "retry",
];

function makeSession(): Session {
    return {
        id: "sess-croissant",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 131_072,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: "build",
        rootPath: "/tmp/project",
        settings: {},
    };
}

function mountInk(node: React.ReactElement, width = 100, height = 10) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    const frames: string[] = [];
    stdout.on("data", (chunk) => {
        const clean = stripAnsi(chunk.toString());
        if (clean.trim().length > 0) {
            frames.push(clean);
        }
    });

    const instance = render(node, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: new PassThrough() as unknown as NodeJS.ReadStream,
        stderr: new PassThrough() as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    let unmounted = false;
    const unmount = () => {
        if (!unmounted) {
            unmounted = true;
            instance.unmount();
        }
    };
    cleanup.push(unmount);

    return {
        frames,
        get latest() {
            return frames[frames.length - 1] ?? "";
        },
        unmount,
    };
}

describe("CROISSANT_FRAMES invariants", () => {
    it("uses fixed 6-cell Braille or ASCII space frames with no blank Braille", () => {
        for (const mode of ALL_MODES) {
            const frames = CROISSANT_FRAMES[mode];
            expect(frames.length).toBeGreaterThanOrEqual(1);
            for (const frame of frames) {
                expect(Array.from(frame).length).toBe(CROISSANT_GLYPH_WIDTH);
                expect(frame).not.toContain("\u2800");
                expect(frame).toMatch(/^[ \u2801-\u28FF]+$/);
            }
        }
    });

    it("provides at least 4 frames and 3 distinct frames for every animated mode", () => {
        for (const mode of ANIMATED_MODES) {
            const frames = CROISSANT_FRAMES[mode];
            expect(frames.length).toBeGreaterThanOrEqual(4);
            expect(new Set(frames).size).toBeGreaterThanOrEqual(3);
        }
    });
});

describe("getCroissantFrameCells", () => {
    it("returns 6 cells with #RRGGBB hex colors for every mode and tick", () => {
        for (const mode of ALL_MODES) {
            for (let tick = 0; tick < 10; tick++) {
                const cells = getCroissantFrameCells(mode, tick, true);
                expect(cells).toHaveLength(CROISSANT_GLYPH_WIDTH);
                for (const cell of cells) {
                    expect(cell.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
                }
            }
        }
    });

    it("advances frames or shimmer across ticks for animated modes and stays static otherwise", () => {
        for (const mode of ANIMATED_MODES) {
            const tick0 = getCroissantFrameCells(mode, 0, true);
            const tick1 = getCroissantFrameCells(mode, 1, true);
            const tick2 = getCroissantFrameCells(mode, 2, true);
            expect(
                JSON.stringify(tick0) !== JSON.stringify(tick1) ||
                    JSON.stringify(tick1) !== JSON.stringify(tick2),
            ).toBe(true);

            const static0 = getCroissantFrameCells(mode, 0, false);
            const static3 = getCroissantFrameCells(mode, 3, false);
            expect(static3).toEqual(static0);
        }

        for (const staticMode of ["ready", "aborted"] as const) {
            const t0 = getCroissantFrameCells(staticMode, 0, true);
            const t5 = getCroissantFrameCells(staticMode, 5, true);
            expect(t5).toEqual(t0);
        }
    });

    it("renders the aborted mode as a distinct bold red split croissant", () => {
        expect(CROISSANT_FRAMES.aborted[0]).not.toBe(CROISSANT_FRAMES.ready[0]);
        const cells = getCroissantFrameCells("aborted", 0, false);
        expect(cells.map((c) => c.char).join("")).toBe(CROISSANT_FRAMES.aborted[0]);
        for (const cell of cells) {
            if (cell.char !== " ") {
                expect(cell.bold).toBe(true);
            }
            const r = parseInt(cell.color.slice(1, 3), 16);
            const g = parseInt(cell.color.slice(3, 5), 16);
            const b = parseInt(cell.color.slice(5, 7), 16);
            expect(r).toBeGreaterThan(g);
            expect(r).toBeGreaterThan(b);
        }
    });

    it("adapts colors for light and 16-color terminals without pale white-on-white hexes", () => {
        setThemePreference("light");
        for (const mode of ALL_MODES) {
            for (let tick = 0; tick < 6; tick++) {
                const cells = getCroissantFrameCells(mode, tick, true);
                for (const cell of cells) {
                    expect(cell.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
                    expect(["#FFFBEB", "#FEF9C3", "#FEF08A", "#FFF1CC"]).not.toContain(cell.color);
                }
            }
        }

        setColorLevelOverride(1);
        for (const mode of ALL_MODES) {
            const cells = getCroissantFrameCells(mode, 1, true);
            for (const cell of cells) {
                expect(cell.color).not.toMatch(/^#/);
            }
        }
    });
});

describe("resolveCroissantMode", () => {
    it("maps all BrandedStatusKind values when streaming", () => {
        const expected: Record<BrandedStatusKind, { mode: CroissantAnimationMode; animated: boolean }> = {
            ready: { mode: "baking", animated: true },
            loading: { mode: "proofing", animated: true },
            thinking: { mode: "folding", animated: true },
            generating: { mode: "baking", animated: true },
            tool: { mode: "tool", animated: true },
            retry: { mode: "retry", animated: true },
            fetching: { mode: "proofing", animated: true },
            aborted: { mode: "baking", animated: true },
            other: { mode: "baking", animated: true },
        };
        for (const [kind, result] of Object.entries(expected)) {
            expect(resolveCroissantMode(kind as BrandedStatusKind, true)).toEqual(result);
        }
    });

    it("maps all BrandedStatusKind values when idle/not streaming", () => {
        const expected: Record<BrandedStatusKind, { mode: CroissantAnimationMode; animated: boolean }> = {
            ready: { mode: "ready", animated: false },
            loading: { mode: "ready", animated: false },
            thinking: { mode: "ready", animated: false },
            generating: { mode: "ready", animated: false },
            tool: { mode: "ready", animated: false },
            retry: { mode: "retry", animated: false },
            fetching: { mode: "proofing", animated: true },
            aborted: { mode: "aborted", animated: false },
            other: { mode: "ready", animated: false },
        };
        for (const [kind, result] of Object.entries(expected)) {
            expect(resolveCroissantMode(kind as BrandedStatusKind, false)).toEqual(result);
        }
    });
});

describe("CroissantStatus Ink rendering", () => {
    it("animates across multiple croissant frames and stops cleanly on unmount", async () => {
        const view = mountInk(<CroissantStatus mode="proofing" animated interval={20} />);
        await flush(95);

        const seenFrames = new Set<string>();
        for (const output of view.frames) {
            for (const candidate of CROISSANT_FRAMES.proofing) {
                if (output.includes(candidate)) {
                    seenFrames.add(candidate);
                }
            }
        }
        expect(seenFrames.size).toBeGreaterThanOrEqual(2);

        view.unmount();
        await flush(10);
        const countAfterUnmount = view.frames.length;
        await flush(60);
        expect(view.frames.length).toBe(countAfterUnmount);
    });
});

describe("StatusBar croissant integration", () => {
    async function mountStatusBar() {
        sessionStore._setSession(makeSession());
        const view = mountInk(
            <UIProvider>
                <StatusBar />
            </UIProvider>,
        );
        await flush(30);
        return view;
    }

    it("renders the static croissant for Ready with no old dot glyph", async () => {
        const view = await mountStatusBar();
        expect(view.latest).toContain("Fresh & ready");
        expect(view.latest).toContain(CROISSANT_FRAMES.ready[0]!);
        expect(view.latest).not.toContain("●");
    });

    it("renders proofing croissant while streaming Loading...", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(true);
        setGlobalStatus("Loading...");
        await flush(35);

        expect(view.latest).toContain("Proofing…");
        expect(CROISSANT_FRAMES.proofing.some((f) => view.latest.includes(f))).toBe(true);
        expect(view.latest).not.toContain("◔");
    });

    it("renders folding croissant while streaming Thinking...", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(true);
        setGlobalStatus("Thinking...");
        await flush(35);

        expect(view.latest).toContain("Folding layers…");
        expect(CROISSANT_FRAMES.folding.some((f) => view.latest.includes(f))).toBe(true);
    });

    it("renders baking croissant while streaming Generating...", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(true);
        setGlobalStatus("Generating...");
        await flush(35);

        expect(view.latest).toContain("Baking…");
        expect(CROISSANT_FRAMES.baking.some((f) => view.latest.includes(f))).toBe(true);
        expect(view.latest).not.toContain("✦");
    });

    it("renders tool croissant while streaming Running: read_file", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(true);
        setGlobalStatus("Running: read_file");
        await flush(35);

        expect(view.latest).toContain("Baking · read_file");
        expect(CROISSANT_FRAMES.tool.some((f) => view.latest.includes(f))).toBe(true);
        expect(view.latest).not.toContain("ƒ");
    });

    it("animates proofing croissant while non-streaming Fetching models...", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(false);
        setGlobalStatus("Fetching models...");
        await flush(35);

        expect(view.latest).toContain("Fetching models...");
        expect(CROISSANT_FRAMES.proofing.some((f) => view.latest.includes(f))).toBe(true);

        const countBefore = view.frames.length;
        await flush(220);
        expect(view.frames.length).toBeGreaterThan(countBefore);
    });

    it("renders the split croissant for non-streaming Aborted with no X glyph", async () => {
        const view = await mountStatusBar();
        setGlobalIsStreaming(false);
        setGlobalStatus("Aborted");
        await flush(35);

        expect(view.latest).toContain("Aborted");
        expect(view.latest).toContain(CROISSANT_FRAMES.aborted[0]!);
        expect(view.latest).not.toContain("✖");
    });
});
