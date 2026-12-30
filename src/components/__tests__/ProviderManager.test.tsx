import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { AppConfig } from "../../config.js";
import type { AIProvider, ModelInfo, ProviderConnectionConfig } from "../../providers/types.js";
import { ProviderConfigView, ProviderManager } from "../ProviderManager.js";
import type { ManagedProvider } from "../../hooks/useProviderManager.js";

const mockState = vi.hoisted(() => {
    const providerModels = new Map<string, ModelInfo[]>();
    const providerErrors = new Map<string, Error>();
    const listModelsPending = new Map<string, Promise<ModelInfo[]>>();
    let registryProviders: Array<{
        name: string;
        displayName: string;
        isBuiltIn: boolean;
        configured: boolean;
    }> = [];
    let config: AppConfig = {
        activeProvider: "ollama",
        model: "llama3.2",
        providers: {},
    };
    return {
        providerModels,
        providerErrors,
        listModelsPending,
        get registryProviders() { return registryProviders; },
        set registryProviders(v) { registryProviders = v; },
        get config() { return config; },
        set config(v) { config = v; },
    };
});

vi.mock("../../config.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../config.js")>();
    return {
        ...actual,
        loadConfig: vi.fn(async () => JSON.parse(JSON.stringify(mockState.config))),
        saveConfig: vi.fn(async (cfg: AppConfig) => {
            mockState.config = JSON.parse(JSON.stringify(cfg));
        }),
    };
});

vi.mock("../../providers/registry.js", () => {
    const makeProvider = (entry: { name: string; displayName: string; configured: boolean }): AIProvider => ({
        name: entry.name,
        displayName: entry.displayName,
        isConfigured: (cfg?: ProviderConnectionConfig) => entry.configured || Boolean(cfg?.apiKey || cfg?.baseUrl || cfg?.customModels),
        listModels: async (_cfg?: ProviderConnectionConfig) => {
            const pending = mockState.listModelsPending.get(entry.name);
            if (pending) return pending;
            const err = mockState.providerErrors.get(entry.name);
            if (err) throw err;
            return mockState.providerModels.get(entry.name) ?? [];
        },
        chat: vi.fn(),
        generate: vi.fn(),
    } as unknown as AIProvider);

    return {
        listProviders: () => mockState.registryProviders.map(makeProvider),
        getProvider: (name: string) => {
            const found = mockState.registryProviders.find((p) => p.name === name);
            return makeProvider(found ?? { name, displayName: name, configured: false });
        },
        registerProvider: vi.fn((name: string, p: AIProvider) => {
            if (!mockState.registryProviders.some((r) => r.name === name)) {
                mockState.registryProviders.push({
                    name,
                    displayName: p.displayName || name,
                    isBuiltIn: false,
                    configured: true,
                });
            }
        }),
        unregisterProvider: vi.fn((name: string) => {
            mockState.registryProviders = mockState.registryProviders.filter((p) => p.name !== name);
        }),
    };
});

vi.mock("../../helpers/modelSelection.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../helpers/modelSelection.js")>();
    return {
        ...actual,
        invalidateProviderModelsCache: vi.fn(),
        preloadModelsForAllProviders: vi.fn(async () => {}),
    };
});

vi.mock("../../helpers/providerRegistry.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../helpers/providerRegistry.js")>();
    return {
        ...actual,
        getRegistryProviderModels: vi.fn(() => []),
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    mockState.providerModels.clear();
    mockState.providerErrors.clear();
    mockState.listModelsPending.clear();
});

const flush = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");

function createMockStdin() {
    const stdin = new PassThrough() as PassThrough & {
        isTTY: boolean;
        setRawMode: (mode: boolean) => void;
        ref: () => void;
        unref: () => void;
    };
    stdin.isTTY = true;
    stdin.setRawMode = () => {};
    stdin.ref = () => {};
    stdin.unref = () => {};
    return stdin;
}

