import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { ScrollViewRef } from "ink-scroll-view";
import { ChatArea } from "../ChatArea.js";
import { UIProvider } from "../../state/UIProvider.js";
import { sessionStore } from "../../state/SessionProvider.js";
import type { Session } from "../../state/sessions.js";
import type { ChatMessage } from "../../providers/types.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    sessionStore._setSession(null);
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

function makeSession(): Session {
    return {
        id: "sess-chat",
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
        settings: {},
    };
}

async function renderChat(
    messages: ChatMessage[],
    options: { width?: number; runningTool?: { toolName: string; callId?: string } | null; streamingMessage?: ChatMessage | null } = {},
) {
    const width = options.width ?? 100;
    sessionStore._setSession(makeSession());
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: 40 });
    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });
    const scrollRef = { current: null } as unknown as React.RefObject<ScrollViewRef>;
    const instance = render(
        <UIProvider>
            <ChatArea
                messages={messages}
                scrollRef={scrollRef}
                terminalHeight={40}
                terminalWidth={width}
                runningTool={options.runningTool ?? null}
                streamingMessage={options.streamingMessage ?? null}
            />
        </UIProvider>,
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame.replace(/\u001b\[[0-9;]*m/g, "");
}

describe("ChatArea turn footer", () => {
    it("shows one footer per completed turn with total duration, including turns ending on silent tool calls", async () => {
        const messages: ChatMessage[] = [
            { role: "user", content: "Inspect app", metadata: { time: "2026-12-28T17:35:00.000Z" } },
            {
                role: "assistant",
                content: "",
                thinking: "First check index",
                metadata: { model: "model-a", duration: 2000, time: "2026-12-28T17:36:00.000Z" },
                tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: { filePath: "src/index.ts" } } }],
            },
            {
                role: "tool",
                tool_call_id: "c1",
                content: "file: /tmp/src/index.ts | lines: 1-10 of 10",
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "assistant",
                content: "All done.",
                thinking: "Now summarize",
                metadata: { model: "model-a", duration: 1500, time: "2026-12-28T17:37:00.000Z" },
            },
            { role: "user", content: "Second turn", metadata: { time: "2026-12-28T17:38:00.000Z" } },
            {
                role: "assistant",
                content: "Turn two reply.",
                metadata: { model: "model-b", duration: 1000, time: "2026-12-28T17:39:00.000Z" },
                tool_calls: [{ id: "c2", type: "function", function: { name: "run_shell", arguments: { command: "ls" } } }],
            },
            {
                role: "tool",
                tool_call_id: "c2",
                content: "Exit Code: 0\nOutput:\nok",
                metadata: { tool: { name: "run_shell", status: "success", exitCode: 0 } },
            },
            {
                role: "assistant",
                content: "",
                tool_calls: [{ id: "c3", type: "function", function: { name: "run_shell", arguments: { command: "pwd" } } }],
            },
            {
                role: "tool",
                tool_call_id: "c3",
                content: "Exit Code: 0\nOutput:\n/tmp",
                metadata: { time: "2026-12-28T17:39:12.000Z", tool: { name: "run_shell", status: "success", exitCode: 0 } },
            },
        ];

        const out = await renderChat(messages);
        expect(out.match(/model-a/g)).toHaveLength(1);
        expect(out).toContain("model-a · 121.5s");
        expect(out).not.toContain("model-a · 2.0s");
        expect(out).not.toContain("model-a · 1.5s");
        expect(out.match(/model-b/g)).toHaveLength(1);
        expect(out).toContain("model-b · 72.0s");
    });

    it("hides the footer on the active turn while it is still running", async () => {
        const messages: ChatMessage[] = [
            { role: "user", content: "First turn", metadata: { time: "2026-12-28T17:35:00.000Z" } },
            {
                role: "assistant",
                content: "Done first.",
                metadata: { model: "model-a", duration: 2000, time: "2026-12-28T17:35:01.000Z" },
            },
            { role: "user", content: "Second turn", metadata: { time: "2026-12-28T17:36:00.000Z" } },
            {
                role: "assistant",
                content: "Working on it...",
                metadata: { model: "model-b", duration: 1500, time: "2026-12-28T17:36:01.000Z" },
                tool_calls: [{ id: "c1", type: "function", function: { name: "run_shell", arguments: { command: "sleep 10" } } }],
            },
        ];

        const out = await renderChat(messages, {
            runningTool: { toolName: "run_shell", callId: "c1" },
        });
        expect(out).toContain("model-a · 3.0s");
        expect(out).not.toContain("model-b");
    });
});
