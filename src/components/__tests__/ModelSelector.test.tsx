import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import { ModelSelector, type Model } from "../ModelSelector.js";
import { clearDynamicModelCatalog, updateDynamicModelCatalog } from "../../helpers/models.js";

const inputHandlers = vi.hoisted(() => new Set<(input: string, key: Key) => void>());

vi.mock("ink", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ink")>();
    const react = await import("react");
    return {
        ...actual,
        useInput: (handler: (input: string, key: Key) => void) => {
            react.useEffect(() => {
                inputHandlers.add(handler);
                return () => { inputHandlers.delete(handler); };
            }, [handler]);
        },
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
    inputHandlers.clear();
    clearDynamicModelCatalog();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));
const m = (name: string, provider?: string, providerDisplayName?: string, displayName = name): Model => ({
    name,
    ...(displayName !== undefined ? { displayName } : {}),
    ...(provider ? { provider } : {}),
    ...(providerDisplayName ? { providerDisplayName } : {}),
});

async function mountSelector(options: {
    models: Model[];
    activeModel?: string;
    activeProvider?: string;
    pinnedModels?: string[];
    recentModels?: string[];
    onTogglePin?: (model: Model) => void;
    isRefreshing?: boolean;
    onRefresh?: () => void;
    onSelect?: (model: Model) => void;
    onCancel?: () => void;
    terminalWidth?: number;
    terminalHeight?: number;
}) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: options.terminalWidth ?? 100, rows: options.terminalHeight ?? 24 });
    let lastOutput = "";
    stdout.on("data", (chunk) => { lastOutput += chunk.toString(); });

    const onSelect = options.onSelect ?? vi.fn();
    const onCancel = options.onCancel ?? vi.fn();
    const makeEl = (overrides: Partial<typeof options> = {}) => {
        const merged = { ...options, ...overrides };
        return (
            <ModelSelector
                models={merged.models}
                activeModel={merged.activeModel}
                activeProvider={merged.activeProvider}
                pinnedModels={merged.pinnedModels}
                recentModels={merged.recentModels}
                onTogglePin={merged.onTogglePin}
                isRefreshing={merged.isRefreshing}
                onRefresh={merged.onRefresh}
                onSelect={onSelect}
                onCancel={onCancel}
                terminalWidth={merged.terminalWidth ?? 100}
                terminalHeight={merged.terminalHeight ?? 24}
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
        onSelect,
        onCancel,
        rawOutput: () => lastOutput,
        output: () => lastOutput.replace(/\u001b\[[0-9;]*m/g, ""),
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

describe("ModelSelector", () => {
    const multiProviderModels: Model[] = [
        m("gpt-4o", "openai", "OpenAI"),
        m("gpt-4o", "openrouter", "OpenRouter"),
        m("claude-sonnet-4", "anthropic", "Anthropic", "Claude Sonnet 4"),
    ];

    it("renders horizontal-only borders with inline scope tabs, quiet group headers, and marks only the active (provider, model) pair", async () => {
        const view = await mountSelector({ models: multiProviderModels, activeProvider: "openrouter", activeModel: "gpt-4o" });
        const raw = view.rawOutput();
        const text = view.output();
        const lines = text.split("\n");

        // Only top/bottom borders and inner hairlines — no side border box characters.
        expect(text).not.toContain("│");
        expect(text).not.toContain("┌");
        expect(text).not.toContain("╭");
        expect(text).toContain("─");
        // No hardcoded slate backgrounds (#1e293b / #262b36 / #163544) or ANSI white (37m).
        expect(raw).not.toMatch(/48;2;(30;41;59|38;43;54|22;53;68)m/);
        expect(raw).not.toMatch(/\u001b\[(?:[^m]*;)?37(?:;[^m]*)?m/);

        // Inline scope tabs in header without duplicated active header or provider counts.
        const headerLine = lines.find((l) => l.includes("Select model")) ?? "";
        expect(headerLine).toContain("All");
        expect(headerLine).toContain("OpenAI");
        expect(headerLine).toContain("OpenRouter");
        expect(headerLine).toContain("Anthropic");
        expect(headerLine).not.toContain("active:");
        expect(text).not.toContain("OpenAI (1)");
        expect(text).not.toContain("OpenRouter (1)");
        expect(text).not.toContain("Anthropic (1)");
        expect(text).not.toContain("☆");

        // Grouped rows don't repeat provider labels; active dot appears only on OpenRouter's gpt-4o.
        const gptLines = lines.filter((l) => l.includes("gpt-4o"));
        expect(gptLines).toHaveLength(2);
        expect(gptLines[0]).not.toContain("●");
        expect(gptLines[1]).toContain("› gpt-4o ●");
        expect(gptLines[1]).not.toContain("● active");
        expect(text).toContain("Claude Sonnet 4");
        expect(text).not.toContain("OpenRouter / gpt-4o");

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenCalledWith(multiProviderModels[1]);
    });

    it("filters immediately on typing without pressing '/', supports @provider queries, shows provider labels in flat search, and clears query on Esc", async () => {
        const view = await mountSelector({ models: multiProviderModels, activeProvider: "openai", activeModel: "gpt-4o" });
        await view.type("@anthropic sonnet");

        const text = view.output();
        expect(text).toContain("/ @anthropic sonnet█");
        expect(text).toContain("1/3");
        const lines = text.split("\n");
        expect(lines.find((l) => l.includes("› Claude Sonnet 4") && l.includes("Anthropic"))).toBeDefined();
        expect(lines.filter((l) => l.trim() === "OpenAI")).toHaveLength(0);

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenCalledWith(multiProviderModels[2]);

        // First Esc clears the query without cancelling; second Esc cancels.
        await view.pressKey({ escape: true });
        expect(view.onCancel).not.toHaveBeenCalled();
        expect(view.output()).toContain("3");

        await view.pressKey({ escape: true });
        expect(view.onCancel).toHaveBeenCalledTimes(1);
    });

    it("cycles provider scope with Tab, Shift+Tab, and left/right arrows including wrap-around and focuses active model", async () => {
        const models: Model[] = [
            m("gpt-4o", "openai", "OpenAI"),
            m("claude-3.7-sonnet", "openrouter", "OpenRouter"),
            m("gpt-4o", "openrouter", "OpenRouter"),
            m("claude-sonnet-4", "anthropic", "Anthropic", "Claude Sonnet 4"),
        ];
        const view = await mountSelector({ models, activeProvider: "openrouter", activeModel: "gpt-4o", terminalWidth: 40 });

        await view.pressKey({ tab: true });
        let text = view.output();
        expect(text).toContain("Tab: OpenAI");
        expect(text).toContain("› gpt-4o");
        expect(text).not.toContain("●");

        await view.pressKey({ tab: true });
        text = view.output();
        expect(text).toContain("Tab: OpenRouter");
        expect(text).toContain("› gpt-4o ●");
        expect(text).toContain("claude-3.7-sonnet");

        await view.pressKey({ rightArrow: true });
        expect(view.output()).toContain("Tab: Anthropic");
        expect(view.output()).toContain("› Claude Sonnet 4");

        await view.pressKey({ tab: true });
        expect(view.output()).toContain("Tab: All");

        await view.pressKey({ tab: true, shift: true });
        expect(view.output()).toContain("Tab: Anthropic");
        expect(view.output()).toContain("› Claude Sonnet 4");

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenCalledWith(models[3]);
    });

    it("combines always-on search with provider scoping and shows scoped empty messages", async () => {
        const view = await mountSelector({ models: multiProviderModels, activeProvider: "openai", activeModel: "gpt-4o", terminalWidth: 40 });
        await view.type("gpt-4o");
        expect(view.output()).toContain("2/3");

        await view.pressKey({ tab: true });
        expect(view.output()).toContain("Tab: OpenAI");
        expect(view.output()).toContain("1/1");
        expect(view.output()).toContain("› gpt-4o ●");

        await view.pressKey({ tab: true }, 2);
        const text = view.output();
        expect(text).toContain("Tab: Anthropic");
        expect(text).toContain("0/1");
        expect(text).toContain('No models match "gpt-4o" in Anthropic.');
        expect(text).toContain("Esc clear");
        expect(text).not.toContain("Esc close");
    });

    it("renders Pinned & recent section at the top with stars only on pinned rows and toggles pins with Ctrl+S while keeping cursor anchored", async () => {
        const onTogglePin = vi.fn();
        const view = await mountSelector({
            models: multiProviderModels,
            activeProvider: "openai",
            activeModel: "gpt-4o",
            pinnedModels: ["anthropic/claude-sonnet-4"],
            recentModels: ["openrouter/gpt-4o"],
            onTogglePin,
        });

        const text = view.output();
        expect(text).toContain("Pinned & recent");
        expect(text).not.toContain("☆");
        const lines = text.split("\n");
        expect(lines.find((l) => l.includes("Claude Sonnet 4 ★") && l.includes("Anthropic"))).toBeDefined();
        expect(lines.find((l) => l.includes("gpt-4o") && l.includes("OpenRouter") && !l.includes("★"))).toBeDefined();
        expect(lines.some((l) => l.trim() === "OpenAI")).toBe(true);
        expect(lines.some((l) => l.trim() === "Anthropic")).toBe(false);
        expect(text).toContain("Ctrl+S star");

        // Cursor starts on active model (openai/gpt-4o); Ctrl+S requests pinning it.
        await view.press("s", { ctrl: true });
        expect(onTogglePin).toHaveBeenCalledWith(multiProviderModels[0]);

        // Re-rendering with it pinned moves it into Pinned & recent and keeps cursor on it.
        await view.update({
            pinnedModels: ["openai/gpt-4o", "anthropic/claude-sonnet-4"],
            recentModels: ["openrouter/gpt-4o"],
        });
        expect(view.output()).toContain("› gpt-4o ● ★");
    });

    it("keeps context and pricing quiet on rows without a detail bar or think column and adapts on narrow terminals", async () => {
        updateDynamicModelCatalog({
            anthropic: {
                models: {
                    "claude-sonnet-4": {
                        reasoning: true,
                        reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }],
                        limit: { context: 200_000 },
                        cost: { input: 3, output: 15 },
                    },
                },
            },
        });

        const models: Model[] = [
            m("claude-sonnet-4", "anthropic", "Anthropic", "Claude Sonnet 4"),
            m("qwen3:32b", "ollama", "Ollama"),
        ];

        const wide = await mountSelector({ models, terminalWidth: 100 });
        const wideText = wide.output();
        expect(wideText).toContain("200k");
        expect(wideText).toContain("$3/$15");
        expect(wideText).toContain("local");
        expect(wideText).not.toContain("think");
        expect(wideText).not.toContain("200k ctx");
        expect(wideText).not.toContain("Anthropic / claude-sonnet-4");

        const narrow = await mountSelector({ models, terminalWidth: 44 });
        const narrowText = narrow.output();
        expect(narrowText).toContain("Claude Sonnet 4");
        expect(narrowText).not.toContain("$3/$15");
    });

    it("hides provider scope and group headers when only a single provider is present", async () => {
        const view = await mountSelector({
            models: [m("llama3.2", "ollama", "Ollama"), m("qwen3:4b", "ollama", "Ollama")],
            activeProvider: "ollama",
            activeModel: "qwen3:4b",
        });
        const text = view.output();
        expect(text).not.toContain("Tab:");
        expect(text).not.toContain("Tab scope");
        expect(text.split("\n").some((l) => l.trim() === "Ollama")).toBe(false);
        expect(text).toContain("› qwen3:4b ●");
        expect(text).not.toContain("Ollama");
    });

    it("preserves single-provider rendering without provider chrome when provider metadata is omitted", async () => {
        const view = await mountSelector({ models: [m("llama3.2"), m("qwen3:4b")] });
        const text = view.output();
        expect(text).toContain("› llama3.2");
        expect(text).not.toContain("Tab:");
        expect(text).not.toContain("●");
    });

    it("preserves active provider scope and highlighted model across live updates when earlier providers arrive", async () => {
        const initialModels = [m("m-b1", "p-b", "Beta"), m("m-c1", "p-c", "Gamma"), m("m-c2", "p-c", "Gamma")];
        const view = await mountSelector({ models: initialModels, terminalWidth: 30 });
        await view.pressKey({ tab: true }, 2);
        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("Tab: Gamma");
        expect(view.output()).toContain("› m-c2");

        const updatedModels = [m("m-a1", "p-a", "Alpha"), ...initialModels];
        await view.update({ models: updatedModels });
        expect(view.output()).toContain("Tab: Gamma");
        expect(view.output()).toContain("› m-c2");

        await view.pressKey({ tab: true });
        expect(view.output()).toContain("Tab: All");
        await view.pressKey({ downArrow: true });
        expect(view.output()).toContain("› m-b1");

        await view.update({ models: [m("m-a0", "p-a", "Alpha"), ...updatedModels] });
        expect(view.output()).toContain("› m-b1");
    });

    it("focuses a late-arriving active model if the user has not interacted yet", async () => {
        const initial: Model[] = [{ name: "first", provider: "p1", providerDisplayName: "One" }];
        const view = await mountSelector({ models: initial, activeProvider: "p2", activeModel: "target" });
        expect(view.output()).toContain("› first");

        await view.update({
            models: [...initial, { name: "other", provider: "p2", providerDisplayName: "Two" }, { name: "target", provider: "p2", providerDisplayName: "Two" }],
        });
        expect(view.output()).toContain("› target ●");
    });

    it("keeps the highlighted search hit pinned when an earlier provider arrives mid-search", async () => {
        const initial: Model[] = [
            m("gpt-4o", "openrouter", "OpenRouter"),
            m("claude-sonnet-4", "anthropic", "Anthropic"),
        ];
        const view = await mountSelector({ models: initial, isRefreshing: true });
        await view.type("gpt");
        expect(view.output()).toContain("› gpt-4o");

        await view.update({
            models: [m("gpt-4o-mini", "openai", "OpenAI"), ...initial],
            isRefreshing: false,
        });
        const lines = view.output().split("\n");
        expect(lines.find((l) => l.includes("› gpt-4o") && l.includes("OpenRouter"))).toBeDefined();
        expect(lines.find((l) => l.includes("  gpt-4o-mini") && l.includes("OpenAI"))).toBeDefined();

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenCalledWith(initial[0]);
    });

    it("displays (refreshing…) when isRefreshing is true, refreshes on Ctrl+R only when idle, and treats bare 'r' as search input", async () => {
        const onRefresh = vi.fn();
        const view = await mountSelector({ models: multiProviderModels, isRefreshing: true, onRefresh });
        expect(view.output()).toContain("Select model (refreshing…)");
        expect(view.output()).toContain("Ctrl+R refresh");

        await view.press("r", { ctrl: true });
        expect(onRefresh).not.toHaveBeenCalled();

        await view.update({ isRefreshing: false });
        expect(view.output()).not.toContain("(refreshing…)");
        await view.press("r", { ctrl: true });
        expect(onRefresh).toHaveBeenCalledTimes(1);

        // Bare 'r' filters immediately instead of triggering refresh.
        await view.press("r");
        expect(onRefresh).toHaveBeenCalledTimes(1);
        expect(view.output()).toContain("/ r█");
        expect(view.output()).toContain("2/3");
        expect(view.output()).toContain("OpenRouter");
    });

    it("shows 'local' for Ollama models even when the dynamic catalog has cloud pricing for matching model names", async () => {
        updateDynamicModelCatalog({
            groq: {
                models: {
                    "qwen3-32b": {
                        limit: { context: 131_072 },
                        cost: { input: 0.29, output: 0.59 },
                    },
                },
            },
            deepseek: {
                models: {
                    "deepseek-r1": {
                        limit: { context: 128_000 },
                        cost: { input: 0.55, output: 2.19 },
                    },
                },
            },
        });

        const view = await mountSelector({
            models: [
                m("qwen3:32b", "ollama", "Ollama"),
                m("deepseek-r1", "ollama", "Ollama"),
                m("deepseek-r1", "deepseek", "DeepSeek"),
            ],
            terminalWidth: 100,
        });

        const lines = view.output().split("\n");
        const ollamaQwen = lines.find((l) => l.includes("qwen3:32b")) ?? "";
        const deepseekRows = lines.filter((l) => l.includes("deepseek-r1"));
        expect(ollamaQwen).toContain("local");
        expect(ollamaQwen).not.toContain("$0.29/$0.59");
        expect(deepseekRows).toHaveLength(2);
        expect(deepseekRows[0]).toContain("local");
        expect(deepseekRows[0]).not.toContain("$0.55/$2.19");
        expect(deepseekRows[1]).toContain("$0.55/$2.19");
    });

    it("scopes @provider tokens to provider metadata so aggregator models do not leak into or outrank direct providers", async () => {
        const models: Model[] = [
            m("anthropic/claude-sonnet-4", "openrouter", "OpenRouter"),
            m("claude-sonnet-4", "anthropic", "Anthropic", "Claude Sonnet 4"),
        ];
        const view = await mountSelector({ models });

        await view.type("@anthropic sonnet");
        const anthropicText = view.output();
        expect(anthropicText).toContain("1/2");
        expect(anthropicText).toContain("› Claude Sonnet 4");
        expect(anthropicText).not.toContain("anthropic/claude-sonnet-4");

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenLastCalledWith(models[1]);

        await view.pressKey({ escape: true });
        await view.type("@openrouter anthropic sonnet");
        const openRouterText = view.output();
        expect(openRouterText).toContain("1/2");
        expect(openRouterText).toContain("› anthropic/claude-sonnet-4");
        expect(openRouterText).toContain("OpenRouter");

        await view.pressKey({ return: true });
        expect(view.onSelect).toHaveBeenLastCalledWith(models[0]);
    });
});