describe("ProviderConfigView editing", () => {
    const baseProvider: ManagedProvider = {
        name: "groq",
        displayName: "Groq",
        isBuiltIn: false,
        isConfigured: true,
        isActive: false,
        config: {
            apiKey: "old-key",
            baseUrl: "https://api.groq.com/openai/v1",
            customModels: "llama-3.1-8b",
        },
        builtInConfig: undefined,
    };

    it("allows typing, pasting, tabbing across fields, ignoring focus sequences, and saving", async () => {
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: 90, rows: 24 });
        const stdin = createMockStdin();
        let output = "";
        stdout.on("data", (chunk) => { output += chunk.toString(); });

        const onDone = vi.fn().mockResolvedValue(undefined);
        const onClose = vi.fn();

        const instance = render(
            <ProviderConfigView
                provider={baseProvider}
                onDone={onDone}
                onClose={onClose}
                terminalHeight={24}
                terminalWidth={90}
            />,
            { stdin: stdin as unknown as NodeJS.ReadStream, stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());
        await flush();

        // Append text and send focus sequence to field 0 (API Key)
        stdin.write("-new");
        await flush();
        stdin.write("\x1b[O\x1b[I");
        await flush();

        // Switch to field 1 (Base URL) via Tab and append /v2
        stdin.write("\t");
        await flush();
        stdin.write("/v2");
        await flush();

        // Switch to field 2 (Custom Models) via Down arrow and paste extra model
        stdin.write("\x1b[B");
        await flush();
        stdin.write(",mixtral-8x7b");
        await flush();

        // Submit with Enter
        stdin.write("\r");
        await flush();

        expect(onDone).toHaveBeenCalledWith({
            apiKey: "old-key-new",
            baseUrl: "https://api.groq.com/openai/v1/v2",
            customModels: "llama-3.1-8b,mixtral-8x7b",
        });
        expect(output).toContain("Edit: Groq (groq)");
    });
});

