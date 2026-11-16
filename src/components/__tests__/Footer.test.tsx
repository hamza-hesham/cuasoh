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

async function renderFooter(width: number, preserveLeadingSpace = false) {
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
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .map(line => (preserveLeadingSpace ? line.replace(/\s+$/, "") : line.trim()))
        .filter(line => line.trim().length > 0);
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

    it("renders as 2 columns spanning 2 lines when terminal width is low", async () => {
        const lines = await renderFooter(80, true);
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
        const lines = await renderFooter(55, true);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^\sbuild · auto/);
        expect(lines[1]).toMatch(/^\sdemo-project/);
        expect(lines[0]).not.toContain("sess_abc123");
        expect(lines[0]).toContain("20.0% ctx");
        expect(lines[1]).toContain("Anthropic · claude-sonnet-4 · high");
    });
});
