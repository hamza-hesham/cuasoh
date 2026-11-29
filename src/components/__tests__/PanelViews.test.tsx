import { afterEach, describe, it, expect, vi } from "vitest";
import React, { createRef } from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { ScrollViewRef } from "ink-scroll-view";
import { TasksView } from "../TasksView.js";
import { SubAgentsView } from "../SubAgentsView.js";
import { ShellTasksView } from "../ShellTasksView.js";

const mockTasks = vi.hoisted(() => [
    { id: "t1", name: "Audit authentication middleware and verify session token rotation across endpoints", status: "in-progress" as const },
    { id: "t2", name: "Fix footer layout", status: "completed" as const },
]);

const mockAgents = vi.hoisted(() => [
    {
        id: "agent-1",
        role: "Senior TypeScript Architecture Reviewer",
        permissions: "read-only" as const,
        status: "done" as const,
        startTime: Date.now() - 12000,
        endTime: Date.now(),
        currentTool: undefined,
        lastMessage: "Finished scanning 42 files across src/components and src/helpers without issues.",
        usage: { tokensIn: 14500, tokensOut: 2300, tokensCache: 8000, tokensCacheWrite: 1200, costUsd: 0.18, turns: 4 },
    },
]);

const mockShellTasks = vi.hoisted(() => [
    {
        id: "sh-1",
        owner: "main",
        shell: "bash",
        command: "npm run typecheck && npx vitest run src/components/__tests__/Footer.test.tsx",
        cwd: "/home/hamza/projects/lite-code/.worktrees/ui-tasks",
        status: "completed" as const,
        startTime: Date.now() - 8000,
        completedAt: Date.now(),
        exitCode: 0,
        output: "Test Files 1 passed (1)\nTests 3 passed (3) and everything succeeded cleanly across all checks",
    },
]);

vi.mock("../../state/SessionProvider.js", () => ({
    useSession: () => ({ session: { tasks: mockTasks }, updateSession: vi.fn() }),
}));

vi.mock("../../hooks/useSubAgents.js", () => ({
    useSubAgents: () => mockAgents,
}));

vi.mock("../../hooks/useShellTasks.js", () => ({
    useShellTasks: () => mockShellTasks,
}));

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

async function renderView(element: React.ReactElement, width: number, height = 28) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    let lastFrame = "";
    stdout.on("data", chunk => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });
    const instance = render(element, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n");
}

describe("TasksView, SubAgentsView, ShellTasksView terminal width compatibility", () => {
    it("renders TasksView cleanly within narrow width without exceeding columns", async () => {
        const ref = createRef<ScrollViewRef>() as React.RefObject<ScrollViewRef>;
        const lines = await renderView(<TasksView terminalHeight={28} terminalWidth={52} scrollRef={ref} />, 52);
        const text = lines.join("\n");
        expect(text).toContain("Tasks");
        expect(text).toContain("50%");
        expect(text).toContain("(Esc)");
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(52);
        }
    });

    it("renders SubAgentsView cleanly within narrow and wide widths", async () => {
        const ref = createRef<ScrollViewRef>() as React.RefObject<ScrollViewRef>;
        const narrowLines = await renderView(<SubAgentsView terminalHeight={28} terminalWidth={52} scrollRef={ref} />, 52);
        const narrowText = narrowLines.join("\n");
        expect(narrowText).toContain("Agents (0/1)");
        expect(narrowText).toContain("agent-1");
        expect(narrowText).toContain("(Esc)");
        for (const line of narrowLines) {
            expect(line.length).toBeLessThanOrEqual(52);
        }

        const wideLines = await renderView(<SubAgentsView terminalHeight={28} terminalWidth={120} scrollRef={ref} />, 120);
        const wideText = wideLines.join("\n");
        expect(wideText).toContain("Sub-Agents (0 running / 1 total)");
        expect(wideText).toContain("W: 1.2k");
        expect(wideText).toContain("$0.18");
    });

    it("renders ShellTasksView cleanly within narrow and wide widths", async () => {
        const ref = createRef<ScrollViewRef>() as React.RefObject<ScrollViewRef>;
        const narrowLines = await renderView(<ShellTasksView terminalHeight={28} terminalWidth={55} scrollRef={ref} />, 55);
        const narrowText = narrowLines.join("\n");
        expect(narrowText).toContain("Shell (0/1)");
        expect(narrowText).toContain("sh-1");
        expect(narrowText).toContain("exit:0");
        for (const line of narrowLines) {
            expect(line.length).toBeLessThanOrEqual(55);
        }

        const wideLines = await renderView(<ShellTasksView terminalHeight={28} terminalWidth={120} scrollRef={ref} />, 120);
        expect(wideLines.join("\n")).toContain("Shell Tasks (0 running / 1 total)");
    });
});