describe("ProviderManager", () => {
    function seedProviders(extraCount = 0) {
        mockState.registryProviders = [
            { name: "ollama", displayName: "Ollama", isBuiltIn: true, configured: true },
            { name: "openai", displayName: "OpenAI", isBuiltIn: true, configured: false },
            { name: "anthropic", displayName: "Anthropic", isBuiltIn: true, configured: true },
            { name: "groq", displayName: "Groq", isBuiltIn: false, configured: true },
            { name: "openrouter", displayName: "OpenRouter", isBuiltIn: false, configured: true },
        ];
        const providersConfig: Record<string, ProviderConnectionConfig> = {
            anthropic: { apiKey: "sk-ant-1234" },
            groq: {
                apiKey: "gsk_secret_9876",
                baseUrl: "https://api.groq.com/openai/v1",
                customModels: "llama-3.3-70b, mixtral-8x7b",
            },
            openrouter: {
                apiKey: "sk-or-4321",
                baseUrl: "https://openrouter.ai/api/v1",
            },
        };
        for (let i = 0; i < extraCount; i++) {
            const id = `custom-${i + 1}`;
            mockState.registryProviders.push({
                name: id,
                displayName: `Custom Provider ${i + 1}`,
                isBuiltIn: false,
                configured: true,
            });
            providersConfig[id] = { baseUrl: `https://api-${i + 1}.example.com/v1` };
        }
        mockState.config = {
            activeProvider: "ollama",
            model: "llama3.2",
            providers: providersConfig,
        };
    }

    beforeEach(() => {
        seedProviders();
    });

    async function mountManager(width = 100, height = 28) {
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: width, rows: height });
        const stdin = createMockStdin();
        let lastFrame = "";
        stdout.on("data", (chunk) => {
            const str = chunk.toString();
            if (str.length > 0) lastFrame = str;
        });

        const onConfigChange = vi.fn((cfg: AppConfig) => {
            mockState.config = cfg;
        });
        const onClose = vi.fn();

        const instance = render(
            <ProviderManager
                activeProvider={mockState.config.activeProvider}
                activeModel={mockState.config.model}
                initialConfig={mockState.config}
                onConfigChange={onConfigChange}
                onClose={onClose}
                terminalWidth={width}
                terminalHeight={height}
            />,
            { stdin: stdin as unknown as NodeJS.ReadStream, stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());
        await flush();

        const send = async (seq: string, waitMs = 50) => {
            stdin.write(seq);
            await flush(waitMs);
        };

        return {
            onConfigChange,
            onClose,
            raw: () => lastFrame,
            frame: () => stripAnsi(lastFrame),
            send,
            esc: () => send("\x1b", 80),
        };
    }

    it("renders ViewFrame list with 1-line rows, active dot, status, and static 2-line inspector tray", async () => {
        const view = await mountManager(100, 28);
        const text = view.frame();

        expect(text).toContain("Provider Manager");
        expect(text).not.toContain("│");
        expect(text).toContain("› Ollama ●");
        expect(text).toContain("active");
        expect(text).toContain("not configured");
        expect(text).toContain("built-in · ollama · http://localhost:11434");

        // Move down to Groq (index 3: ollama -> openai -> anthropic -> groq) using Ctrl+N and Down arrow
        await view.send("\x0e"); // Ctrl+N -> openai
        await view.send("\x1b[B"); // Down -> anthropic
        await view.send("\x1b[B"); // Down -> groq

        const groqText = view.frame();
        expect(groqText).toContain("› Groq");
        expect(groqText).toContain("custom · groq · https://api.groq.com/openai/v1");
        expect(groqText).toContain("key ••••9876 · models: llama-3.3-70b, mixtral-8x7b");

        // Open edit view via Enter, then cancel back via Esc
        await view.send("\r");
        expect(view.frame()).toContain("Edit: Groq (groq)");
        await view.esc();
        expect(view.frame()).toContain("Provider Manager");
    });

    it("supports slash-activated search while keeping hotkeys inert until Return", async () => {
        const view = await mountManager(100, 28);

        // Press '/' to enter search mode
        await view.send("/");
        const enterSearchText = view.frame();
        expect(enterSearchText).toContain("/ █");
        expect(enterSearchText).toContain("↑↓ move");
        expect(enterSearchText).toContain("Enter done");
        expect(enterSearchText).toContain("Esc clear");
        expect(enterSearchText).not.toContain("t test");
        expect(enterSearchText).not.toContain("n add");

        // Typing 'a' and 'n' (which are activate/add hotkeys when not searching) filters instead of firing hotkeys
        await view.send("a");
        await view.send("n");
        const searchingText = view.frame();
        expect(searchingText).toContain("/ an█");
        expect(searchingText).toContain("1/5");
        expect(searchingText).toContain("› Anthropic");
        expect(searchingText).toContain("Enter done");
        expect(searchingText).toContain("Esc clear");
        expect(searchingText).not.toContain("t test");
        expect(searchingText).not.toContain("n add");
        expect(searchingText).not.toContain("Add Provider");

        // Return exits search editing while keeping filter applied
        await view.send("\r");
        const afterReturnText = view.frame();
        expect(afterReturnText).toContain("/ an");
        expect(afterReturnText).toContain("› Anthropic");
        expect(afterReturnText).toContain("Enter edit");
        expect(afterReturnText).toContain("Esc clear");

        // First Esc clears query and restores full list; second Esc closes manager
        await view.esc();
        const clearedText = view.frame();
        expect(clearedText).toContain("5");
        expect(clearedText).toContain("Esc close");
        expect(view.onClose).not.toHaveBeenCalled();

        await view.esc();
        expect(view.onClose).toHaveBeenCalledTimes(1);
    });

    it("renders delete confirmation ViewFrame only for custom providers and deletes on y", async () => {
        const view = await mountManager(100, 28);

        // Built-in Ollama is selected initially -> 'd' should not open delete confirm
        await view.send("d");
        expect(view.frame()).not.toContain("Delete provider");

        // Navigate to Groq (custom)
        await view.send("\x1b[B");
        await view.send("\x1b[B");
        await view.send("\x1b[B");
        await view.send("d");

        const confirmText = view.frame();
        expect(confirmText).toContain("Delete provider");
        expect(confirmText).toContain('Delete provider "Groq (groq)"?');
        expect(confirmText).toContain("y delete");
        expect(confirmText).toContain("Esc cancel");
        expect(confirmText).not.toContain("│");

        // Cancel with n
        await view.send("n");
        expect(view.frame()).toContain("Provider Manager");
        expect(view.frame()).toContain("Groq");

        // Open delete again and confirm with y
        await view.send("d");
        await view.send("y");
        expect(view.frame()).toContain("Provider Manager");
        expect(view.frame()).not.toContain("Groq");
        expect(mockState.config.providers?.groq).toBeUndefined();
    });

    it("renders test result ViewFrame for success (clipped models) and failure, dismissing on any key", async () => {
        mockState.providerModels.set(
            "ollama",
            Array.from({ length: 25 }, (_, i) => ({ name: `model-${i + 1}`, displayName: `Model ${i + 1}` })),
        );
        mockState.providerErrors.set("openai", new Error("Unauthorized (401)"));

        const view = await mountManager(80, 24);

        // Test Ollama -> success modal bounded to bodyMaxRows
        await view.send("t");
        const successText = view.frame();
        expect(successText).toContain("Connection Successful");
        expect(successText).toContain("Found 25 models");
        expect(successText).toContain("… and");
        expect(successText).toContain("any key dismiss");
        expect(successText).not.toContain("│");

        // Dismiss with space
        await view.send(" ");
        expect(view.frame()).toContain("Provider Manager");

        // Move to OpenAI -> failure modal
        await view.send("\x1b[B");
        await view.send("t");
        const failText = view.frame();
        expect(failText).toContain("Connection Failed");
        expect(failText).toContain("Unauthorized (401)");
        expect(failText).toContain("any key dismiss");

        await view.send("x");
        expect(view.frame()).toContain("Provider Manager");
    });

    it("renders activation loading and activation error ViewFrames with opt-in Enter and Esc cancel", async () => {
        let resolveModels!: (models: ModelInfo[]) => void;
        mockState.listModelsPending.set(
            "openai",
            new Promise<ModelInfo[]>((res) => {
                resolveModels = res;
            }),
        );

        const view = await mountManager(80, 24);
        await view.send("\x1b[B"); // OpenAI
        await view.send("a");

        const loadingText = view.frame();
        expect(loadingText).toContain("Activate openai");
        expect(loadingText).toContain("Fetching models…");
        expect(loadingText).not.toContain("│");

        // Resolve empty -> transitions to activationError
        resolveModels([]);
        await flush();

        const errorText = view.frame();
        expect(errorText).toContain("Activation failed: OpenAI");
        expect(errorText).toContain("Enter activate anyway");
        expect(errorText).toContain("Esc cancel");

        // Esc cancels back to main list
        await view.esc();
        expect(view.frame()).toContain("Provider Manager");

        // Trigger activation error again and press Enter to activate anyway
        mockState.listModelsPending.delete("openai");
        mockState.providerErrors.set("openai", new Error("Connection refused"));
        await view.send("a");
        expect(view.frame()).toContain("Activation failed: OpenAI");
        await view.send("\r");
        expect(mockState.config.activeProvider).toBe("openai");
    });

    it.each([
        [120, 35],
        [80, 24],
        [60, 20],
    ])("fits cleanly in %dx%d without side borders, overflow, or missing Esc hint", async (cols, rows) => {
        seedProviders(12);
        mockState.providerModels.set(
            "ollama",
            Array.from({ length: 30 }, (_, i) => ({ name: `long-model-name-${i + 1}`, displayName: `Very Long Model Name Number ${i + 1}` })),
        );

        const view = await mountManager(cols, rows);
        const assertFrameFits = (frameText: string) => {
            expect(frameText).not.toContain("│");
            const lines = frameText.replace(/\n$/, "").split("\n");
            expect(lines.length).toBeLessThanOrEqual(rows);
            for (const line of lines) {
                expect(line.length).toBeLessThanOrEqual(cols);
            }
        };

        const mainText = view.frame();
        assertFrameFits(mainText);
        expect(mainText).toContain("Esc");

        // Check testResult at same viewport
        await view.send("t");
        const testText = view.frame();
        assertFrameFits(testText);
        expect(testText).toContain("Connection Successful");
        await view.send(" ");

        // Check edit view at same viewport
        await view.send("\r");
        const editText = view.frame();
        assertFrameFits(editText);
        expect(editText).toContain("Esc");
        await view.esc();

        // Check delete confirm on custom provider
        await view.send("\x1b[B");
        await view.send("\x1b[B");
        await view.send("\x1b[B");
        await view.send("d");
        const delText = view.frame();
        assertFrameFits(delText);
        expect(delText).toContain("Esc");
    });
});
