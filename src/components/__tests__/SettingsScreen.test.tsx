import { afterEach, describe, expect, it, vi } from "vitest";
import React, { useEffect, useState } from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import type { AppConfig } from "../../config.js";
import type { Session } from "../../state/sessions.js";
import { sessionStore } from "../../state/SessionProvider.js";
import { setGlobalSettings } from "../../helpers/settings.js";
import { SettingsScreen } from "../SettingsScreen.js";
import { AllowedDirsView, ShellRulesView } from "../SettingsSubViews.js";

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

const diskState = vi.hoisted(() => ({
    config: {
        activeProvider: "openai",
        model: "gpt-5.2",
        providers: { openai: { apiKey: "sk-test" } },
        settings: {},
    } as AppConfig,
}));

vi.mock("../../config.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../config.js")>();
    return {
        ...actual,
        loadConfig: vi.fn(async () => JSON.parse(JSON.stringify(diskState.config))),
        saveConfig: vi.fn(async (cfg: AppConfig) => {
            diskState.config = JSON.parse(JSON.stringify(cfg));
            const { setGlobalSettings: setGS } = await import("../../helpers/settings.js");
            setGS(cfg.settings);
        }),
    };
});

const fetchDecisionModelsMock = vi.hoisted(() =>
    vi.fn(async () => ({
        models: [
            { name: "clef-flash", displayName: "clef-flash", provider: "ollama", providerDisplayName: "Ollama" },
            { name: "typesafe/jev-1.13", displayName: "typesafe/jev-1.13", provider: "openrouter", providerDisplayName: "OpenRouter" },
        ],
        failures: [],
        providersQueried: 2,
    })),
);

vi.mock("../../helpers/modelSelection.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../helpers/modelSelection.js")>();
    return {
        ...actual,
        fetchModelsForAllProviders: fetchDecisionModelsMock,
    };
});

vi.mock("../../state/sessions.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../state/sessions.js")>();
    return {
        ...actual,
        saveSession: vi.fn(async () => {}),
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
    inputHandlers.clear();
    fetchDecisionModelsMock.mockClear();
    sessionStore._setSession(null);
    setGlobalSettings(undefined);
    diskState.config = {
        activeProvider: "openai",
        model: "gpt-5.2",
        providers: { openai: { apiKey: "sk-test" } },
        settings: {},
    };
});

const flush = () => new Promise(resolve => setTimeout(resolve, 60));

function makeSession(overrides: Partial<Session["settings"]> = {}): Session {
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
            ...overrides,
        },
    };
}

