import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import { SetupWizard } from "../SetupWizard.js";
import { getAvailablePresets } from "../../helpers/providerSetup.js";
import { getRegistryProviderModels } from "../../helpers/providerRegistry.js";
import { OpenAIProvider } from "../../providers/openai.js";
import { getProvider, unregisterProvider } from "../../providers/registry.js";
import type { AppConfig } from "../../config.js";

const inputHandlers = vi.hoisted(() => new Set<(input: string, key: Key) => void>());

vi.mock("ink", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ink")>();
    const react = await import("react");
    return {
        ...actual,
        useInput: (handler: (input: string, key: Key) => void, options?: { isActive?: boolean }) => {
            const active = options?.isActive ?? true;
            react.useEffect(() => {
                if (!active) return;
                inputHandlers.add(handler);
                return () => {
                    inputHandlers.delete(handler);
                };
            }, [handler, active]);
        },
    };
});

const ENV_KEYS = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
    "AI_GATEWAY_API_KEY",
    "VERCEL_AI_GATEWAY_API_KEY",
    "GROQ_API_KEY",
    "DEEPSEEK_API_KEY",
    "OLLAMA_HOST",
    "MISTRAL_API_KEY",
    "XAI_API_KEY",
    "TOGETHER_API_KEY",
    "CEREBRAS_API_KEY",
    "FIREWORKS_API_KEY",
    "PERPLEXITY_API_KEY",
    "COHERE_API_KEY",
];

let savedEnv: Record<string, string | undefined> = {};
const cleanup: Array<() => void> = [];
const registeredTestSlugs: string[] = [];

beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
    }
});

afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    inputHandlers.clear();
    vi.restoreAllMocks();
    for (const slug of registeredTestSlugs.splice(0)) {
        unregisterProvider(slug);
    }
    for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

function stripAnsi(s: string): string {
    return s.replace(/\u001b\[[0-9;]*m/g, "");
}

async function mountWizard(options: {
    existingConfig?: AppConfig | null;
    onComplete?: (config: AppConfig) => void;
    onCancel?: () => void;
    terminalWidth?: number;
    terminalHeight?: number;
} = {}) {
    const width = options.terminalWidth ?? 100;
    const height = options.terminalHeight ?? 28;
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });

    const onComplete = options.onComplete ?? vi.fn();
    const onCancel = options.onCancel ?? vi.fn();

    const instance = render(
        <SetupWizard
            existingConfig={options.existingConfig}
            onComplete={onComplete}
            onCancel={onCancel}
            terminalWidth={width}
            terminalHeight={height}
        />,
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();

    const press = async (input = "", key: Partial<Key> = {}) => {
        for (const handler of [...inputHandlers]) {
            handler(input, key as Key);
        }
        await flush();
    };

    return {
        onComplete,
        onCancel,
        rawOutput: () => lastFrame,
        output: () => stripAnsi(lastFrame),
        lines: () => stripAnsi(lastFrame).split("\n"),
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
    expect(text).not.toContain("╮");
    expect(text).not.toContain("╭");
    expect(text).not.toContain("╰");
    expect(text).not.toContain("╯");
    expect(text).toContain("─");
    expect(text).toContain("Esc");

    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(rows);
    for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(cols);
    }
}

