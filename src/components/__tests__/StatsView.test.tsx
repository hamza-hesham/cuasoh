import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import { StatsView } from "../StatsView.js";
import type { UsageLedgerEvent } from "../../state/usageStore.js";

const inputHandlers = vi.hoisted(() => new Set<(input: string, key: Key) => void>());

vi.mock("ink", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ink")>();
    const react = await import("react");
    return {
        ...actual,
        useInput: (handler: (input: string, key: Key) => void) => {
            react.useEffect(() => {
                inputHandlers.add(handler);
                return () => {
                    inputHandlers.delete(handler);
                };
            }, [handler]);
        },
    };
});

const usageMockState = vi.hoisted(() => ({
    events: [] as UsageLedgerEvent[],
    readCalls: 0,
    exportPath: "/home/tester/.lite-code/usage/export-2026-12-30.json",
    exportFailMessage: null as string | null,
    listeners: new Set<() => void>(),
    version: 0,
}));

const readUsageEventsMock = vi.hoisted(() =>
    vi.fn(async (options?: { since?: Date; sessionId?: string }) => {
        usageMockState.readCalls += 1;
        const sinceMs = options?.since?.getTime();
        const sessionId = options?.sessionId;
        return usageMockState.events.filter((ev) => {
            if (sessionId && ev.sessionId !== sessionId) return false;
            const ts = Date.parse(ev.ts);
            if (sinceMs !== undefined && ts < sinceMs) return false;
            return true;
        });
    }),
);

const exportUsageSnapshotMock = vi.hoisted(() =>
    vi.fn(async (_data: unknown) => {
        if (usageMockState.exportFailMessage) {
            throw new Error(usageMockState.exportFailMessage);
        }
        return usageMockState.exportPath;
    }),
);

vi.mock("../../state/usageStore.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../state/usageStore.js")>();
    return {
        ...actual,
        readUsageEvents: readUsageEventsMock,
        exportUsageSnapshot: exportUsageSnapshotMock,
        usageStore: {
            getSnapshot: () => usageMockState.version,
            subscribe: (listener: () => void) => {
                usageMockState.listeners.add(listener);
                return () => {
                    usageMockState.listeners.delete(listener);
                };
            },
        },
    };
});

const cleanup: Array<() => void> = [];

