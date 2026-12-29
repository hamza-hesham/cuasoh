import { afterEach, describe, expect, it, vi } from "vitest";
import React, { useEffect, useState } from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import type { AppConfig } from "../../config.js";
import { saveConfig } from "../../config.js";
import type { Session } from "../../state/sessions.js";
import { sessionStore } from "../../state/SessionProvider.js";
import { setGlobalSettings } from "../../helpers/settings.js";
import { SettingsScreen } from "../SettingsScreen.js";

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

const fetchModelsMock = vi.hoisted(() =>
    vi.fn(async () => [
        { name: "clef-flash", displayName: "clef-flash" },
        { name: "typesafe/jev-1.13", displayName: "typesafe/jev-1.13" },
    ]),
);

const fetchModelsForAllProvidersMock = vi.hoisted(() =>
    vi.fn(async () => ({
        models: [
            {
                name: "gpt-5.2",
                displayName: "gpt-5.2",
                provider: "openai",
                providerDisplayName: "OpenAI",
            },
            {
                name: "claude-sonnet-4",
                displayName: "Claude Sonnet 4",
                provider: "anthropic",
                providerDisplayName: "Anthropic",
            },
        ],
        failures: [],
        providersQueried: 2,
    })),
);

vi.mock("../../helpers/modelSelection.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../helpers/modelSelection.js")>();
    return {
        ...actual,
        fetchModelsForProvider: fetchModelsMock,
        fetchModelsForAllProviders: fetchModelsForAllProvidersMock,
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
    fetchModelsMock.mockClear();
    fetchModelsForAllProvidersMock.mockClear();
    sessionStore._setSession(null);
    setGlobalSettings(undefined);
    diskState.config = {
        activeProvider: "openai",
        model: "gpt-5.2",
        providers: { openai: { apiKey: "sk-test" } },
        settings: {},
    };
});

