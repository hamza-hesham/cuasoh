import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";

const mockState = vi.hoisted(() => ({
    tasks: [] as Array<{ id: string; name: string; status: string }>,
    agents: [] as Array<{ id: string; status: string }>,
    shellTasks: [] as Array<{ id: string; status: string }>,
}));

vi.mock("../../state/SessionProvider.js", () => ({
    useSession: () => ({ session: { tasks: mockState.tasks }, updateSession: vi.fn() }),
}));

vi.mock("../../hooks/useSubAgents.js", () => ({
    useSubAgents: () => mockState.agents,
}));

vi.mock("../../hooks/useShellTasks.js", () => ({
    useShellTasks: () => mockState.shellTasks,
}));

import StatusBar, { resetStatusBarTimer } from "../StatusBar.js";
import { UIProvider } from "../../state/UIProvider.js";

const cleanup: Array<() => void> = [];
beforeEach(() => {
    mockState.tasks = [];
    mockState.agents = [];
    mockState.shellTasks = [];
});
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    resetStatusBarTimer();
});

const flush = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (str: string) => str.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");

async function renderStatusBar() {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: 100, rows: 24 });
    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = stripAnsi(str);
        }
    });
    const instance = render(
        <UIProvider>
            <StatusBar />
        </UIProvider>,
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame;
}

describe("StatusBar active counters", () => {
    it("hides all counters when nothing is running", async () => {
        const output = await renderStatusBar();
        expect(output).not.toContain("Tasks:");
        expect(output).not.toContain("Shell:");
        expect(output).not.toContain("Sub-Agents:");
    });

    it("ignores non-active tasks, shell tasks, and sub-agents", async () => {
        mockState.tasks = [{ id: "t1", name: "done", status: "completed" }];
        mockState.shellTasks = [{ id: "sh1", status: "completed" }];
        mockState.agents = [{ id: "a1", status: "done" }];

        const output = await renderStatusBar();
        expect(output).not.toContain("Tasks:");
        expect(output).not.toContain("Shell:");
        expect(output).not.toContain("Sub-Agents:");
    });

    it("shows only the counters with active items and their shortcuts", async () => {
        mockState.tasks = [{ id: "t1", name: "work", status: "in-progress" }];
        const tasksOnly = await renderStatusBar();
        expect(tasksOnly).toContain("Tasks: 1 (Ctrl+T)");
        expect(tasksOnly).not.toContain("Shell:");
        expect(tasksOnly).not.toContain("Sub-Agents:");
        expect(tasksOnly).not.toContain("|");

        mockState.tasks = [];
        mockState.shellTasks = [{ id: "sh1", status: "running" }];
        mockState.agents = [
            { id: "a1", status: "running" },
            { id: "a2", status: "done" },
        ];
        const shellAndAgents = await renderStatusBar();
        expect(shellAndAgents).toContain("Shell: 1 (Ctrl+S) | Sub-Agents: 1 (Ctrl+A)");
        expect(shellAndAgents).not.toContain("Tasks:");
    });

    it("shows all three counters with shortcuts when all have active items", async () => {
        mockState.tasks = [
            { id: "t1", name: "a", status: "in-progress" },
            { id: "t2", name: "b", status: "in-progress" },
        ];
        mockState.shellTasks = [{ id: "sh1", status: "running" }];
        mockState.agents = [{ id: "a1", status: "running" }];

        const output = await renderStatusBar();
        expect(output).toContain("Tasks: 2 (Ctrl+T) | Shell: 1 (Ctrl+S) | Sub-Agents: 1 (Ctrl+A)");
    });
});