function stripAnsi(value: string): string {
    return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function makeSampleEvents(now = new Date()): UsageLedgerEvent[] {
    const isoDaysAgo = (days: number, hourOffset = 0) => {
        const d = new Date(now.getTime() - days * 86_400_000 - hourOffset * 3_600_000);
        return d.toISOString();
    };

    return [
        {
            v: 1,
            kind: "llm",
            ts: isoDaysAgo(0, 1),
            sessionId: "sess-active",
            projectPath: "/home/tester/projects/lite-code",
            source: "chat",
            provider: "anthropic",
            model: "claude-sonnet-4",
            tokensIn: 1200,
            tokensOut: 400,
            tokensCacheRead: 2400,
            tokensCacheWrite: 300,
            tokensReasoning: 150,
            costUsd: 0.042,
            cacheSavingsUsd: 0.015,
            costSource: "catalog",
            durationMs: 1200,
            ttftMs: 250,
        },
        {
            v: 1,
            kind: "llm",
            ts: isoDaysAgo(2, 0),
            sessionId: "sess-other",
            projectPath: "/home/tester/projects/api-server",
            source: "subagent",
            provider: "openai",
            model: "gpt-5.2",
            tokensIn: 800,
            tokensOut: 300,
            tokensCacheRead: 500,
            tokensCacheWrite: 0,
            costUsd: 0.021,
            costSource: "catalog",
            durationMs: 900,
            ttftMs: 180,
        },
        {
            v: 1,
            kind: "llm",
            ts: isoDaysAgo(15, 0),
            sessionId: "sess-15d",
            projectPath: "/home/tester/projects/monthly-job",
            source: "compaction",
            provider: "ollama",
            model: "qwen3:32b",
            tokensIn: 5000,
            tokensOut: 1000,
            tokensCacheRead: 0,
            tokensCacheWrite: 0,
            costSource: "unpriced",
            durationMs: 2100,
        },
        {
            v: 1,
            kind: "llm",
            ts: isoDaysAgo(60, 0),
            sessionId: "sess-old",
            projectPath: "/home/tester/projects/legacy-app",
            source: "title",
            provider: "openrouter",
            model: "deepseek-r1",
            tokensIn: 300,
            tokensOut: 100,
            tokensCacheRead: 0,
            tokensCacheWrite: 0,
            costUsd: 0.005,
            costSource: "catalog",
            durationMs: 600,
        },
        {
            v: 1,
            kind: "tool",
            ts: isoDaysAgo(0, 1),
            sessionId: "sess-active",
            projectPath: "/home/tester/projects/lite-code",
            toolName: "read_file",
            status: "success",
            durationMs: 45,
        },
        {
            v: 1,
            kind: "tool",
            ts: isoDaysAgo(0, 1),
            sessionId: "sess-active",
            projectPath: "/home/tester/projects/lite-code",
            toolName: "run_shell",
            status: "denied",
            durationMs: 12,
            classifierTier: "llm",
            classifierCategory: "destructive",
            guardAction: "deny",
        },
    ];
}

function makeManyModelEvents(count: number, now = new Date()): UsageLedgerEvent[] {
    return Array.from({ length: count }, (_, idx) => ({
        v: 1 as const,
        kind: "llm" as const,
        ts: new Date(now.getTime() - idx * 60_000).toISOString(),
        sessionId: "sess-active",
        projectPath: `/home/tester/projects/project-${idx}`,
        source: "chat" as const,
        provider: idx % 2 === 0 ? "openai" : "anthropic",
        model: `model-entry-${String(idx + 1).padStart(2, "0")}`,
        tokensIn: 1000 + idx * 10,
        tokensOut: 250 + idx,
        tokensCacheRead: 400,
        tokensCacheWrite: 0,
        costUsd: 0.01 * (count - idx),
        costSource: "catalog" as const,
        durationMs: 800,
        ttftMs: 200,
    }));
}

const flush = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
    usageMockState.events = makeSampleEvents();
    usageMockState.readCalls = 0;
    usageMockState.exportPath = "/home/tester/.lite-code/usage/export-2026-12-30.json";
    usageMockState.exportFailMessage = null;
    usageMockState.version = 0;

    readUsageEventsMock.mockImplementation(async (options?: { since?: Date; sessionId?: string }) => {
        usageMockState.readCalls += 1;
        const sinceMs = options?.since?.getTime();
        const sessionId = options?.sessionId;
        return usageMockState.events.filter((ev) => {
            if (sessionId && ev.sessionId !== sessionId) return false;
            const ts = Date.parse(ev.ts);
            if (sinceMs !== undefined && ts < sinceMs) return false;
            return true;
        });
    });

    exportUsageSnapshotMock.mockImplementation(async () => {
        if (usageMockState.exportFailMessage) {
            throw new Error(usageMockState.exportFailMessage);
        }
        return usageMockState.exportPath;
    });
});

afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    inputHandlers.clear();
    usageMockState.listeners.clear();
});

