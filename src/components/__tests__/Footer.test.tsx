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
    it("renders on a single line when width is sufficient and excludes session metadata and token counts", async () => {
        const lines = await renderResponsiveFooter(160, false, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("build");
        expect(lines[0]).toContain("auto");
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[0]).toContain("$0.24");
        expect(lines[0]).toContain("Anthropic");
        expect(lines[0]).toContain("claude-sonnet-4");
        expect(lines[0]).toContain("high");
        expect(lines[0]).not.toContain("demo-project");
        expect(lines[0]).not.toContain("UI Fixes");
        expect(lines[0]).not.toContain("sess_abc123");
        expect(lines[0]).not.toContain("↑ 1.2k");
        expect(lines[0]).not.toContain("↓ 350");
        expect(lines[0]).not.toContain("C: 400");
    });

    it("stays single-line at 80 columns when content fits", async () => {
        const lines = await renderResponsiveFooter(80, true, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^\sbuild · auto\s+/);
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[0]).toContain("$0.24");
        expect(lines[0]).toContain("Anthropic · claude-sonnet-4 · high");
        expect(lines[0]!.length).toBeLessThanOrEqual(80);
    });

    it("wraps into 2 aligned columns when terminal width is narrow", async () => {
        const lines = await renderResponsiveFooter(55, true, { autoAcceptEdits: true }, { costUsd: 0.24 });
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\sbuild · auto\s+/);
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[0]).toContain("$0.24");
        expect(lines[1]).toContain("Anthropic · claude-sonnet-4 · high");
        expect(lines[0]!.length).toBeLessThanOrEqual(55);
        expect(lines[1]!.length).toBeLessThanOrEqual(55);
    });

    it("shows · skip-permissions instead of · auto in compact 2-line layout", async () => {
        const lines = await renderResponsiveFooter(55, true, { autoAcceptEdits: true, skipPermissions: true }, { costUsd: 0.24 });
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\sbuild · skip-permissions\s+/);
        expect(lines[0]).not.toContain("· auto");
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[1]).toContain("Anthropic · claude-sonnet-4 · high");
    });

    it("drops cost gracefully when row 1 is too narrow to fit it alongside ctx", async () => {
        const lines = await renderResponsiveFooter(38, true, { autoAcceptEdits: true, skipPermissions: true }, { costUsd: 0.24 });
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[0]).not.toContain("$0.…");
        expect(lines[0]!.length).toBeLessThanOrEqual(38);
    });
});