describe("SetupWizard", () => {
    it("supports Step 1 always-on search, arrow/Ctrl+P/N navigation, Esc clear vs exit, badges, and preset selection to Step 2", async () => {
        process.env.OPENAI_API_KEY = "sk-openai-1234567890abcdef";
        const view = await mountWizard({ terminalWidth: 100, terminalHeight: 28 });

        const initial = view.output();
        expect(initial).toContain("Cuasoh setup");
        expect(initial).toContain("Step 1 of 3");
        expect(initial).toContain("● 1. Provider ── ○ 2. Configure & Auth ── ○ 3. Model");
        expect(initial).toContain("/ filter providers…");
        expect(initial).toContain("› OpenAI");
        expect(initial).toContain("key in OPENAI_API_KEY");
        expect(initial).not.toContain("local default");
        expect(initial).not.toContain("Anthropic");
        expect(initial).not.toContain("Google Gemini");
        expect(initial).toContain("Esc exit");

        // Navigate down with ↓ and Ctrl+N, then back up with ↑ and Ctrl+P
        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› Ollama");
        await view.press("n", { ctrl: true });
        expect(view.output()).toContain("› Custom (OpenAI-compatible)");
        await view.press("p", { ctrl: true });
        expect(view.output()).toContain("› Ollama");
        await view.pressKey({ upArrow: true });
        expect(view.output()).toContain("› OpenAI");

        // Always-on search filters immediately and updates Esc hint to "Esc clear"
        const totalPresets = getAvailablePresets().length;
        await view.type("groq");
        const filtered = view.output();
        expect(filtered).toContain("/ groq█");
        expect(filtered).toMatch(new RegExp(`\\b\\d+/${totalPresets}\\b`));
        expect(filtered).toContain("› Groq");
        expect(filtered).toContain("Esc clear");
        expect(filtered).not.toContain("Esc exit");

        // First Esc clears query without calling onCancel
        await view.pressKey({ escape: true });
        expect(view.onCancel).not.toHaveBeenCalled();
        expect(view.output()).toContain("/ filter providers…");
        expect(view.output()).toContain("Esc exit");

        // PageDown / PageUp move through the list
        await view.pressKey({ pageDown: true });
        expect(view.output()).not.toContain("› OpenAI");
        await view.pressKey({ pageUp: true });
        expect(view.output()).toContain("› OpenAI");

        // Selecting OpenAI (with env key) moves to Step 2 envKeyConfirm
        await view.pressKey({ return: true });
        const step2 = view.output();
        expect(step2).toContain("Step 2 of 3");
        expect(step2).toContain("✔ 1. Provider ── ● 2. Configure & Auth ── ○ 3. Model");
        expect(step2).toContain("API Key detected in environment");
        expect(step2).toContain("Variable: OPENAI_API_KEY");
        expect(step2).toContain("sk-o••••••••cdef");
        expect(step2).toContain("[1] Use detected key");
        expect(step2).toContain("[2] Enter a different API key");

        // Esc from Step 2 returns to Step 1; second Esc cancels wizard
        await view.pressKey({ escape: true });
        expect(view.output()).toContain("Step 1 of 3");
        expect(view.onCancel).not.toHaveBeenCalled();

        await view.pressKey({ escape: true });
        expect(view.onCancel).toHaveBeenCalledTimes(1);
    });

    it("completes the custom provider flow (providerName -> baseUrl -> masked apiKey -> testing -> standalone ModelSelector -> onComplete)", async () => {
        registeredTestSlugs.push("my-local-llm");

        let resolveModels!: (models: Array<{ name: string; displayName?: string }>) => void;
        const listModelsSpy = vi.spyOn(OpenAIProvider.prototype, "listModels").mockImplementation(
            () => new Promise((resolve) => { resolveModels = resolve; }),
        );

        const view = await mountWizard({ terminalWidth: 96, terminalHeight: 28 });

        await view.type("custom");
        expect(view.output()).toContain("› Custom (OpenAI-compatible)");
        await view.pressKey({ return: true });

        // Step 2a: providerName (empty validation, then valid entry)
        expect(view.output()).toContain("Custom Provider Name:");
        await view.pressKey({ return: true });
        expect(view.output()).toContain("Please enter a provider name.");

        await view.type("My Local LLM");
        await view.pressKey({ return: true });

        // Step 2b: baseUrl
        expect(view.output()).toContain("API Base URL (optional):");
        await view.type("http://localhost:1234/v1");
        await view.pressKey({ return: true });

        // Step 2c: apiKey with mask="*"
        expect(view.output()).toContain("API Key for My Local LLM:");
        await view.type("sk-secret-999");
        const maskedView = view.output();
        expect(maskedView).not.toContain("sk-secret-999");
        expect(maskedView).toContain("*".repeat("sk-secret-999".length));
        await view.pressKey({ return: true });

        // Step 2d: testing
        const testingView = view.output();
        expect(testingView).toContain("Warming up connection to My Local LLM…");
        expect(testingView).toContain("Fetching available models from endpoint");
        expect(testingView).toContain("Esc cancel");
        expect(listModelsSpy).toHaveBeenCalledWith(
            { apiKey: "sk-secret-999", baseUrl: "http://localhost:1234/v1" },
            { purpose: "chat" },
        );

        // Resolve models -> Step 3 standalone ModelSelector (no double borders)
        resolveModels([
            { name: "llama-3.1-8b", displayName: "Llama 3.1 8B" },
            { name: "qwen2.5-coder", displayName: "Qwen 2.5 Coder" },
        ]);
        await flush();

        const modelStep = view.output();
        expect(modelStep).toContain("Cuasoh setup · My Local LLM");
        expect(modelStep).toContain("✔ 1. Provider ── ✔ 2. Configure & Auth ── ● 3. Model");
        expect(modelStep).toContain("› Llama 3.1 8B");
        expect(modelStep).toContain("Qwen 2.5 Coder");
        // Verify standalone ViewFrame (exactly 4 horizontal rules: top border, top hairline, bottom hairline, bottom border)
        const ruleLines = modelStep.split("\n").filter((l) => /^─+$/.test(l.trim()));
        expect(ruleLines).toHaveLength(4);
        expect(modelStep).not.toContain("│");

        // Navigate and select second model
        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› Qwen 2.5 Coder");
        await view.pressKey({ return: true });

        expect(view.onComplete).toHaveBeenCalledTimes(1);
        const savedConfig = (view.onComplete as ReturnType<typeof vi.fn>).mock.calls[0]![0] as AppConfig;
        expect(savedConfig.activeProvider).toBe("my-local-llm");
        expect(savedConfig.model).toBe("qwen2.5-coder");
        expect(savedConfig.providers["my-local-llm"]).toEqual({
            apiKey: "sk-secret-999",
            baseUrl: "http://localhost:1234/v1",
        });
    });

    it("renders testFailed diagnostic and supports troubleshooting navigation via ↑↓, Ctrl+P/N, 1-N, and Enter", async () => {
        const openai = getProvider("openai");
        vi.spyOn(openai, "listModels").mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:8080"));

        const view = await mountWizard({ terminalWidth: 96, terminalHeight: 28 });

        // Select OpenAI -> enter API key -> triggers listModels -> fails
        await view.type("openai");
        await view.pressKey({ return: true });
        expect(view.output()).toContain("API Key for OpenAI:");
        await view.type("sk-invalid");
        await view.pressKey({ return: true });
        await flush();

        const hasRegModels = getRegistryProviderModels("openai").length > 0;
        const manualOptionNum = hasRegModels ? 4 : 3;

        const failedText = view.output();
        expect(failedText).toContain("✖ Connection failed");
        expect(failedText).toContain("Could not connect to https://api.openai.com/v1");
        expect(failedText).toContain("Troubleshooting options:");
        expect(failedText).toContain("› [1] Retry connection");
        expect(failedText).toContain("  [2] Change Base URL");
        if (hasRegModels) {
            expect(failedText).toContain("[3] Use models from public registry");
        }
        expect(failedText).toContain(`[${manualOptionNum}] Enter model names manually`);
        expect(failedText).toContain("Esc back");

        // Navigate troubleshooting options with ↓, Ctrl+N, Ctrl+P, ↑
        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› [2] Change Base URL");
        await view.press("n", { ctrl: true });
        expect(view.output()).toContain(
            hasRegModels ? "› [3] Use models from public registry" : "› [3] Enter model names manually",
        );
        await view.press("p", { ctrl: true });
        expect(view.output()).toContain("› [2] Change Base URL");

        // Press Enter on [2] Change Base URL -> baseUrl step, then Esc back -> provider
        await view.pressKey({ return: true });
        expect(view.output()).toContain("API Base URL (optional):");
        await view.pressKey({ escape: true });
        expect(view.output()).toContain("Step 1 of 3");

        // Trigger failure again via OpenAI and jump straight to manual models via numeric hotkey
        await view.type("openai");
        await view.pressKey({ return: true });
        await view.type("sk-invalid");
        await view.pressKey({ return: true });
        await flush();
        expect(view.output()).toContain("✖ Connection failed");

        await view.press(String(manualOptionNum));
        expect(view.output()).toContain("Enter Model Names:");
        await view.type("gpt-4o, gpt-4o-mini");
        await view.pressKey({ return: true });

        expect(view.output()).toContain("Cuasoh setup · OpenAI");
        expect(view.output()).toContain("› gpt-4o");
        await view.pressKey({ return: true });
        expect(view.onComplete).toHaveBeenCalledWith(
            expect.objectContaining({
                activeProvider: "openai",
                model: "gpt-4o",
            }),
        );
    });

    it("satisfies frame invariants at 120×35, 80×24, and 60×20 and switches to compact stepper when innerWidth < 56", async () => {
        const totalPresets = getAvailablePresets().length;
        for (const [cols, rows] of [[120, 35], [80, 24], [60, 20]] as const) {
            const view = await mountWizard({ terminalWidth: cols, terminalHeight: rows });
            const text = view.output();
            assertFrameInvariants(text, cols, rows);
            expect(text).toContain("Cuasoh setup");
            expect(text).toContain("Step 1 of 3");
            expect(text).toContain("● 1. Provider ── ○ 2. Configure & Auth ── ○ 3. Model");
            if (cols === 120 && totalPresets <= 16) {
                // On a clean install with only the static presets, all rows fit at 120×35.
                expect(text).toMatch(new RegExp(`/ filter providers…\\s+${totalPresets}\\b`));
            } else {
                expect(text).toContain(`↓ 1/${totalPresets}`);
            }
        }

        // Narrower than innerWidth 56 (e.g., terminalWidth 56 -> innerWidth 52) uses compact stepper
        const compactView = await mountWizard({ terminalWidth: 56, terminalHeight: 20 });
        const compactText = compactView.output();
        assertFrameInvariants(compactText, 56, 20);
        expect(compactText).toContain("1. Provider · 2. Configure · 3. Model");
        expect(compactText).not.toContain("Configure & Auth");

        // Check frame invariants in Step 2 (testFailed) and Step 3 (model) at 60×20
        const openai = getProvider("openai");
        vi.spyOn(openai, "listModels").mockRejectedValue(
            new Error("Could not connect to endpoint due to connection refused on local socket"),
        );
        const narrowWizard = await mountWizard({ terminalWidth: 60, terminalHeight: 20 });
        await narrowWizard.type("openai");
        await narrowWizard.pressKey({ return: true });
        assertFrameInvariants(narrowWizard.output(), 60, 20);
        await narrowWizard.type("sk-test");
        await narrowWizard.pressKey({ return: true });
        await flush();
        assertFrameInvariants(narrowWizard.output(), 60, 20);
        expect(narrowWizard.output()).toContain("✖ Connection failed");
    });
});
