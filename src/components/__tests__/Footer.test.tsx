import { afterEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import { Footer } from "../Footer.js";

const mockSession = vi.hoisted(() => ({
    id: "sess_abc123",
    title: "UI Fixes",
    agentMode: "build" as const,
    rootPath: "/tmp/demo-project",
    tokensIn: 1200,
    tokensOut: 350,
    tokensCache: 400,
    lastPromptTokens: 2000,
    contextLength: 10000,
    settings: { autoAcceptEdits: true },
}));

vi.mock("../../state/SessionProvider.js", () => ({
    useSession: () => ({ session: mockSession, updateSession: vi.fn() }),
}));

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

async function renderFooter(width: number) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: 24 });
    let output = "";
    stdout.on("data", chunk => { output += chunk.toString(); });
    const instance = render(
        <Footer model="claude-sonnet-4" provider="Anthropic" effort="high" terminalWidth={width} />,
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return output
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .map(line => line.trim())
        .filter(Boolean);
}

describe("Footer responsive layout", () => {
    it("renders on a single line when width is sufficient", async () => {
        const lines = await renderFooter(160);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain("build");
        expect(lines[0]).toContain("auto");
        expect(lines[0]).toContain("Anthropic");
        expect(lines[0]).toContain("claude-sonnet-4");
    });

    it("renders as two lines when terminal width is low", async () => {
        const lines = await renderFooter(80);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain("build");
        expect(lines[0]).toContain("auto");
        expect(lines[1]).toContain("Anthropic");
        expect(lines[1]).toContain("claude-sonnet-4");
        expect(lines[1]).toContain("↑ 1.2k");
        expect(lines[1]).toContain("↓ 350");
    });

    it("omits session label at very narrow widths so model and tokens remain visible", async () => {
        const lines = await renderFooter(55);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain("build");
        expect(lines[1]).not.toContain("sess_abc123");
        expect(lines[1]).toContain("20.0% ctx");
        expect(lines[1]).toContain("Anthropic");
    });
});
