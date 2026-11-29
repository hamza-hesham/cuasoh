import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { Session } from "../../state/sessions.js";
import { sessionStore } from "../../state/SessionProvider.js";
import { setGlobalSettings } from "../../helpers/settings.js";
import { Footer } from "../Footer.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
    sessionStore._setSession(null);
    setGlobalSettings(undefined);
});

const flush = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));

function makeSession(overrides: Partial<Session> = {}): Session {
    return {
        id: "sess-123",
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
        ...overrides,
        settings: {
            ...overrides.settings,
        },
    };
}

async function renderFooter(settings: Partial<Session["settings"]>) {
    sessionStore._setSession(makeSession({ settings }));
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: 120, rows: 10 });
    let output = "";
    stdout.on("data", chunk => { output += chunk.toString(); });

    const inst = render(<Footer model="gpt-5.2" provider="openai" />, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: new PassThrough() as unknown as NodeJS.ReadStream,
        stderr: new PassThrough() as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    cleanup.push(() => inst.unmount());
    await flush();
    return {
        read: () => output.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ""),
        clear: () => { output = ""; },
    };
}

async function renderResponsiveFooter(
    width: number,
    preserveLeadingSpace = false,
    settings: Partial<Session["settings"]> = { autoAcceptEdits: true },
    sessionOverrides: Partial<Session> = {},
) {
    sessionStore._setSession(makeSession({
        id: "sess_abc123",
        title: "UI Fixes",
        agentMode: "build",
        rootPath: "/tmp/demo-project",
        tokensIn: 1200,
        tokensOut: 350,
        tokensCache: 400,
        lastPromptTokens: 2000,
        contextLength: 10000,
        ...sessionOverrides,
        settings,
    }));
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: 24 });
    let lastFrame = "";
    stdout.on("data", chunk => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });
    const instance = render(
        <Footer model="claude-sonnet-4" provider="Anthropic" effort="high" terminalWidth={width} />,
        {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: new PassThrough() as unknown as NodeJS.ReadStream,
            stderr: new PassThrough() as unknown as NodeJS.WriteStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
        },
    );
    cleanup.push(() => instance.unmount());
    await flush(40);
    return lastFrame
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .map(line => (preserveLeadingSpace ? line.replace(/\s+$/, "") : line.trim()))
        .filter(line => line.trim().length > 0);
}

describe("Footer", () => {
    it("shows · auto when autoAcceptEdits is on and skipPermissions is off", async () => {
        const view = await renderFooter({ autoAcceptEdits: true, skipPermissions: false });
        expect(view.read()).toContain("· auto");
        expect(view.read()).not.toContain("· skip-permissions");
    });

    it("hides · auto when skipPermissions is on", async () => {
        const view = await renderFooter({ autoAcceptEdits: true, skipPermissions: true });
        expect(view.read()).toContain("· skip-permissions");
        expect(view.read()).not.toContain("· auto");
    });

    it("inherits global settings and re-renders reactively when globalSettingsStore updates", async () => {
        const view = await renderFooter({});
        expect(view.read()).not.toContain("· skip-permissions");

        view.clear();
        setGlobalSettings({ skipPermissions: true });
        await flush();
        expect(view.read()).toContain("· skip-permissions");
    });
});

describe("Footer responsive layout", () => {
    it("renders on a single line when width is sufficient", async () => {
        const lines = await renderResponsiveFooter(160);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("build");
        expect(lines[0]).toContain("auto");
        expect(lines[0]).toContain("Anthropic");
        expect(lines[0]).toContain("claude-sonnet-4");
    });

    it("renders as 2 columns spanning 2 lines when terminal width is low", async () => {
        const lines = await renderResponsiveFooter(80, true);
        expect(lines).toHaveLength(2);

        // Left column spans down on the left (mode/auto above cwd)
        expect(lines[0]).toMatch(/^\sbuild · auto\s+/);
        expect(lines[1]).toMatch(/^\sdemo-project\s+/);

        // Right column spans down on the right (tokens/ctx above provider/model/effort)
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[0]).toContain("↑ 1.2k");
        expect(lines[0]).toContain("↓ 350");
        expect(lines[1]).toContain("Anthropic · claude-sonnet-4 · high");
        expect(lines[0]!.length).toBeLessThanOrEqual(80);
        expect(lines[1]!.length).toBeLessThanOrEqual(80);
    });

    it("omits session label at very narrow widths so tokens and model remain aligned in 2 columns", async () => {
        const lines = await renderResponsiveFooter(55, true);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\sbuild · auto/);
        expect(lines[1]).toMatch(/^\sdemo-project/);
        expect(lines[0]).not.toContain("sess_abc123");
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[1]).toContain("Anthropic · claude-sonnet-4 · high");
    });

    it("shows · skip-permissions instead of · auto in compact 2-line layout", async () => {
        const lines = await renderResponsiveFooter(80, true, { autoAcceptEdits: true, skipPermissions: true });
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\sbuild · skip-permissions\s+/);
        expect(lines[0]).not.toContain("· auto");
    });

    it("displays main-chat session costUsd at wide and compact widths and drops gracefully at very narrow widths", async () => {
        const wideLines = await renderResponsiveFooter(160, false, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(wideLines).toHaveLength(1);
        expect(wideLines[0]).toContain("$0.24");

        const mediumLines = await renderResponsiveFooter(80, true, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(mediumLines).toHaveLength(2);
        expect(mediumLines[0]).toContain("$0.24");
        expect(mediumLines[0]!.length).toBeLessThanOrEqual(80);

        const narrowLines = await renderResponsiveFooter(55, true, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(narrowLines).toHaveLength(2);
        expect(narrowLines[0]).toContain("↑ 1.2k");
        expect(narrowLines[0]).not.toContain("$0.…");
        expect(narrowLines[0]!.length).toBeLessThanOrEqual(55);
        expect(narrowLines[1]!.length).toBeLessThanOrEqual(55);
    });

    it("renders cache write tokens alongside cache read tokens without overflowing", async () => {
        const lines = await renderResponsiveFooter(
            160,
            false,
            { autoAcceptEdits: true },
            { tokensCacheWrite: 200, costUsd: 0.24 },
        );
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("(C: 400 / W: 200)");

        const narrowLines = await renderResponsiveFooter(
            75,
            true,
            { autoAcceptEdits: true },
            { tokensCacheWrite: 200, costUsd: 0.24 },
        );
        expect(narrowLines).toHaveLength(2);
        expect(narrowLines[0]).toContain("W: 200");
        expect(narrowLines[0]!.length).toBeLessThanOrEqual(75);
    });
});