async function mountStatsView(options: {
    activeSessionId?: string;
    initialTimeframe?: "session" | "today" | "7d" | "30d" | "all";
    onClose?: () => void;
    terminalWidth?: number;
    terminalHeight?: number;
} = {}) {
    const terminalWidth = options.terminalWidth ?? 100;
    const terminalHeight = options.terminalHeight ?? 28;
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: terminalWidth, rows: terminalHeight });

    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });

    const onClose = options.onClose ?? vi.fn();
    const makeEl = (overrides: Partial<typeof options> = {}) => {
        const merged = { ...options, ...overrides };
        return (
            <StatsView
                activeSessionId={merged.activeSessionId ?? "sess-active"}
                initialTimeframe={merged.initialTimeframe ?? "7d"}
                onClose={onClose}
                terminalWidth={merged.terminalWidth ?? terminalWidth}
                terminalHeight={merged.terminalHeight ?? terminalHeight}
            />
        );
    };

    const instance = render(makeEl(), { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush(60);

    const press = async (input = "", key: Partial<Key> = {}) => {
        for (const handler of [...inputHandlers]) {
            handler(input, key as Key);
        }
        await flush(60);
    };

    return {
        onClose,
        rawOutput: () => lastFrame,
        output: () => stripAnsi(lastFrame),
        lines: () => stripAnsi(lastFrame).split("\n"),
        press,
        rerender: async (overrides: Partial<typeof options>) => {
            instance.rerender(makeEl(overrides));
            await flush(60);
        },
    };
}

describe("StatsView", () => {
    it("renders populated stats across Overview, Models, Sources, Projects, and Tools tabs", async () => {
        const view = await mountStatsView({ terminalWidth: 120, terminalHeight: 35 });

        const overviewText = view.output();
        expect(overviewText).toContain("Usage & Stats");
        expect(overviewText).toContain("1:Session  2:Today  3:7d  4:30d  5:All");
        expect(overviewText).toContain("Summary");
        expect(overviewText).toContain("Spend:");
        expect(overviewText).toContain("Tokens:");
        expect(overviewText).toContain("Activity:");
        expect(overviewText).toContain("Perf:");
        expect(overviewText).toContain("Mon");
        expect(overviewText).toContain("Less");
        expect(overviewText).toContain("More");
        expect(overviewText).toContain("Top Models");
        expect(overviewText).toContain("claude-sonnet-4");
        expect(overviewText).toContain("By Source");
        expect(overviewText).toContain("Main Chat");

        // Switch through Models -> Sources -> Projects -> Tools -> Overview
        await view.press("", { rightArrow: true });
        const modelsText = view.output();
        expect(modelsText).toContain("Models (2)");
        expect(modelsText).toContain("claude-sonnet-4 [anthropic]");
        expect(modelsText).toContain("gpt-5.2 [openai]");
        expect(modelsText).toContain("Providers (2)");

        await view.press("", { tab: true });
        const sourcesText = view.output();
        expect(sourcesText).toContain("Spend & Tokens by Source");
        expect(sourcesText).toContain("Main Chat");
        expect(sourcesText).toContain("Sub-Agents");

        await view.press("", { rightArrow: true });
        const projectsText = view.output();
        expect(projectsText).toContain("Projects (2)");
        expect(projectsText).toContain("lite-code");
        expect(projectsText).toContain("api-server");

        await view.press("", { rightArrow: true });
        const toolsText = view.output();
        expect(toolsText).toContain("Tool Executions");
        expect(toolsText).toContain("Top Tools");
        expect(toolsText).toContain("read_file");
        expect(toolsText).toContain("run_shell");
        expect(toolsText).toContain("Shell Classifier (1 guarded calls)");
        expect(toolsText).toContain("destructive:1");

        // Wrap forward back to Overview, and Shift+Tab / Left arrow backwards to Tools
        await view.press("", { tab: true });
        expect(view.output()).toContain("Summary");

        await view.press("", { tab: true, shift: true });
        expect(view.output()).toContain("Tool Executions");

        await view.press("", { leftArrow: true });
        expect(view.output()).toContain("Projects (2)");
    });

    it("switches timeframes with 1-5 and t, and shows empty timeframe state", async () => {
        const view = await mountStatsView({
            activeSessionId: "sess-active",
            initialTimeframe: "7d",
            terminalWidth: 100,
            terminalHeight: 28,
        });

        // 7d includes lite-code + api-server (2 models)
        await view.press("", { rightArrow: true });
        expect(view.output()).toContain("Models (2)");

        // 4 -> 30d adds qwen3:32b (3 models)
        await view.press("4");
        expect(view.output()).toContain("Models (3)");

        // 5 -> all adds deepseek-r1 (4 models)
        await view.press("5");
        expect(view.output()).toContain("Models (4)");

        // t cycles from all -> session (only claude-sonnet-4)
        await view.press("t");
        expect(view.output()).toContain("Models (1)");
        expect(view.output()).toContain("claude-sonnet-4");

        // 2 -> today
        await view.press("2");
        expect(view.output()).toContain("Models (1)");

        // 3 -> 7d
        await view.press("3");
        expect(view.output()).toContain("Models (2)");

        // Empty dataset renders empty state on Overview and other tabs
        usageMockState.events = [];
        await view.press("r");
        expect(view.output()).toContain("No model requests recorded for this timeframe.");

        await view.press("", { leftArrow: true });
        expect(view.output()).toContain("No usage events recorded for this timeframe yet.");

        await view.press("1");
        expect(view.output()).toContain("No usage events recorded for this timeframe yet.");
    });

    it("supports export (e), refresh (r), and close (Esc and q)", async () => {
        const onClose = vi.fn();
        const view = await mountStatsView({ onClose, terminalWidth: 80, terminalHeight: 24 });

        await view.press("e");
        expect(exportUsageSnapshotMock).toHaveBeenCalledTimes(1);
        expect(exportUsageSnapshotMock.mock.calls[0]?.[0]).toMatchObject({
            timeframe: "7d",
            sessionId: "sess-active",
        });
        expect(view.output()).toContain("Exported to");
        // Verify total lines stay within terminalHeight even with exportNote visible
        expect(view.lines().length).toBeLessThanOrEqual(24);

        // Refresh clears exportNote and re-reads events
        const readsBefore = usageMockState.readCalls;
        await view.press("r");
        expect(usageMockState.readCalls).toBe(readsBefore + 1);
        expect(view.output()).not.toContain("Exported to");

        // Esc closes
        await view.press("", { escape: true });
        expect(onClose).toHaveBeenCalledTimes(1);

        // q closes
        await view.press("q");
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("clamps scrolling safely on ↑, ↓, PageUp, PageDown without blanking the viewport", async () => {
        usageMockState.events = makeManyModelEvents(24);
        const view = await mountStatsView({ terminalWidth: 80, terminalHeight: 24 });

        // Switch to Models tab which has 24 multi-line model entries (> viewport height)
        await view.press("", { rightArrow: true });
        expect(view.output()).toContain("Models (24)");
        expect(view.output()).toContain("model-entry-01");
        const topFooter = view.lines().find((l) => l.includes("Esc close")) ?? "";
        expect(topFooter.trimEnd()).toMatch(/↓$/);
        expect(topFooter.trimEnd()).not.toMatch(/↑↓$/);

        // Scroll one step down -> both ↑ and ↓ should appear in footerRight
        await view.press("", { downArrow: true });
        const midFooter = view.lines().find((l) => l.includes("Esc close")) ?? "";
        expect(midFooter.trimEnd()).toMatch(/↑↓$/);

        // Overscroll far past the bottom using PageDown and Down arrows
        for (let i = 0; i < 20; i++) {
            await view.press("", { pageDown: true });
        }
        for (let i = 0; i < 10; i++) {
            await view.press("", { downArrow: true });
        }

        const atBottom = view.output();
        // Providers section is at the very bottom of ModelsTab and must remain visible (never blanked!)
        expect(atBottom).toContain("Providers (2)");
        const bottomFooter = view.lines().find((l) => l.includes("Esc close")) ?? "";
        expect(bottomFooter.trimEnd()).toMatch(/↑$/);
        expect(bottomFooter.trimEnd()).not.toMatch(/↓$/);

        // Now scroll back up to top with PageUp + Up arrows
        for (let i = 0; i < 20; i++) {
            await view.press("", { pageUp: true });
        }
        await view.press("", { upArrow: true });

        const atTop = view.output();
        expect(atTop).toContain("Models (24)");
        expect(atTop).toContain("model-entry-01");
        const resetFooter = view.lines().find((l) => l.includes("Esc close")) ?? "";
        expect(resetFooter.trimEnd()).toMatch(/↓$/);
        expect(resetFooter.trimEnd()).not.toMatch(/↑↓$/);
    });

    it("maintains ViewFrame invariants at 120x35, 80x24, and 60x20 (and compact mode < 54 innerWidth)", async () => {
        usageMockState.events = makeManyModelEvents(15);

        const geometries: Array<[number, number]> = [
            [120, 35],
            [80, 24],
            [60, 20],
        ];

        for (const [cols, rows] of geometries) {
            const view = await mountStatsView({ terminalWidth: cols, terminalHeight: rows });
            const text = view.output();
            const lines = view.lines();

            expect(text).not.toContain("│");
            expect(lines.length).toBeLessThanOrEqual(rows);
            for (const line of lines) {
                expect(line.length).toBeLessThanOrEqual(cols);
            }
            expect(text).toContain("Esc close");

            if (cols === 120) {
                expect(text).toContain("Usage & Stats");
                expect(text).toContain("Overview  Models  Sources  Projects  Tools");
                expect(text).toContain("1:Session  2:Today  3:7d  4:30d  5:All");
                expect(text).toContain("r refresh");
                expect(text).toContain("e export");
            }
            if (cols === 80) {
                expect(text).toContain("Usage & Stats");
                expect(text).toContain("Overview  Models  Sources  Projects  Tools");
            }
            if (cols === 60) {
                expect(text).toContain("Tab: Overview");
                expect(text).toContain("←→/Tab section");
                expect(text).toContain("1-5/t range");
                expect(text).toContain("Esc close");
            }
        }

        // Very narrow (< 54 innerWidth) switches title to 'Stats' and omits timeframe numbers
        const veryNarrow = await mountStatsView({ terminalWidth: 50, terminalHeight: 20 });
        const veryNarrowText = veryNarrow.output();
        expect(veryNarrowText).toContain("Stats");
        expect(veryNarrowText).not.toContain("Usage & Stats");
        expect(veryNarrowText).toContain("Session  Today  7d  30d  All");
        expect(veryNarrowText).not.toContain("1:Session");
        expect(veryNarrowText).toContain("Esc close");
        expect(veryNarrow.lines().length).toBeLessThanOrEqual(20);
        for (const line of veryNarrow.lines()) {
            expect(line.length).toBeLessThanOrEqual(50);
        }
    });
});
