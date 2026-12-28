import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { ScrollViewRef } from "ink-scroll-view";
import { SHIMMER_DURATION_MS, ShadedAsciiArt, WelcomeMessage, resetWelcomeMessageCache } from "../message.js";
import { ChatArea } from "../ChatArea.js";
import { UIProvider } from "../../state/UIProvider.js";
import { isSessionEmpty, type Session } from "../../state/sessions.js";
import { ASCII_ART } from "../../constants/asciiArt.js";
import type { ChatMessage } from "../../providers/types.js";

vi.mock("../../helpers/startupEnv.js", () => ({
    getStartupEnv: () => ({
        gitBranch: "ui-work",
        unstagedCount: 0,
        ecosystem: "TypeScript",
        suggestedPrompts: ["Explain architecture"],
    }),
}));

const mockSession: Session = {
    id: "sess-test",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    tokensIn: 0,
    tokensOut: 0,
    lastPromptTokens: 0,
    contextLength: 131_072,
    messages: [],
    tasks: [],
    flags: [],
    agentMode: "plan",
    rootPath: process.cwd(),
    settings: {},
};

vi.mock("../../state/SessionProvider.js", () => ({
    sessionStore: { getSnapshot: () => mockSession },
    useSession: () => ({ session: mockSession }),
}));

const cleanup: Array<() => void> = [];
beforeEach(() => {
    resetWelcomeMessageCache();
    mockSession.messages = [];
    mockSession.flags = [];
});
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));
const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "");

