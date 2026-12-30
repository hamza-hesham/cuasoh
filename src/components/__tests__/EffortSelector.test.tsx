import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import { EffortSelector, type EffortSelectorProps } from "../EffortSelector.js";

const inputHandlers = vi.hoisted(() => new Set<(input: string, key: Key) => void>());

vi.mock("ink", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ink")>();
    const react = await import("react");
    return {
        ...actual,
        useInput: (handler: (input: string, key: Key) => void) => {
            react.useEffect(() => {
                inputHandlers.add(handler);
                return () => { inputHandlers.delete(handler); };
            }, [handler]);
        },
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    inputHandlers.clear();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

async function mountSelector(options: Partial<EffortSelectorProps> & { options: readonly string[] }) {
    const stdout = new PassThrough();
    const cols = options.terminalWidth ?? 80;
    const rows = options.terminalHeight ?? 24;
    Object.assign(stdout, { columns: cols, rows });
    let lastOutput = "";
    let captureBuffer: string | null = null;
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (captureBuffer !== null) {
            captureBuffer += str;
        } else {
            lastOutput += str;
        }
    });

    const onSelect = options.onSelect ?? vi.fn();
    const onCancel = options.onCancel ?? vi.fn();

    const makeEl = (overrides: Partial<EffortSelectorProps> = {}) => {
        const merged = { ...options, ...overrides };
        return (
            <EffortSelector
                options={merged.options}
                currentEffort={merged.currentEffort}
                terminalWidth={merged.terminalWidth ?? cols}
                terminalHeight={merged.terminalHeight ?? rows}
                onSelect={onSelect}
                onCancel={onCancel}
            />
        );
    };

    const instance = render(makeEl(), { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();

    const press = async (input = "", key: Partial<Key> = {}) => {
        captureBuffer = "";
        for (const handler of [...inputHandlers]) handler(input, key as Key);
        await flush();
        if (captureBuffer.length > 0) {
            lastOutput = captureBuffer;
        }
        captureBuffer = null;
    };

    return {
        onSelect,
        onCancel,
        rawOutput: () => lastOutput,
        output: () => lastOutput.replace(/\u001b\[[0-9;]*m/g, ""),
        update: async (overrides: Partial<EffortSelectorProps>) => {
            captureBuffer = "";
            instance.rerender(makeEl(overrides));
            await flush();
            if (captureBuffer.length > 0) {
                lastOutput = captureBuffer;
            }
            captureBuffer = null;
        },
        press,
        pressKey: async (key: Partial<Key>, times = 1) => {
            for (let i = 0; i < times; i++) await press("", key);
        },
    };
}

describe("EffortSelector", () => {
    const levels = ["low", "medium", "high", "xhigh"];

    it("auto-focuses currentEffort with inline dot and right-aligned current label", async () => {
        const view = await mountSelector({
            options: levels,
            currentEffort: "high",
        });

        const text = view.output();
        const lines = text.split("\n");
        const highLine = lines.find((l) => l.includes("high")) ?? "";
        expect(text).toContain("Select reasoning effort");
        expect(highLine).toContain("› high ●");
        expect(highLine).toContain("current");

        for (const other of ["low", "medium", "xhigh"]) {
            const line = lines.find((l) => new RegExp(`\\b${other}\\b`).test(l)) ?? "";
            expect(line).toContain(`  ${other}`);
            expect(line).not.toContain("●");
            expect(line).not.toContain("current");
        }
    });

    it("navigates with up/down arrows, Ctrl+P/Ctrl+N, and PageUp/PageDown without wrapping", async () => {
        const view = await mountSelector({
            options: levels,
            currentEffort: "low",
        });

        expect(view.output()).toContain("› low ●");

        await view.pressKey({ upArrow: true });
        expect(view.output()).toContain("› low ●");

        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› medium");

        await view.press("n", { ctrl: true });
        expect(view.output()).toContain("› high");

        await view.press("p", { ctrl: true });
        expect(view.output()).toContain("› medium");

        await view.pressKey({ pageDown: true });
        expect(view.output()).toContain("› xhigh");

        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› xhigh");

        await view.pressKey({ pageUp: true });
        expect(view.output()).toContain("› low ●");
    });

    it("cycles with Tab and Shift+Tab including wrap-around", async () => {
        const view = await mountSelector({
            options: levels,
            currentEffort: "low",
        });

        expect(view.output()).toContain("› low ●");

        // Shift+Tab from first wraps to last.
        await view.pressKey({ tab: true, shift: true });
        expect(view.output()).toContain("› xhigh");

        // Tab from last wraps to first.
        await view.pressKey({ tab: true });
        expect(view.output()).toContain("› low ●");

        await view.pressKey({ tab: true }, 2);
        expect(view.output()).toContain("› high");
    });

    it("selects highlighted option on Enter and cancels on Esc", async () => {
        const view = await mountSelector({
            options: levels,
            currentEffort: "medium",
        });

        await view.pressKey({ downArrow: true });
        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenCalledTimes(1);
        expect(view.onSelect).toHaveBeenCalledWith("high");

        await view.pressKey({ escape: true });
        expect(view.onCancel).toHaveBeenCalledTimes(1);
    });

    it("renders empty options state with Esc close footer hint and ignores Enter/Tab", async () => {
        const view = await mountSelector({
            options: [],
        });

        const text = view.output();
        expect(text).toContain("Select reasoning effort");
        expect(text).toContain("This model does not support reasoning effort levels.");
        expect(text).toContain("Esc close");
        expect(text).not.toContain("Enter select");
        expect(text).not.toContain("Tab cycle");

        await view.pressKey({ tab: true });
        await view.pressKey({ return: true });
        expect(view.onSelect).not.toHaveBeenCalled();

        await view.pressKey({ escape: true });
        expect(view.onCancel).toHaveBeenCalledTimes(1);
    });

    it("windows long lists cleanly and shows scroll position in footerRight", async () => {
        const manyEfforts = Array.from({ length: 20 }, (_, i) => `level-${i + 1}`);
        const view = await mountSelector({
            options: manyEfforts,
            currentEffort: "level-1",
            terminalWidth: 80,
            terminalHeight: 24,
        });

        const initialText = view.output();
        expect(initialText).toContain("↓ 1/20");

        await view.pressKey({ downArrow: true }, 10);
        const midText = view.output();
        expect(midText).toContain("› level-11");
        expect(midText).toContain("↑↓ 11/20");

        await view.pressKey({ downArrow: true }, 9);
        const endText = view.output();
        expect(endText).toContain("› level-20");
        expect(endText).toContain("↑ 20/20");
    });

    it.each([
        { cols: 120, rows: 35 },
        { cols: 80, rows: 24 },
        { cols: 60, rows: 20 },
    ])("satisfies ViewFrame invariants at $cols×$rows", async ({ cols, rows }) => {
        const manyEfforts = Array.from({ length: 25 }, (_, i) =>
            i === 0 ? "extremely-long-reasoning-effort-level-name-that-must-clip-cleanly" : `effort-${i + 1}`,
        );
        const view = await mountSelector({
            options: manyEfforts,
            currentEffort: manyEfforts[0],
            terminalWidth: cols,
            terminalHeight: rows,
        });

        const text = view.output();
        const lines = text.split("\n");

        expect(text).not.toContain("│");
        expect(text).not.toContain("┌");
        expect(text).not.toContain("╭");
        expect(text).toContain("─");
        expect(text).toContain("Esc close");
        expect(text).toContain("↓ 1/25");
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(cols);
        }
    });
});
