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

const flush = () => new Promise(resolve => setTimeout(resolve, 25));

function makeSession(settings: Partial<Session["settings"]> = {}): Session {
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
        settings: {
            ...settings,
        },
    };
}

async function renderFooter(settings: Partial<Session["settings"]>) {
    sessionStore._setSession(makeSession(settings));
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