async function mountScreen(options: {
    scope?: "global" | "session";
    config?: AppConfig;
    sessionSettings?: Partial<Session["settings"]>;
    model?: string;
    terminalHeight?: number;
    terminalWidth?: number;
} = {}) {
    const initialConfig = options.config ?? diskState.config;
    diskState.config = JSON.parse(JSON.stringify(initialConfig));
    setGlobalSettings(initialConfig.settings);
    sessionStore._setSession(makeSession(options.sessionSettings));

    const stdout = new PassThrough();
    Object.assign(stdout, { columns: options.terminalWidth ?? 100, rows: options.terminalHeight ?? 30 });
    let output = "";
    let lastFrame = "";
    stdout.on("data", chunk => {
        const text = chunk.toString();
        output += text;
        lastFrame = text;
    });

    const onClose = vi.fn();
    const onConfigChange = vi.fn();

    function Wrapper() {
        const [cfg, setCfg] = useState<AppConfig>(initialConfig);
        return (
            <SettingsScreen
                scope={options.scope ?? "global"}
                initialConfig={cfg}
                model={options.model ?? cfg.model}
                onConfigChange={(next) => {
                    setCfg(next);
                    onConfigChange(next);
                }}
                onClose={onClose}
                terminalHeight={options.terminalHeight ?? 30}
                terminalWidth={options.terminalWidth ?? 100}
            />
        );
    }

    const instance = render(<Wrapper />, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();

    return {
        onClose,
        onConfigChange,
        output: () => output.replace(/\u001b\[[0-9;]*m/g, ""),
        frame: () => lastFrame.replace(/\u001b\[[0-9;]*m/g, ""),
        async press(input = "", key: Partial<Key> = {}) {
            output = "";
            for (const handler of [...inputHandlers]) {
                handler(input, key as Key);
            }
            await flush();
        },
    };
}

describe("SettingsScreen", () => {
    it("displays the resolved config file path and toggles global/session scope via Tab", async () => {
        const view = await mountScreen({ scope: "global" });
        expect(view.output()).toContain("[Global] / Session (Tab)");
        expect(view.output()).toContain("core/config.json");

        await view.press("", { tab: true });
        expect(view.output()).toContain("Global / [Session] (Tab)");
        expect(view.output()).toContain("session sess-123");

        await view.press("", { tab: true });
        expect(view.output()).toContain("[Global] / Session (Tab)");
    });

    it("supports bidirectional cycling (Enter forward, -/Backspace backward)", async () => {
        const view = await mountScreen({ scope: "global" });
        // Default compactionThreshold is 0.8 (80%)
        expect(view.output()).toContain("80% (default)");

        // Forward -> 90%
        await view.press("", { return: true });
        expect(view.output()).toContain("90% (global)");

        // Backward via '-' -> 80%
        await view.press("-");
        expect(view.output()).toContain("80% (global)");

        // Backward via Backspace -> 70%
        await view.press("", { backspace: true });
        expect(view.output()).toContain("70% (global)");
    });

    it("supports inline numeric editing with validation and Esc cancellation", async () => {
        const view = await mountScreen({ scope: "session" });
        await view.press("e");
        expect(view.output()).toContain("Edit value:");

        // Cancel with Esc without closing the settings screen
        await view.press("", { escape: true });
        expect(view.onClose).not.toHaveBeenCalled();
        expect(view.output()).not.toContain("Edit value:");

        // Re-open inline edit, clear and enter invalid input, then valid input
        await view.press("e");
        // Clear existing "80%" (3 chars)
        await view.press("", { backspace: true });
        await view.press("", { backspace: true });
        await view.press("", { backspace: true });
        await view.press("x");
        await view.press("", { return: true });
        expect(view.output()).toContain("Enter a percentage or ratio");

        await view.press("", { backspace: true });
        await view.press("6");
        await view.press("5");
        await view.press("%");
        await view.press("", { return: true });

        expect(sessionStore.getSnapshot()?.settings.compactionThreshold).toBe(0.65);
        expect(view.output()).toContain("65% (session · default: 80%)");
    });

    it("shows inherited fallback hints for session overrides", async () => {
        const view = await mountScreen({
            scope: "session",
            config: {
                activeProvider: "openai",
                model: "gpt-5.2",
                providers: {},
                settings: { compactionThreshold: 0.7 },
            },
            sessionSettings: { compactionThreshold: 0.55 },
        });
        expect(view.output()).toContain("55% (session · global: 70%)");

        await view.press("d");
        expect(view.output()).toContain("70% (global)");
    });

    it("scrolls long option lists inside short terminals", async () => {
        const view = await mountScreen({ scope: "global", terminalHeight: 17 });
        // Context has 4 options; bodyMaxRows = 3 at height 17 with the 6-row inspector tray
        expect(view.output()).toContain("↓ 1/4");

        await view.press("", { downArrow: true });
        await view.press("", { downArrow: true });
        await view.press("", { downArrow: true });
        expect(view.output()).toContain("↑ 4/4");
    });

    it("omits active provider/model selection and exposes reasoning effort under General (session)", async () => {
        const view = await mountScreen({ scope: "global" });
        expect(view.output()).not.toContain("Models");
        expect(view.output()).not.toContain("Active provider");
        expect(view.output()).not.toContain("Active model");

        // Context -> Permissions -> General
        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        expect(view.output()).not.toContain("Active provider");
        expect(view.output()).not.toContain("Active model");

        // Switch to Session scope -> Reasoning effort appears under General
        await view.press("", { tab: true });
        expect(view.output()).toContain("Reasoning effort");
        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        expect(sessionStore.getSnapshot()?.settings.reasoningEffort).toBeDefined();
    });

    it("manages allowedDirs and shellApprovalRules under Permissions (session)", async () => {
        const view = await mountScreen({
            scope: "session",
            sessionSettings: {
                allowedDirs: ["/tmp/extra-a", "/tmp/extra-b"],
                shellApprovalRules: [
                    {
                        kind: "semantic",
                        operation: "git status",
                        decision: "allow",
                        constraints: {},
                        lifetime: "session",
                        label: "Allow git status",
                        scopeDescription: ["Read-only git status inside project root"],
                    },
                ],
            },
        });

        // Context -> Permissions
        await view.press("", { rightArrow: true });
        expect(view.output()).toContain("Allowed directories");
        expect(view.output()).toContain("2 dirs");
        expect(view.output()).toContain("Shell approval rules");
        expect(view.output()).toContain("1 rule");

        // Open AllowedDirsView
        await view.press("", { downArrow: true });
        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        expect(view.output()).toContain("Allowed Directories (Session)");
        expect(view.output()).toContain("/tmp/extra-a");

        // Remove first dir
        await view.press("d");
        expect(sessionStore.getSnapshot()?.settings.allowedDirs).toHaveLength(1);

        await view.press("", { escape: true });
        expect(view.output()).toContain("1 dir");

        // Open ShellRulesView and revoke rule
        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        expect(view.output()).toContain("Shell Approval Rules (Session)");
        expect(view.output()).toContain("Allow git status");
        await view.press("d");
        expect(sessionStore.getSnapshot()?.settings.shellApprovalRules).toHaveLength(0);
    });

    it("selects and resets System One model directly via multi-provider decision selector and does not expose tool output limit", async () => {
        const view = await mountScreen({
            scope: "global",
            config: {
                activeProvider: "ollama",
                model: "qwen3:4b",
                providers: { ollama: {}, openrouter: { apiKey: "sk-or" } },
            },
        });

        // Context -> Permissions -> General
        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        expect(view.output()).not.toContain("Tool output limit");

        // Select System One model
        await view.press("", { downArrow: true });
        expect(view.output()).toContain("System One model");
        expect(view.output()).toContain("disabled");
        expect(view.output()).toContain("Enter opens decision model selector");

        // Open decision model selector directly (no provider selector step), then cancel with Esc
        await view.press("", { return: true });
        await flush();
        expect(fetchDecisionModelsMock).toHaveBeenCalledWith(
            expect.objectContaining({ activeProvider: "ollama" }),
            expect.objectContaining({ purpose: "decision" }),
        );
        expect(view.output()).toContain("System One decision model");
        expect(view.output()).not.toContain("Select a provider:");
        await view.press("", { escape: true });
        expect(diskState.config.settings?.systemOne).toBeUndefined();
        expect(view.output()).toContain("System One model");

        // Re-open decision model selector and pick second decision model (openrouter)
        await view.press("", { return: true });
        await flush();
        expect(view.output()).toContain("clef-flash");
        expect(view.output()).toContain("typesafe/jev-1.13");

        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        await flush();

        expect(diskState.config.settings?.systemOne).toEqual({
            provider: "openrouter",
            model: "typesafe/jev-1.13",
        });
        expect(view.output()).toContain("openrouter / typesafe/jev-1.13");

        // Press d to reset/disable both provider and model
        await view.press("d");
        await flush();
        expect(diskState.config.settings?.systemOne).toBeUndefined();
        expect(view.output()).toContain("disabled");
    });

    it("propagates global autoAcceptEdits changes to session without creating a fake session override", async () => {
        const view = await mountScreen({
            scope: "global",
            sessionSettings: { autoAcceptEdits: false },
        });

        // Context -> Permissions
        await view.press("", { rightArrow: true });
        expect(view.output()).toContain("Auto-accept edits");
        expect(view.output()).toContain("OFF (default)");

        // Toggle ON globally
        await view.press("", { return: true });
        expect(view.output()).toContain("ON (global)");
        expect(sessionStore.getSnapshot()?.settings.autoAcceptEdits).toBeUndefined();

        // Switch to Session scope: it should inherit ON (global), not show (session)
        await view.press("", { tab: true });
        expect(view.output()).toContain("ON (global)");
    });
});

function expectResponsiveFrame(text: string, cols: number, rows: number) {
    expect(text).not.toContain("│");
    expect(text).toContain("Esc");
    const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(rows);
    for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(cols);
    }
}

describe("Settings responsive ViewFrame geometries", () => {
    const geometries: Array<[number, number]> = [
        [120, 35],
        [80, 24],
        [60, 20],
    ];

    it.each(geometries)("SettingsScreen fits cleanly at %ix%i", async (cols, rows) => {
        const view = await mountScreen({
            scope: "session",
            terminalWidth: cols,
            terminalHeight: rows,
            sessionSettings: { compactionThreshold: 0.65 },
        });
        expectResponsiveFrame(view.frame(), cols, rows);

        // Switch to General tab to test a longer list with descriptions
        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        expectResponsiveFrame(view.frame(), cols, rows);
    });

    it("renders loading and error ViewFrame cards when fetching System One decision models", async () => {
        let rejectFetch!: (err: Error) => void;
        fetchDecisionModelsMock.mockImplementationOnce(
            () => new Promise((_, reject) => { rejectFetch = reject; }),
        );

        const view = await mountScreen({
            scope: "global",
            terminalWidth: 60,
            terminalHeight: 20,
        });

        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        await view.press("", { downArrow: true });
        await view.press("", { return: true });

        expect(view.frame()).toContain("System One decision model");
        expect(view.frame()).toContain("Fetching decision models…");
        expectResponsiveFrame(view.frame(), 60, 20);

        rejectFetch(new Error("Network unreachable"));
        await flush();

        expect(view.frame()).toContain("Could not load models");
        expect(view.frame()).toContain("Network unreachable");
        expectResponsiveFrame(view.frame(), 60, 20);

        await view.press("", { escape: true });
        expect(view.frame()).toContain("System One model");
    });

    it("supports AllowedDirsView add flow and ShellRulesView Ctrl+P/N navigation", async () => {
        sessionStore._setSession(makeSession({
            allowedDirs: ["/tmp/extra-a"],
            shellApprovalRules: [
                {
                    kind: "semantic",
                    operation: "git status",
                    decision: "allow",
                    constraints: {},
                    lifetime: "session",
                    label: "Allow git status",
                    scopeDescription: ["Read-only git status"],
                },
                {
                    kind: "semantic",
                    operation: "git diff",
                    decision: "allow",
                    constraints: {},
                    lifetime: "session",
                    label: "Allow git diff",
                    scopeDescription: ["Read-only git diff"],
                },
            ],
        }));

        const stdout = new PassThrough();
        Object.assign(stdout, { columns: 80, rows: 24 });
        let lastFrame = "";
        stdout.on("data", (chunk) => { lastFrame = chunk.toString(); });
        const clean = () => lastFrame.replace(/\u001b\[[0-9;]*m/g, "");

        const dirsInst = render(
            <AllowedDirsView dirs={["/tmp/extra-a"]} terminalWidth={80} terminalHeight={24} onBack={() => {}} />,
            { stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => dirsInst.unmount());
        await flush();

        for (const h of [...inputHandlers]) h("a", {} as Key);
        await flush();
        expect(clean()).toContain("Add directory path:");
        expect(clean()).toContain("Enter confirm");
        expect(clean()).toContain("Esc cancel");
        expectResponsiveFrame(clean(), 80, 24);
        dirsInst.unmount();

        const rulesInst = render(
            <ShellRulesView
                rules={sessionStore.getSnapshot()!.settings.shellApprovalRules!}
                terminalWidth={80}
                terminalHeight={24}
                onBack={() => {}}
            />,
            { stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => rulesInst.unmount());
        await flush();

        expect(clean()).toContain("Read-only git status");
        for (const h of [...inputHandlers]) h("n", { ctrl: true } as Key);
        await flush();
        expect(clean()).toContain("Read-only git diff");
        for (const h of [...inputHandlers]) h("p", { ctrl: true } as Key);
        await flush();
        expect(clean()).toContain("Read-only git status");
    });

    it.each(geometries)("AllowedDirsView fits cleanly at %ix%i", async (cols, rows) => {
        const dirs = Array.from({ length: 12 }, (_, i) => `/tmp/project/allowed-directory-${i + 1}`);
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: cols, rows });
        let output = "";
        stdout.on("data", (chunk) => { output += chunk.toString(); });

        const instance = render(
            <AllowedDirsView dirs={dirs} terminalWidth={cols} terminalHeight={rows} onBack={() => {}} />,
            { stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());
        await flush();

        const clean = output.replace(/\u001b\[[0-9;]*m/g, "");
        expect(clean).toContain("Allowed Directories (Session)");
        expect(clean).toContain("12 custom directories");
        expectResponsiveFrame(clean, cols, rows);
    });

    it.each(geometries)("ShellRulesView fits cleanly at %ix%i", async (cols, rows) => {
        const rules = Array.from({ length: 12 }, (_, i) => ({
            kind: "semantic" as const,
            operation: `git cmd-${i + 1}`,
            decision: "allow" as const,
            constraints: {},
            lifetime: "session" as const,
            label: `Allow git command number ${i + 1}`,
            scopeDescription: [
                "Read-only git operation inside project root",
                "No file redirections or environment overrides",
            ],
        }));
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: cols, rows });
        let output = "";
        stdout.on("data", (chunk) => { output += chunk.toString(); });

        const instance = render(
            <ShellRulesView rules={rules} terminalWidth={cols} terminalHeight={rows} onBack={() => {}} />,
            { stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());
        await flush();

        const clean = output.replace(/\u001b\[[0-9;]*m/g, "");
        expect(clean).toContain("Shell Approval Rules (Session)");
        expect(clean).toContain("12 rules");
        expect(clean).toContain("Read-only git operation");
        expectResponsiveFrame(clean, cols, rows);
    });
});
