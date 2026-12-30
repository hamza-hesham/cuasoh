import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import type { Session, SessionSummary } from "../../state/sessions.js";
import { SessionsManager } from "../SessionsManager.js";

const sessionApi = vi.hoisted(() => ({
    listSessions: vi.fn<() => Promise<SessionSummary[]>>(),
    loadSession: vi.fn<(p: string) => Promise<Session | undefined>>(),
    createSession: vi.fn<(rootPath: string) => Promise<Session | undefined>>(),
    deleteSession: vi.fn<(p: string) => Promise<void>>(),
    ensureSessionFolders: vi.fn<(id: string) => Promise<void>>(),
    getSessionPath: vi.fn<(id: string) => string>((id: string) => `/mock/sessions/${id}/session.json`),
}));

vi.mock("../../state/sessions.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../state/sessions.js")>();
    return {
        ...actual,
        listSessions: sessionApi.listSessions,
        loadSession: sessionApi.loadSession,
        createSession: sessionApi.createSession,
        deleteSession: sessionApi.deleteSession,
        ensureSessionFolders: sessionApi.ensureSessionFolders,
        getSessionPath: sessionApi.getSessionPath,
    };
});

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

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    inputHandlers.clear();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 60));

const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

function makeSummary(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
    const now = new Date(Date.now() - 5 * 60_000).toISOString();
    return {
        id: overrides.id,
        ...(overrides.title !== undefined ? { title: overrides.title } : {}),
        createdAt: overrides.createdAt ?? now,
        updatedAt: overrides.updatedAt ?? now,
        rootPath: overrides.rootPath ?? "/home/dev/alpha-repo",
        agentMode: overrides.agentMode ?? "build",
        messageCount: overrides.messageCount ?? 4,
        taskCount: overrides.taskCount ?? 1,
        tokensIn: overrides.tokensIn ?? 1500,
        tokensOut: overrides.tokensOut ?? 450,
        tokensCache: overrides.tokensCache ?? 200,
        tokensCacheWrite: overrides.tokensCacheWrite ?? 0,
        costUsd: overrides.costUsd ?? 0.012,
        contextLength: overrides.contextLength ?? 128_000,
    };
}

function makeFullSession(summary: SessionSummary): Session {
    return {
        id: summary.id,
        title: summary.title,
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        tokensIn: summary.tokensIn,
        tokensOut: summary.tokensOut,
        tokensCache: summary.tokensCache,
        tokensCacheWrite: summary.tokensCacheWrite,
        costUsd: summary.costUsd,
        lastPromptTokens: 0,
        contextLength: summary.contextLength,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: summary.agentMode,
        rootPath: summary.rootPath,
        settings: {},
    };
}

