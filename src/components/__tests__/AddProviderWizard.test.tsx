import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import type { AppConfig } from "../../config.js";
import type { ModelInfo, ProviderConnectionConfig } from "../../providers/types.js";
import { AddProviderWizard } from "../AddProviderWizard.js";

const mockProbe = vi.hoisted(() => ({
    listModels: vi.fn<(cfg: ProviderConnectionConfig) => Promise<ModelInfo[]>>(),
}));

vi.mock("../../providers/registry.js", () => ({
    listProviders: () => [
        { name: "ollama", displayName: "Ollama" },
        { name: "openai", displayName: "OpenAI" },
        { name: "gemini", displayName: "Gemini" },
        { name: "anthropic", displayName: "Anthropic" },
    ],
}));

vi.mock("../../providers/openai.js", () => ({
    OpenAIProvider: class MockOpenAIProvider {
        name = "openai";
        displayName = "OpenAI";
        listModels(cfg: ProviderConnectionConfig) {
            return mockProbe.listModels(cfg);
        }
    },
}));

vi.mock("../../helpers/providerRegistry.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../helpers/providerRegistry.js")>();
    return {
        ...actual,
        getRegistryProviderModels: vi.fn(() => []),
    };
});

const cleanup: Array<() => void> = [];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    savedEnv.GROQ_API_KEY = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    mockProbe.listModels.mockReset();
    mockProbe.listModels.mockResolvedValue([
        { name: "llama-3.3-70b", displayName: "Llama 3.3 70B" },
        { name: "mixtral-8x7b", displayName: "Mixtral 8x7B" },
    ]);
});

afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    if (savedEnv.GROQ_API_KEY !== undefined) process.env.GROQ_API_KEY = savedEnv.GROQ_API_KEY;
    else delete process.env.GROQ_API_KEY;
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

const baseConfig: AppConfig = {
    activeProvider: "ollama",
    model: "llama3.2",
    providers: {},
};

async function mountWizard(width = 100, height = 28) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    const stdin = createMockStdin();
    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.length > 0) lastFrame = str;
    });

    const onComplete = vi.fn();
    const onCancel = vi.fn();

    const instance = render(
        <AddProviderWizard
            existingConfig={baseConfig}
            onComplete={onComplete}
            onCancel={onCancel}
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

    const type = async (text: string) => {
        for (const ch of text) {
            await send(ch, 25);
        }
    };

    return {
        onComplete,
        onCancel,
        frame: () => stripAnsi(lastFrame),
        send,
        type,
        esc: () => send("\x1b", 80),
    };
}

describe("AddProviderWizard", () => {
    it("supports always-on preset search, Esc clearing/cancelling, and completing preset flow", async () => {
        process.env.GROQ_API_KEY = "gsk_env_123456";
        const view = await mountWizard(100, 28);
        const initial = view.frame();

        expect(initial).toContain("Add Provider");
        expect(initial).toContain("Preset");
        expect(initial).not.toContain("│");

        // Always-on search without pressing '/'
        await view.type("groq");
        const filtered = view.frame();
        expect(filtered).toContain("/ groq█");
        expect(filtered).toContain("› Groq");
        expect(filtered).toContain("(key in GROQ_API_KEY)");

        // Esc clears non-empty query before cancelling
        await view.esc();
        expect(view.onCancel).not.toHaveBeenCalled();
        expect(view.frame()).not.toContain("/ groq█");

        // Filter again and select Groq -> Base URL -> API Key -> Test -> ModelSelector -> onComplete
        await view.type("groq");
        await view.send("\r");
        expect(view.frame()).toContain("Base URL");
        expect(view.frame()).toContain("Groq");

        await view.send("\r");
        expect(view.frame()).toContain("API Key");
        expect(view.frame()).toContain("Detected in GROQ_API_KEY");

        await view.send("\r");
        await flush(60);
        // Step 'done' renders standalone ModelSelector with discovered models
        const doneText = view.frame();
        expect(doneText).toContain("Select a default model for Groq:");
        expect(doneText).toContain("Llama 3.3 70B");

        await view.send("\r");
        expect(view.onComplete).toHaveBeenCalledWith(baseConfig, {
            providerName: "groq",
            displayName: "Groq",
            baseUrl: "https://api.groq.com/openai/v1",
            apiKey: "gsk_env_123456",
            modelName: "llama-3.3-70b",
        });
    });

    it("supports custom provider flow, name/model validation errors, and probe failure fallback", async () => {
        mockProbe.listModels.mockRejectedValueOnce(new Error("ECONNREFUSED"));
        const view = await mountWizard(100, 28);

        // Select Custom Provider via always-on search
        await view.type("custom");
        expect(view.frame()).toContain("› Custom");
        await view.send("\r");

        expect(view.frame()).toContain("Name");
        expect(view.frame()).toContain("Provider name");

        // Empty submit triggers validation error
        await view.send("\r");
        expect(view.frame()).toContain("Provider name is required.");

        // Reserved name triggers validation error
        await view.type("ollama");
        await view.send("\r");
        expect(view.frame()).toContain('reserved name');

        // Clear via backspaces and enter valid custom provider name
        for (let i = 0; i < 6; i++) await view.send("\x7f", 15);
        await view.type("my-local");
        await view.send("\r");

        expect(view.frame()).toContain("Base URL");
        await view.type("http://localhost:8080/v1");
        await view.send("\r");

        expect(view.frame()).toContain("API Key");
        await view.send("\r");
        await flush(60);

        // Probe failed -> customModels step
        const modelsStepText = view.frame();
        expect(modelsStepText).toContain("Models");
        expect(modelsStepText).toContain("Test failed: ECONNREFUSED");

        // Empty custom models submit shows error
        await view.send("\r");
        expect(view.frame()).toContain("Enter at least one model name");

        await view.type("qwen2.5, mistral-7b");
        await view.send("\r");
        expect(view.frame()).toContain("Select a default model for my-local:");
        expect(view.frame()).toContain("qwen2.5");

        await view.send("\r");
        expect(view.onComplete).toHaveBeenCalledWith(baseConfig, {
            providerName: "my-local",
            displayName: "my-local",
            baseUrl: "http://localhost:8080/v1",
            modelName: "qwen2.5",
        });
    });

    it.each([
        [120, 35],
        [80, 24],
        [60, 20],
    ])("fits cleanly in %dx%d across preset list and form steps", async (cols, rows) => {
        const view = await mountWizard(cols, rows);
        const assertFrameFits = (frameText: string) => {
            expect(frameText).not.toContain("│");
            const lines = frameText.replace(/\n$/, "").split("\n");
            expect(lines.length).toBeLessThanOrEqual(rows);
            for (const line of lines) {
                expect(line.length).toBeLessThanOrEqual(cols);
            }
            expect(frameText).toContain("Esc");
        };

        // Preset list step
        assertFrameFits(view.frame());

        // Navigate into custom provider Name step
        await view.type("custom");
        await view.send("\r");
        assertFrameFits(view.frame());
    });
});