const flush = () => new Promise(resolve => setTimeout(resolve, 40));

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
    stdout.on("data", chunk => { output += chunk.toString(); });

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
        clearOutput: () => { output = ""; },
        output: () => output.replace(/\u001b\[[0-9;]*m/g, ""),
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
        // Context has 4 options; maxVisibleOptions = max(2, 17 - 15) = 2
        expect(view.output()).toContain("↓ 2 more");

        await view.press("", { downArrow: true });
        await view.press("", { downArrow: true });
        await view.press("", { downArrow: true });
        expect(view.output()).toContain("↑ ");
    });

    it("exposes reasoning effort in Models (session) and active provider/model in Models (global)", async () => {
        const view = await mountScreen({ scope: "global" });
        // Context -> Models
        await view.press("", { rightArrow: true });
        expect(view.output()).toContain("Active provider");
        expect(view.output()).toContain("openai");
        expect(view.output()).toContain("Active model");
        expect(view.output()).toContain("gpt-5.2");

        // Switch to Session scope -> Reasoning effort appears
        await view.press("", { tab: true });
        expect(view.output()).toContain("Reasoning effort");
        await view.press("", { return: true });
        expect(sessionStore.getSnapshot()?.settings.reasoningEffort).toBeDefined();
    });

    const multiProviderConfig = {
        activeProvider: "openai",
        model: "gpt-5.2",
        providers: { openai: { apiKey: "sk-test" }, anthropic: { apiKey: "sk-ant" } },
        settings: {},
    };

    async function openActiveModelPicker(config = multiProviderConfig) {
        const view = await mountScreen({ scope: "global", config });
        await view.press("", { rightArrow: true });
        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        await flush();
        return view;
    }

    it("opens multi-provider active model picker and updates both activeProvider and model when selecting another provider's model", async () => {
        const view = await openActiveModelPicker();

        expect(fetchModelsForAllProvidersMock).toHaveBeenCalledWith(
            expect.objectContaining({ activeProvider: "openai", model: "gpt-5.2" }),
            expect.objectContaining({ purpose: "chat" }),
        );
        const pickerOutput = view.output();
        expect(pickerOutput).toContain("Active model:");
        expect(pickerOutput).toContain("All  OpenAI  Anthropic");
        expect(pickerOutput.split("\n").some((l) => l.trim() === "OpenAI")).toBe(true);
        expect(pickerOutput.split("\n").some((l) => l.trim() === "Anthropic")).toBe(true);
        expect(pickerOutput).toContain("gpt-5.2 ●");
        expect(pickerOutput).toContain("Claude Sonnet 4");

        // Move to Anthropic model and select
        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        await flush();

        expect(diskState.config.activeProvider).toBe("anthropic");
        expect(diskState.config.model).toBe("claude-sonnet-4");
        expect(view.output()).toContain("anthropic");
        expect(view.output()).toContain("claude-sonnet-4");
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

        // Context -> Models -> Permissions
        await view.press("", { rightArrow: true });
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

    it("selects and resets System One model via provider and model selectors and does not expose tool output limit", async () => {
        const view = await mountScreen({
            scope: "global",
            config: {
                activeProvider: "ollama",
                model: "qwen3:4b",
                providers: { ollama: {} },
            },
        });

        // Context -> Models -> Permissions -> General
        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        await view.press("", { rightArrow: true });
        expect(view.output()).not.toContain("Tool output limit");

        // Select System One model
        await view.press("", { downArrow: true });
        expect(view.output()).toContain("System One model");
        expect(view.output()).toContain("disabled");
        expect(view.output()).toContain("Enter opens provider & model selector");

        // Open provider selector, then cancel with Esc without changing config
        await view.press("", { return: true });
        expect(view.output()).toContain("Select a provider:");
        await view.press("", { escape: true });
        expect(diskState.config.settings?.systemOne).toBeUndefined();
        expect(view.output()).toContain("System One model");

        // Re-open provider selector, pick first provider (ollama), then pick second decision model
        await view.press("", { return: true });
        expect(view.output()).toContain("Select a provider:");
        await view.press("", { return: true });
        await flush();

        expect(fetchModelsMock).toHaveBeenCalledWith("ollama", {}, "decision");
        expect(view.output()).toContain("System One decision model (ollama):");
        expect(view.output()).toContain("clef-flash");

        await view.press("", { downArrow: true });
        await view.press("", { return: true });
        await flush();

        expect(diskState.config.settings?.systemOne).toEqual({
            provider: "ollama",
            model: "typesafe/jev-1.13",
        });
        expect(view.output()).toContain("ollama / typesafe/jev-1.13");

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

        // Context -> Models -> Permissions
        await view.press("", { rightArrow: true });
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

    it("opens active model picker progressively via onUpdate and updates live when background refresh adds models", async () => {
        let resolveAll!: (res: { models: any[]; failures: any[]; providersQueried: number }) => void;
        fetchModelsForAllProvidersMock.mockImplementationOnce(
            (_config: any, opts: any) =>
                new Promise((resolve) => {
                    resolveAll = resolve;
                    opts?.onUpdate?.({
                        models: [
                            { name: "gpt-5.2", displayName: "gpt-5.2", provider: "openai", providerDisplayName: "OpenAI" },
                        ],
                        failures: [],
                        providersQueried: 2,
                        pendingProviders: 1,
                        fromCache: true,
                    });
                }),
        );

        const view = await openActiveModelPicker();

        // Opened immediately from cache while second provider is still pending
        expect(view.output()).toContain("Active model: (refreshing…)");
        expect(view.output()).toContain("gpt-5.2");
        expect(view.output()).not.toContain("Claude Sonnet 4");

        // Second provider finishes and emits live update
        view.clearOutput();
        resolveAll({
            models: [
                { name: "gpt-5.2", displayName: "gpt-5.2", provider: "openai", providerDisplayName: "OpenAI" },
                { name: "claude-sonnet-4", displayName: "Claude Sonnet 4", provider: "anthropic", providerDisplayName: "Anthropic" },
            ],
            failures: [],
            providersQueried: 2,
        });
        await flush();

        expect(view.output()).not.toContain("(refreshing…)");
        expect(view.output()).toContain("Claude Sonnet 4");
    });

    it("does not show the active ● indicator on another provider's same-named model when picking via Active provider", async () => {
        fetchModelsMock.mockResolvedValueOnce([
            { name: "gpt-5.2", displayName: "gpt-5.2" },
            { name: "llama3.2", displayName: "llama3.2" },
        ]);

        const view = await mountScreen({
            scope: "global",
            config: {
                activeProvider: "openai",
                model: "gpt-5.2",
                providers: {
                    openai: { apiKey: "sk-test" },
                    ollama: {},
                },
                settings: {},
            },
        });

        // Context -> Models -> Active provider
        await view.press("", { rightArrow: true });
        await view.press("", { return: true });
        expect(view.output()).toContain("Select a provider:");

        // First provider in ProviderSelector is ollama (openai is excluded)
        await view.press("", { return: true });
        await flush();

        expect(fetchModelsMock).toHaveBeenCalledWith("ollama", {}, "chat");
        const text = view.output();
        expect(text).toContain("Active model (ollama):");
        expect(text).toContain("gpt-5.2");
        expect(text).toContain("llama3.2");
        expect(text).not.toContain("●");
    });

    it("clears stale models on clean empty refresh (Ctrl+R) while preserving models on refresh failure", async () => {
        const view = await openActiveModelPicker();

        expect(view.output()).toContain("gpt-5.2 ●");

        // Failed refresh returning no models preserves previously shown rows with error notice
        fetchModelsForAllProvidersMock.mockResolvedValueOnce({
            models: [],
            failures: [{ provider: "openai", displayName: "OpenAI", error: "500" }],
            providersQueried: 1,
        });
        await view.press("r", { ctrl: true });
        await flush();

        expect(fetchModelsForAllProvidersMock).toHaveBeenLastCalledWith(
            expect.objectContaining({ activeProvider: "openai", model: "gpt-5.2" }),
            expect.objectContaining({ forceRefresh: true }),
        );
        expect(view.output()).toContain("gpt-5.2");
        expect(view.output()).toContain("OpenAI: 500");
        expect(view.output()).not.toContain("No models found.");

        // Clean empty refresh clears stale models so none remain selectable
        fetchModelsForAllProvidersMock.mockResolvedValueOnce({
            models: [],
            failures: [],
            providersQueried: 1,
        });
        await view.press("r", { ctrl: true });
        await flush();

        const emptyText = view.output();
        expect(emptyText).toContain("No models found.");
        expect(emptyText).toContain("No configured providers returned any models.");
        expect(emptyText.split("\n").some((l) => l.includes("/ filter models…") && l.trimEnd().endsWith(" 0"))).toBe(true);
        expect(emptyText.split("\n").some((l) => !l.includes("active:") && l.includes("gpt-5.2"))).toBe(false);
        expect(emptyText).not.toContain("Claude Sonnet 4");

        // Pressing Enter on the cleared list does not re-select a stale model or close the picker
        await view.press("", { return: true });
        await flush();
        expect(diskState.config.model).toBe("gpt-5.2");
        expect(view.onConfigChange).not.toHaveBeenCalled();

        // Esc still closes the open picker (rather than the SettingsScreen itself)
        await view.press("", { escape: true });
        expect(view.onClose).not.toHaveBeenCalled();
        expect(view.output()).toContain("Active model");
    });

    it("drops deleted models from providers that succeeded with empty even when another provider fails on refresh", async () => {
        const view = await openActiveModelPicker();

        expect(view.output()).toContain("gpt-5.2 ●");
        expect(view.output()).toContain("Claude Sonnet 4");

        // Anthropic succeeded with [] while OpenAI failed: OpenAI's prior row survives, Anthropic's is dropped
        fetchModelsForAllProvidersMock.mockResolvedValueOnce({
            models: [],
            failures: [{ provider: "openai", displayName: "OpenAI", error: "500" }],
            providersQueried: 2,
        });
        await view.press("r", { ctrl: true });
        await flush();

        let text = view.output();
        expect(text).toContain("gpt-5.2");
        expect(text).not.toContain("Claude Sonnet 4");
        expect(text).toContain("OpenAI: 500");

        // Now OpenAI succeeded with [] while an uncached provider failed: OpenAI's stale row is cleared too
        fetchModelsForAllProvidersMock.mockResolvedValueOnce({
            models: [],
            failures: [{ provider: "gemini", displayName: "Gemini", error: "401" }],
            providersQueried: 2,
        });
        await view.press("r", { ctrl: true });
        await flush();

        text = view.output();
        expect(text).toContain("No models found.");
        expect(text).toContain("Gemini: 401");
        expect(text.split("\n").some((l) => l.includes("/ filter models…") && l.trimEnd().endsWith(" 0"))).toBe(true);
        expect(text.split("\n").some((l) => !l.includes("active:") && l.includes("gpt-5.2"))).toBe(false);
    });

    it("persists pinnedModels on Ctrl+S and records recentModels when selecting a model", async () => {
        const view = await openActiveModelPicker();

        // Pin the second model (anthropic/claude-sonnet-4) with Ctrl+S
        await view.press("", { downArrow: true });
        await view.press("s", { ctrl: true });
        await flush();

        expect(diskState.config.settings?.pinnedModels).toEqual(["anthropic/claude-sonnet-4"]);
        expect(view.output().split("\n").some((l) => l.trim() === "Pinned")).toBe(true);
        expect(view.output()).toContain("Claude Sonnet 4 ★");

        // Select it and confirm recentModels is recorded
        await view.press("", { return: true });
        await flush();

        expect(diskState.config.activeProvider).toBe("anthropic");
        expect(diskState.config.model).toBe("claude-sonnet-4");
        expect(diskState.config.settings?.recentModels).toEqual(["anthropic/claude-sonnet-4"]);
    });

    it("reflects Ctrl+S stars immediately inside the single-provider picker opened via Active provider", async () => {
        fetchModelsMock.mockResolvedValueOnce([
            { name: "gpt-5.2", displayName: "gpt-5.2" },
            { name: "llama3.2", displayName: "llama3.2" },
        ]);

        const view = await mountScreen({
            scope: "global",
            config: {
                activeProvider: "openai",
                model: "gpt-5.2",
                providers: { openai: { apiKey: "sk-test" }, ollama: {} },
                settings: {},
            },
        });

        // Context -> Models -> Active provider -> ollama
        await view.press("", { rightArrow: true });
        await view.press("", { return: true });
        await view.press("", { return: true });
        await flush();

        await view.press("", { downArrow: true });
        await view.press("s", { ctrl: true });
        await flush();

        expect(diskState.config.settings?.pinnedModels).toEqual(["ollama/llama3.2"]);
        expect(view.output()).toContain("llama3.2 ★");
        expect(view.output().split("\n").some((l) => l.trim() === "Pinned")).toBe(true);
    });

    it("serializes back-to-back Ctrl+S and Enter writes so neither pinnedModels nor the model switch is lost", async () => {
        const view = await openActiveModelPicker();
        await view.press("", { downArrow: true });

        let releaseFirstSave!: () => void;
        const firstSaveGate = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
        const saveMock = vi.mocked(saveConfig);
        const defaultImpl = saveMock.getMockImplementation()!;
        saveMock.mockImplementationOnce(async (cfg: AppConfig) => {
            await firstSaveGate;
            await defaultImpl(cfg);
        });

        // Trigger Ctrl+S (in-flight) and Enter immediately before the first write completes.
        for (const handler of [...inputHandlers]) handler("s", { ctrl: true } as Key);
        for (const handler of [...inputHandlers]) handler("", { return: true } as Key);

        releaseFirstSave();
        await flush();
        await flush();

        expect(diskState.config.activeProvider).toBe("anthropic");
        expect(diskState.config.model).toBe("claude-sonnet-4");
        expect(diskState.config.settings?.pinnedModels).toEqual(["anthropic/claude-sonnet-4"]);
        expect(diskState.config.settings?.recentModels).toEqual(["anthropic/claude-sonnet-4"]);
    });
});