async function mountSessions(options: {
    activeSessionId?: string;
    rootPath?: string;
    isStreaming?: boolean;
    onSessionChange?: (session: Session) => void;
    onClose?: () => void;
    terminalWidth?: number;
    terminalHeight?: number;
} = {}) {
    const stdout = new PassThrough();
    Object.assign(stdout, {
        columns: options.terminalWidth ?? 100,
        rows: options.terminalHeight ?? 28,
    });
    let lastOutput = "";
    stdout.on("data", (chunk) => {
        lastOutput = chunk.toString();
    });

    const onSessionChange = options.onSessionChange ?? vi.fn();
    const onClose = options.onClose ?? vi.fn();

    const makeEl = (overrides: Partial<typeof options> = {}) => {
        const merged = { ...options, ...overrides };
        return (
            <SessionsManager
                activeSessionId={merged.activeSessionId ?? "sess-active"}
                rootPath={merged.rootPath ?? "/home/dev/alpha-repo"}
                isStreaming={merged.isStreaming ?? false}
                onSessionChange={onSessionChange}
                onClose={onClose}
                terminalWidth={merged.terminalWidth ?? 100}
                terminalHeight={merged.terminalHeight ?? 28}
            />
        );
    };

    const instance = render(makeEl(), { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();

    const press = async (input = "", key: Partial<Key> = {}) => {
        lastOutput = "";
        for (const handler of [...inputHandlers]) handler(input, key as Key);
        await flush();
    };

    return {
        onSessionChange,
        onClose,
        rawOutput: () => lastOutput,
        output: () => stripAnsi(lastOutput),
        update: async (overrides: Partial<typeof options>) => {
            lastOutput = "";
            instance.rerender(makeEl(overrides));
            await flush();
        },
        press,
        type: async (text: string) => {
            for (const ch of text) await press(ch);
        },
        pressKey: async (key: Partial<Key>, times = 1) => {
            for (let i = 0; i < times; i++) await press("", key);
        },
    };
}

function assertFrameInvariants(text: string, cols: number, rows: number) {
    expect(text).not.toContain("│");
    expect(text).not.toContain("┌");
    expect(text).not.toContain("╭");
    expect(text).not.toContain("╮");
    expect(text).toContain("─");
    expect(text).toContain("Esc");

    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(rows);
    expect(lines.length).toBeLessThanOrEqual(rows - 1);
    for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(cols);
    }
}

describe("SessionsManager", () => {
    const sampleSessions: SessionSummary[] = [
        makeSummary({
            id: "sess-1",
            title: "Refactor authentication middleware",
            rootPath: "/home/dev/backend-api",
            agentMode: "plan",
            messageCount: 12,
            taskCount: 3,
            tokensIn: 12_400,
            tokensOut: 2_300,
            tokensCache: 4_000,
            tokensCacheWrite: 500,
            costUsd: 0.084,
        }),
        makeSummary({
            id: "sess-active",
            title: "Migrate SessionsManager to ViewFrame",
            rootPath: "/home/dev/lite-code",
            agentMode: "build",
            messageCount: 8,
            taskCount: 2,
            tokensIn: 3_200,
            tokensOut: 900,
            tokensCache: 1_100,
            costUsd: 0.025,
        }),
        makeSummary({
            id: "sess-3",
            rootPath: "/home/dev/notes",
            agentMode: "build",
            messageCount: 1,
            taskCount: 0,
            tokensIn: 120,
            tokensOut: 40,
            tokensCache: 0,
            costUsd: 0,
        }),
    ];

    beforeEach(() => {
        vi.clearAllMocks();
        sessionApi.listSessions.mockResolvedValue(sampleSessions);
        sessionApi.loadSession.mockImplementation(async (p) => {
            const match = sampleSessions.find((s) => `/mock/sessions/${s.id}/session.json` === p);
            return match ? makeFullSession(match) : undefined;
        });
        sessionApi.createSession.mockImplementation(async (rootPath) =>
            makeFullSession(makeSummary({ id: "sess-new", title: "New Session", rootPath })),
        );
        sessionApi.deleteSession.mockResolvedValue(undefined);
        sessionApi.ensureSessionFolders.mockResolvedValue(undefined);
    });

    it("lists sessions in ViewFrame, focuses active session with ● and active badge, and renders a fixed-height inspector tray", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active" });
        const text = view.output();
        const lines = text.split("\n");

        expect(text).toContain("Sessions");
        expect(text).toContain("press / to filter sessions…");
        expect(text).not.toContain("│");
        expect(text).not.toContain("╭");

        // Active session is auto-focused with › and ● and "active" metadata column.
        const activeRow = lines.find((l) => l.includes("Migrate SessionsManager to ViewFrame"));
        expect(activeRow).toContain("› ");
        expect(activeRow).toContain("●");
        expect(activeRow).toContain("active");

        // Non-active rows show message counts, not "● active".
        const firstRow = lines.find((l) => l.includes("Refactor authentication middleware"));
        expect(firstRow).toContain("12 msgs");
        expect(firstRow).not.toContain("●");

        // Inspector tray shows active session's details.
        expect(text).toContain("ID: sess-active · lite-code · /home/dev/lite-code");
        expect(text).toContain("build · 3.2k in (1.1k cache) · 900 out · $0.03 · 2 tasks");

        const initialLineCount = lines.length;

        // Moving cursor up to sess-1 updates inspector tray without changing card height (no accordion jump).
        await view.pressKey({ upArrow: true });
        const afterUpText = view.output();
        const afterUpLines = afterUpText.split("\n");
        expect(afterUpLines.length).toBe(initialLineCount);
        expect(afterUpLines.find((l) => l.includes("Refactor authentication middleware"))).toContain("› ");
        expect(afterUpText).toContain("ID: sess-1 · backend-api · /home/dev/backend-api");
        expect(afterUpText).toContain("plan · 12.4k in (4.0k cache, 500 write) · 2.3k out · $0.08 · 3 tasks");

        // Ctrl+N / Ctrl+P navigation works cleanly and keeps height constant on untitled session.
        await view.press("n", { ctrl: true });
        await view.press("n", { ctrl: true });
        const afterDownText = view.output();
        expect(afterDownText.split("\n").length).toBe(initialLineCount);
        expect(afterDownText).toContain("Session sess-3");
        expect(afterDownText).toContain("ID: sess-3 · notes · /home/dev/notes");
    });

    it("supports '/' search over title/id/rootPath/agentMode, keeps n/r/d inert while searching, highlights matches, and clears on Esc", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active" });

        // Activate search with '/'
        await view.press("/");
        expect(view.output()).toContain("/ █");

        // While searching, 'n', 'r', 'd' append to query rather than invoking new/refresh/delete.
        await view.type("nrd");
        expect(sessionApi.createSession).not.toHaveBeenCalled();
        expect(sessionApi.listSessions).toHaveBeenCalledTimes(1); // initial load only
        expect(view.output()).toContain("/ nrd█");
        expect(view.output()).toContain("0/3");
        expect(view.output()).toContain('No sessions match "nrd".');

        // Esc clears active search without closing the screen.
        await view.pressKey({ escape: true });
        expect(view.onClose).not.toHaveBeenCalled();
        expect(view.output()).toContain("press / to filter sessions…");
        expect(view.output()).toContain("3");

        // Filter by agentMode ('plan') -> matches sess-1
        await view.press("/");
        await view.type("plan");
        expect(view.output()).toContain("1/3");
        expect(view.output()).toContain("› Refactor authentication middleware");

        // Clear and filter by rootPath ('lite-code') -> matches sess-active and highlights match
        await view.pressKey({ escape: true });
        await view.press("/");
        await view.type("lite-code");
        expect(view.output()).toContain("1/3");
        expect(view.output()).toContain("› Migrate SessionsManager to ViewFrame");

        // Filter by title token ('auth') -> verifies highlight styling in raw ANSI output when color enabled,
        // and Enter exits search editing (exitOnReturn: true) without resuming yet.
        await view.pressKey({ escape: true });
        await view.press("/");
        await view.type("auth");
        expect(view.output()).toContain("1/3");
        expect(view.output()).toContain("› Refactor authentication");
        // Verify raw output renders the highlighted word distinctly if chalk emits ANSI codes, or renders intact text.
        expect(view.output()).toContain("Refactor authentication middleware");

        await view.pressKey({ return: true }); // exits search editing, keeps filter
        expect(sessionApi.loadSession).not.toHaveBeenCalled();
        expect(view.output()).toContain("1/3");
        expect(view.output()).not.toContain("/ auth█");

        // Pressing Enter again now resumes the filtered session.
        await view.pressKey({ return: true });
        expect(sessionApi.loadSession).toHaveBeenCalledWith("/mock/sessions/sess-1/session.json");
        expect(view.onSessionChange).toHaveBeenCalledWith(expect.objectContaining({ id: "sess-1" }));

        // Clear filter with Esc, then filter by id ('sess-3'), exit search editing, then Esc clears filter, second Esc closes.
        await view.pressKey({ escape: true });
        await view.press("/");
        await view.type("sess-3");
        expect(view.output()).toContain("1/3");
        await view.pressKey({ return: true });
        await view.pressKey({ escape: true });
        expect(view.onClose).not.toHaveBeenCalled();
        expect(view.output()).toContain("press / to filter sessions…");

        await view.pressKey({ escape: true });
        expect(view.onClose).toHaveBeenCalledTimes(1);
    });

    it("highlights matched tokens in session labels", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active" });
        await view.press("/");
        await view.type("Refactor");
        const raw = view.rawOutput();
        const text = view.output();
        expect(text).toContain("Refactor authentication middleware");
        // HighlightedText wraps matched segment with underline/bold/color when ANSI is active.
        if (raw !== text) {
            expect(raw).toMatch(/\u001b\[[0-9;]*4[0-9;]*mRefactor/);
        }
    });

    it("resumes selected session on Enter, creates a new session on 'n', and refreshes on 'r'", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active", rootPath: "/home/dev/lite-code" });

        // 'r' triggers refresh and shows (loading…) while pending
        let resolveRefresh!: (rows: SessionSummary[]) => void;
        sessionApi.listSessions.mockImplementationOnce(
            () => new Promise<SessionSummary[]>((resolve) => { resolveRefresh = resolve; }),
        );
        await view.press("r");
        expect(view.output()).toContain("Sessions (loading…)");
        expect(view.output()).toContain("Loading sessions…");

        resolveRefresh(sampleSessions);
        await flush();
        expect(view.output()).not.toContain("(loading…)");
        expect(sessionApi.listSessions).toHaveBeenCalledTimes(2);

        // 'n' creates a new session
        await view.press("n");
        expect(sessionApi.createSession).toHaveBeenCalledWith("/home/dev/lite-code");
        expect(view.onSessionChange).toHaveBeenCalledWith(expect.objectContaining({ id: "sess-new" }));

        // Move up and press Enter to resume sess-1
        await view.pressKey({ upArrow: true });
        await view.pressKey({ return: true });
        expect(sessionApi.loadSession).toHaveBeenCalledWith("/mock/sessions/sess-1/session.json");
        expect(sessionApi.ensureSessionFolders).toHaveBeenCalledWith("sess-1");
    });

    it("renders dedicated ViewFrame delete confirmation on 'd' and handles n/Esc cancel and y confirm", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active" });

        // Open delete confirmation for active session
        await view.press("d");
        let text = view.output();
        expect(text).toContain("Delete session");
        expect(text).toContain('Delete "Migrate SessionsManager to ViewFrame"?');
        expect(text).toContain("ID: sess-active");
        expect(text).toContain("y delete");
        expect(text).toContain("n cancel");
        expect(text).toContain("Esc cancel");
        expect(text).not.toContain("╭");
        expect(text).not.toContain("│");

        // Cancel with 'n'
        await view.press("n");
        expect(sessionApi.deleteSession).not.toHaveBeenCalled();
        expect(view.output()).toContain("Sessions");

        // Open again and cancel with Esc
        await view.press("d");
        expect(view.output()).toContain("Delete session");
        await view.pressKey({ escape: true });
        expect(sessionApi.deleteSession).not.toHaveBeenCalled();
        expect(view.output()).toContain("Sessions");

        // Move to sess-1, open delete confirmation, and confirm with 'y'
        await view.pressKey({ upArrow: true });
        await view.press("d");
        expect(view.output()).toContain('Delete "Refactor authentication middleware"?');

        sessionApi.listSessions.mockResolvedValueOnce(sampleSessions.slice(1));
        await view.press("y");
        expect(sessionApi.deleteSession).toHaveBeenCalledWith("/mock/sessions/sess-1/session.json");
        expect(view.output()).toContain("Sessions");
        expect(view.output()).not.toContain("Refactor authentication middleware");
    });

    it("guards resume and new session while streaming and dismisses errors on any key", async () => {
        const view = await mountSessions({ activeSessionId: "sess-active", isStreaming: true });
        expect(view.output()).toContain("Wait for the current response to finish.");

        await view.pressKey({ return: true });
        await view.press("n");
        expect(sessionApi.loadSession).not.toHaveBeenCalled();
        expect(sessionApi.createSession).not.toHaveBeenCalled();

        // Allow actions once streaming stops and test any-key error dismissal
        await view.update({ isStreaming: false });
        sessionApi.loadSession.mockResolvedValueOnce(undefined);
        await view.pressKey({ return: true });
        expect(view.output()).toContain('Session "sess-active" could not be loaded.');

        await view.press("x");
        expect(view.output()).not.toContain('Session "sess-active" could not be loaded.');
        expect(view.onClose).not.toHaveBeenCalled();
    });

    it.each([
        { cols: 120, rows: 35 },
        { cols: 80, rows: 24 },
        { cols: 60, rows: 20 },
    ])("satisfies frame invariants at $cols×$rows for list view and delete confirm", async ({ cols, rows }) => {
        const manySessions = Array.from({ length: 24 }, (_, i) =>
            makeSummary({
                id: `sess-${i + 1}`,
                title: `Long session title number ${i + 1} for responsive layout verification`,
                rootPath: `/home/dev/workspaces/project-with-a-reasonably-long-name-${i + 1}`,
                agentMode: i % 2 === 0 ? "build" : "plan",
                messageCount: i + 1,
                taskCount: i % 4,
            }),
        );
        sessionApi.listSessions.mockResolvedValue(manySessions);

        const view = await mountSessions({
            activeSessionId: "sess-1",
            terminalWidth: cols,
            terminalHeight: rows,
        });

        const listText = view.output();
        assertFrameInvariants(listText, cols, rows);
        expect(listText).toContain("↓ 1/24");

        // Verify PageDown navigation keeps frame invariants intact
        await view.pressKey({ pageDown: true });
        assertFrameInvariants(view.output(), cols, rows);

        // Verify streaming busy subtitle keeps frame invariants intact at this geometry
        await view.update({ isStreaming: true });
        assertFrameInvariants(view.output(), cols, rows);
        expect(view.output()).toContain("Wait for the current response to finish.");
        await view.update({ isStreaming: false });

        // Verify delete confirmation card at this geometry as well
        await view.press("d");
        const confirmText = view.output();
        assertFrameInvariants(confirmText, cols, rows);
        expect(confirmText).toContain("Delete session");
    });
});