async function renderWelcome(
    width: number,
    height: number,
    props: Partial<React.ComponentProps<typeof WelcomeMessage>> = {},
) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    let lastFrame = "";
    stdout.on("data", chunk => {
        const str = chunk.toString();
        if (str.trim().length > 0) lastFrame = str;
    });
    const instance = render(
        <WelcomeMessage
            model="claude-sonnet-4"
            provider="Anthropic"
            terminalWidth={width}
            terminalHeight={height}
            {...props}
        />,
        { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return {
        output: () => stripAnsi(lastFrame),
        rerender: async (nextProps: Partial<React.ComponentProps<typeof WelcomeMessage>>) => {
            instance.rerender(
                <WelcomeMessage
                    model="claude-sonnet-4"
                    provider="Anthropic"
                    terminalWidth={width}
                    terminalHeight={height}
                    {...nextProps}
                />,
            );
            await flush();
        },
    };
}

async function renderChatArea(messages: ChatMessage[], width = 80, height = 24) {
    mockSession.messages = messages;
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    let lastFrame = "";
    stdout.on("data", chunk => {
        const str = chunk.toString();
        if (str.trim().length > 0) lastFrame = str;
    });
    const scrollRef = React.createRef<ScrollViewRef>();
    const instance = render(
        <UIProvider>
            <ChatArea
                messages={messages}
                scrollRef={scrollRef}
                terminalWidth={width}
                terminalHeight={height}
                model="claude-sonnet-4"
                provider="Anthropic"
            />
        </UIProvider>,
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
    await flush();
    return stripAnsi(lastFrame);
}

const logoSignature = ASCII_ART.split("\n")[2]!.trim();

describe("WelcomeMessage simplified layout and visibility", () => {
    it("shows the scaled 6-row ASCII logo alongside the 6-line Cuasoh Code card on standard and wide screens", async () => {
        const { output } = await renderWelcome(120, 30);
        const out = output();
        expect(out).toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("claude-sonnet-4 · Anthropic");
        expect(out).toContain("(ui-work)");
        expect(out).toContain("/ Commands");
        expect(out).toContain("Tab Mode");
        expect(out).toContain("Shift+Tab Effort");
        expect(out).toContain("Ctrl+O Details");
        expect(out.trimEnd().split("\n")).toHaveLength(6);
        expect(out).not.toContain("QUICK KEYS");
        expect(out).not.toContain("SUGGESTED PROMPTS");
        expect(out).not.toContain("Ecosystem");
        expect(out).not.toContain("start baking");
        expect(out).not.toContain("☾");
    });

    it("shows the compact ASCII logo cleanly at 80x24 without exceeding 6 lines", async () => {
        const { output } = await renderWelcome(80, 24);
        const out = output();
        expect(out).toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("/ Commands");
        expect(out.trimEnd().split("\n")).toHaveLength(6);
    });

    it("hides the ASCII logo when screen width is below 80 columns", async () => {
        const { output } = await renderWelcome(70, 30);
        const out = output();
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("/ Commands");
        expect(out.trimEnd().split("\n")).toHaveLength(6);
    });

    it("renders cleanly on narrow screens without phantom blank lines or dangling separators", async () => {
        const { output } = await renderWelcome(45, 20);
        const out = output();
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("/ Commands");
        expect(out).toContain("Ctrl+O Details");
        const shortcutLines = out
            .split("\n")
            .filter(line => line.includes("/ Commands") || line.includes("Ctrl+O Details"));
        expect(shortcutLines.length).toBeGreaterThanOrEqual(1);
        for (const line of shortcutLines) {
            expect(line).not.toMatch(/·\s*│?\s*$/);
        }
    });

    it("hides the ASCII logo when terminal height is short", async () => {
        const { output } = await renderWelcome(120, 14);
        const out = output();
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("/ Commands");
    });

    it("updates displayed model and provider dynamically instead of freezing initial values", async () => {
        const view = await renderWelcome(85, 24, {
            model: "claude-sonnet-4",
            provider: "Anthropic",
        });
        expect(view.output()).toContain("claude-sonnet-4 · Anthropic");

        await view.rerender({
            model: "gpt-5.2",
            provider: "OpenAI",
        });
        expect(view.output()).toContain("gpt-5.2 · OpenAI");
        expect(view.output()).not.toContain("claude-sonnet-4");
    });

    it("caps banner shimmer at 15 seconds and stops redrawing once elapsed", async () => {
        expect(SHIMMER_DURATION_MS).toBe(15_000);

        const stdout = new PassThrough();
        Object.assign(stdout, { columns: 120, rows: 30 });
        let writes = 0;
        stdout.on("data", () => { writes++; });

        const instance = render(
            <ShadedAsciiArt content={ASCII_ART} shimmerDurationMs={220} />,
            { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());

        // Let the shimmer stop and final steady-state frame flush
        await new Promise((resolve) => setTimeout(resolve, 320));
        const writesAfterStop = writes;
        expect(writesAfterStop).toBeGreaterThanOrEqual(2);

        // Confirm no further redraws happen after the shimmer timer has stopped
        await new Promise((resolve) => setTimeout(resolve, 420));
        expect(writes).toBe(writesAfterStop);
    });
});

describe("ChatArea welcome empty-state behavior", () => {
    it("renders WelcomeMessage when a session only contains system and command notices", async () => {
        const out = await renderChatArea([
            { role: "system", content: "You are an assistant." },
            { role: "command", content: "New session started.", metadata: { commandType: "success" } },
        ]);
        expect(out).toContain("Cuasoh Code");
        expect(out).toContain("New session started.");
    });

    it("dismisses WelcomeMessage once a user message exists and ignores legacy isAsciiArt messages", async () => {
        const out = await renderChatArea([
            { role: "command", content: ASCII_ART, metadata: { isAsciiArt: true } },
            { role: "system", content: "You are an assistant." },
            { role: "user", content: "Hello world" },
        ]);
        expect(out).toContain("Hello world");
        expect(out).not.toContain("Cuasoh Code");
        expect(out).not.toContain(logoSignature);
    });

    it("does not duplicate WelcomeMessage on empty legacy sessions carrying isAsciiArt", async () => {
        const out = await renderChatArea([
            { role: "command", content: ASCII_ART, metadata: { isAsciiArt: true } },
            { role: "system", content: "You are an assistant." },
        ]);
        const matches = out.match(/Cuasoh Code/g) ?? [];
        expect(matches).toHaveLength(1);
    });

    it("treats sessions without legacy AsciiArtMessage as empty when only system messages exist", () => {
        expect(isSessionEmpty({
            ...mockSession,
            messages: [{ role: "system", content: "sys" }],
        })).toBe(true);
        expect(isSessionEmpty({
            ...mockSession,
            messages: [
                { role: "command", content: ASCII_ART, metadata: { isAsciiArt: true } },
                { role: "system", content: "sys" },
            ],
        })).toBe(true);
        expect(isSessionEmpty({
            ...mockSession,
            messages: [
                { role: "system", content: "sys" },
                { role: "user", content: "hi" },
            ],
        })).toBe(false);
    });
});
