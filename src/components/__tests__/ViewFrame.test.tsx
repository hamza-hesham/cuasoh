import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render, Text } from "ink";
import { PassThrough } from "stream";
import {
    clipText,
    computeViewLayout,
    computeVisibleRowWindow,
    fitFooterHints,
    formatScrollPosition,
    HighlightedText,
    splitHighlightSegments,
    ViewFrame,
    type ViewFrameProps,
} from "../ui/ViewFrame.js";
import { buildCroissantGrid, CROISSANT_GRID_STEP_X, CROISSANT_GRID_STEP_Y } from "../ui/CroissantBackdrop.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

async function renderFrame(props: ViewFrameProps) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: props.terminalWidth ?? 80, rows: props.terminalHeight ?? 24 });
    let lastOutput = "";
    stdout.on("data", (chunk) => { lastOutput += chunk.toString(); });

    const instance = render(<ViewFrame {...props} />, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();
    return {
        raw: lastOutput,
        text: lastOutput.replace(/\u001b\[[0-9;]*m/g, ""),
    };
}

describe("ViewFrame helpers", () => {
    it("computeViewLayout calculates standalone, embedded, and unbounded budgets", () => {
        const standalone = computeViewLayout({ terminalWidth: 120, terminalHeight: 30, hasSearch: true, hasFooter: true });
        expect(standalone).toEqual({ cardWidth: 96, padX: 2, innerWidth: 92, bodyMaxRows: 16 });

        const narrow = computeViewLayout({ terminalWidth: 44, terminalHeight: 20, hasSearch: false, hasFooter: true });
        expect(narrow).toEqual({ cardWidth: 44, padX: 1, innerWidth: 42, bodyMaxRows: 13 });

        const unbounded = computeViewLayout({ terminalWidth: 100, terminalHeight: 36, hasFooter: false, maxBodyRowsCap: null });
        expect(unbounded.bodyMaxRows).toBe(29);

        const embedded = computeViewLayout({ terminalWidth: 70, terminalHeight: 24, embedded: true, maxBodyRows: 10 });
        expect(embedded).toEqual({ cardWidth: 70, padX: 0, innerWidth: 70, bodyMaxRows: 10 });
    });

    it("computeVisibleRowWindow keeps section headers above focus and trims orphan edges", () => {
        const rows = [
            { kind: "header", id: "h1" },
            { kind: "item", id: "a" },
            { kind: "spacer", id: "s1" },
            { kind: "header", id: "h2" },
            { kind: "item", id: "b" },
            { kind: "item", id: "c" },
            { kind: "spacer", id: "s2" },
            { kind: "header", id: "h3" },
            { kind: "item", id: "d" },
        ];
        // Focused on 'b' (row 4) with 4 visible rows keeps h2 above it and avoids trailing spacer/header.
        const win = computeVisibleRowWindow(rows, 4, 4);
        expect(win.startRow).toBe(3);
        expect(rows[win.startRow]?.kind).toBe("header");
        expect(rows[win.endRow - 1]?.kind).toBe("item");

        expect(computeVisibleRowWindow([], 0, 5)).toEqual({ startRow: 0, endRow: 0 });
        expect(computeVisibleRowWindow(["x", "y", "z"], 1, 0)).toEqual({ startRow: 0, endRow: 0 });
    });

    it("clips text, fits footer hints within budget, formats scroll position, and splits highlight tokens", () => {
        expect(clipText("abcdef", 4)).toBe("abc…");
        expect(clipText("ab", 4)).toBe("ab");
        expect(clipText("ab", 1)).toBe("…");
        expect(clipText("ab", 0)).toBe("");

        const fitted = fitFooterHints(
            [
                { key: "↑↓", label: "move" },
                { key: "Enter", label: "select" },
                { key: "Esc", label: "close" },
            ],
            22,
        );
        expect(fitted.map((h) => h.key)).toEqual(["↑↓", "Enter"]);

        expect(formatScrollPosition(2, 10, false, false)).toBe("");
        expect(formatScrollPosition(2, 10, true, true)).toBe("↑↓ 3/10");

        expect(splitHighlightSegments("Claude Sonnet 4", ["sonnet", "4"])).toEqual([
            { text: "Claude ", match: false },
            { text: "Sonnet", match: true },
            { text: " ", match: false },
            { text: "4", match: true },
        ]);
    });
});

describe("ViewFrame component", () => {
    it("renders horizontal-only borders, inline tabs, search bar, render-prop layout, and fitted footer", async () => {
        const { text } = await renderFrame({
            title: "Settings",
            titleMeta: "(global)",
            tabs: [
                { id: "context", label: "Context" },
                { id: "models", label: "Models" },
                { id: "general", label: "General" },
            ],
            activeTabId: "models",
            search: { query: "comp", placeholder: "filter settings…", countText: "2/8" },
            footerHints: [
                { key: "↑↓", label: "option" },
                { key: "Enter", label: "change" },
                { key: "Esc", label: "close" },
            ],
            footerRight: "↓ 1/8",
            terminalWidth: 80,
            terminalHeight: 24,
            children: ({ innerWidth }) => <Text>Body width: {innerWidth}</Text>,
        });

        expect(text).not.toContain("│");
        expect(text).toContain("Settings (global)");
        expect(text).toContain("Context");
        expect(text).toContain("Models");
        expect(text).toContain("/ comp█");
        expect(text).toContain("2/8");
        expect(text).toContain("Body width: 76");
        expect(text).toContain("↓ 1/8");
    });

    it("collapses tabs to compact <tabHintKey>: <label> on narrow terminals and supports custom headerRight", async () => {
        const compact = await renderFrame({
            title: "Settings",
            tabs: [
                { id: "context", label: "Context" },
                { id: "permissions", label: "Permissions" },
            ],
            activeTabId: "permissions",
            tabHintKey: "←→",
            terminalWidth: 30,
            terminalHeight: 20,
            children: <Text>Item</Text>,
        });
        expect(compact.text).toContain("←→: Permissions");

        const custom = await renderFrame({
            title: "Stats",
            headerRight: <Text>7d</Text>,
            embedded: true,
            terminalWidth: 50,
            terminalHeight: 20,
            children: <HighlightedText text="Token usage" tokens={["usage"]} selected />,
        });
        expect(custom.text).toContain("Stats");
        expect(custom.text).toContain("7d");
        expect(custom.text).toContain("Token usage");
    });

    it("dims idle search slash when active is false and query is empty, but highlights when active or filtered", async () => {
        const idle = await renderFrame({
            title: "Sessions",
            search: { query: "", active: false, placeholder: "press / to filter…", countText: "3" },
            terminalWidth: 60,
            terminalHeight: 20,
            children: <Text>Item</Text>,
        });
        const active = await renderFrame({
            title: "Sessions",
            search: { query: "", active: true, placeholder: "press / to filter…", countText: "3" },
            terminalWidth: 60,
            terminalHeight: 20,
            children: <Text>Item</Text>,
        });
        const filtered = await renderFrame({
            title: "Sessions",
            search: { query: "auth", active: false, placeholder: "press / to filter…", countText: "1/3" },
            terminalWidth: 60,
            terminalHeight: 20,
            children: <Text>Item</Text>,
        });

        expect(idle.text).toContain("/ press / to filter…");
        expect(idle.text).not.toContain("█");
        expect(active.text).toContain("/ █");
        expect(filtered.text).toContain("/ auth");
        expect(filtered.text).not.toContain("█");

        // When ANSI styling is emitted, idle '/' must not be bold while active/filtered '/' are bold.
        const idleSlashLine = idle.raw.split("\n").find((l) => l.includes("press / to filter")) ?? "";
        const activeSlashLine = active.raw.split("\n").find((l) => l.includes("█")) ?? "";
        const filteredSlashLine = filtered.raw.split("\n").find((l) => l.includes("auth")) ?? "";
        if (idle.raw !== idle.text) {
            const idlePrefix = idleSlashLine.slice(0, idleSlashLine.indexOf("/"));
            const activePrefix = activeSlashLine.slice(0, activeSlashLine.indexOf("/"));
            const filteredPrefix = filteredSlashLine.slice(0, filteredSlashLine.indexOf("/"));
            expect(idlePrefix).not.toMatch(/\u001b\[(?:[0-9;]*;)?1(?:;[0-9;]*)?m/);
            expect(activePrefix).toMatch(/\u001b\[(?:[0-9;]*;)?1(?:;[0-9;]*)?m/);
            expect(filteredPrefix).toMatch(/\u001b\[(?:[0-9;]*;)?1(?:;[0-9;]*)?m/);
            expect(idlePrefix).not.toBe(activePrefix);
        }
    });

    it("renders dimmed tilted half-block croissants behind standalone ViewFrame and respects backdrop=false, embedded, and tight viewports", async () => {
        const withBackdrop = await renderFrame({
            title: "Effort",
            maxWidth: 68,
            footerHints: [{ key: "Esc", label: "close" }],
            terminalWidth: 120,
            terminalHeight: 30,
            children: <Text>  high</Text>,
        });
        const withoutBackdrop = await renderFrame({
            title: "Effort",
            maxWidth: 68,
            backdrop: false,
            footerHints: [{ key: "Esc", label: "close" }],
            terminalWidth: 120,
            terminalHeight: 30,
            children: <Text>  high</Text>,
        });
        const embedded = await renderFrame({
            title: "Effort",
            embedded: true,
            footerHints: [{ key: "Esc", label: "close" }],
            terminalWidth: 120,
            terminalHeight: 30,
            children: <Text>  high</Text>,
        });
        // Card height for 3 body lines + 6 chrome rows = 9; terminalHeight=10 => canvasHeight=9 => zero free rows.
        const tight = await renderFrame({
            title: "Effort",
            footerHints: [{ key: "Esc", label: "close" }],
            terminalWidth: 60,
            terminalHeight: 10,
            children: (
                <>
                    <Text>  low</Text>
                    <Text>  medium</Text>
                    <Text>  high</Text>
                </>
            ),
        });

        const halfBlockRe = /[▀▄▓]/;
        expect(halfBlockRe.test(withBackdrop.text)).toBe(true);
        expect(withBackdrop.text).not.toContain("█");
        expect(halfBlockRe.test(withoutBackdrop.text)).toBe(false);
        expect(halfBlockRe.test(embedded.text)).toBe(false);
        expect(halfBlockRe.test(tight.text)).toBe(false);

        const lines = withBackdrop.text.split("\n");
        expect(lines.length).toBeLessThanOrEqual(29);
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(120);
        }
        // No croissant glyphs leak into the interior of the card itself (the row with "high" inside the card bounds).
        const highLine = lines.find((l) => l.includes("high")) ?? "";
        const leftPad = Math.floor((120 - 68) / 2);
        const cardSlice = highLine.slice(leftPad, leftPad + 68);
        expect(halfBlockRe.test(cardSlice)).toBe(false);
        expect(withBackdrop.text).not.toContain("│");

        // Tight viewport preserves top and bottom borders without overflow.
        const tightLines = tight.text.split("\n");
        expect(tightLines.length).toBeLessThanOrEqual(9);
        expect(tightLines[0]).toMatch(/^─+$/);
        expect(tightLines[tightLines.length - 1]).toMatch(/^─+$/);

        // Under ANSI color output, backdrop uses subdued truecolor tones without white (37m) or old slate fills.
        if (withBackdrop.raw !== withBackdrop.text) {
            const rawArtLine = withBackdrop.raw.split("\n").find((l) => halfBlockRe.test(l)) ?? "";
            expect(rawArtLine).toMatch(/\u001b\[38;2;/);
            expect(rawArtLine).not.toContain("\u001b[37m");
            expect(rawArtLine).not.toMatch(/48;2;(30;41;59|38;43;54|22;53;68)m/);
        }

        // Staggered grid repeats horizontally every CROISSANT_GRID_STEP_X and shifts alternate rows by half a step.
        const grid = buildCroissantGrid(120, 24, null);
        expect(grid).toHaveLength(24);
        const row0HasGlyph = grid[0]!.some((c) => c !== null);
        const rowNextBandHasGlyph = grid[CROISSANT_GRID_STEP_Y]!.some((c) => c !== null);
        expect(row0HasGlyph).toBe(true);
        expect(rowNextBandHasGlyph).toBe(true);
        // Same pattern repeats every CROISSANT_GRID_STEP_X columns on row 0.
        for (let x = 2; x < 22; x++) {
            expect(grid[0]![x]?.glyph).toBe(grid[0]![x + CROISSANT_GRID_STEP_X]?.glyph);
        }
    });
});
