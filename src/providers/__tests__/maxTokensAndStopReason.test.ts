import { describe, it, expect, vi, beforeEach } from "vitest";

const mockOpenAICreate = vi.hoisted(() => vi.fn());
const mockOpenAIRetrieve = vi.hoisted(() => vi.fn());
const mockOllamaChat = vi.hoisted(() => vi.fn());
const mockOllamaShow = vi.hoisted(() => vi.fn());

vi.mock("openai", () => {
    class MockOpenAI {
        models = {
            retrieve: mockOpenAIRetrieve,
            list: vi.fn(),
        };
        chat = {
            completions: {
                create: mockOpenAICreate,
            },
        };
    }
    return { default: MockOpenAI, OpenAI: MockOpenAI };
});

vi.mock("ollama", () => {
    class MockOllama {
        chat = mockOllamaChat;
        show = mockOllamaShow;
        list = vi.fn();
    }
    return { Ollama: MockOllama };
});

import { OpenAIProvider, buildChatParams as buildOpenAIChatParams } from "../openai.js";
import { OllamaProvider, DEFAULT_OLLAMA_FALLBACK_MAX_TOKENS } from "../ollama.js";
import { normalizeStopReason, isLengthStopReason } from "../stopReason.js";
import { clearDynamicModelCatalog, updateDynamicModelCatalog } from "../../helpers/models.js";
import type { ChatMessage } from "../types.js";

const SAMPLE_MESSAGES: ChatMessage[] = [{ role: "user", content: "Hello" }];

describe("stopReason normalization", () => {
    it("normalizes stop and length truncation reasons consistently across providers", () => {
        expect(normalizeStopReason("stop")).toBe("end_turn");
        expect(normalizeStopReason("STOP")).toBe("end_turn");
        expect(normalizeStopReason("end_turn")).toBe("end_turn");
        expect(normalizeStopReason("length")).toBe("max_tokens");
        expect(normalizeStopReason("LENGTH")).toBe("max_tokens");
        expect(normalizeStopReason("max_tokens")).toBe("max_tokens");
        expect(normalizeStopReason("MAX_TOKENS")).toBe("max_tokens");
        expect(normalizeStopReason("max_output_tokens")).toBe("max_tokens");
        expect(normalizeStopReason("tool_calls")).toBe("tool_calls");
        expect(normalizeStopReason("tool_use")).toBe("tool_use");
    });

    it("detects length truncation stop reasons regardless of provider casing", () => {
        expect(isLengthStopReason("length")).toBe(true);
        expect(isLengthStopReason("LENGTH")).toBe(true);
        expect(isLengthStopReason("max_tokens")).toBe(true);
        expect(isLengthStopReason("MAX_TOKENS")).toBe(true);
        expect(isLengthStopReason("max_output_tokens")).toBe(true);
        expect(isLengthStopReason("end_turn")).toBe(false);
        expect(isLengthStopReason("stop")).toBe(false);
        expect(isLengthStopReason("tool_calls")).toBe(false);
        expect(isLengthStopReason(undefined)).toBe(false);
        expect(isLengthStopReason("")).toBe(false);
    });
});

describe("provider maxTokens parameter mapping and stopReason normalization", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearDynamicModelCatalog();
    });

    describe("OpenAIProvider", () => {
        it("maps model-derived maxTokens to max_completion_tokens vs max_tokens and omits for unknown models", () => {
            updateDynamicModelCatalog({
                openai: {
                    models: {
                        "gpt-4o": { limit: { context: 128000, output: 16384 } },
                        "gpt-5.1": { reasoning: true, limit: { context: 400000, output: 128000 } },
                        "gpt-3.5-turbo": { limit: { context: 16385, output: 4096 } },
                    },
                },
                deepinfra: {
                    models: {
                        "Qwen/Qwen4-35B-A3B": { reasoning: true, limit: { context: 262144, output: 65536 } },
                    },
                },
            });

            const gpt4o = buildOpenAIChatParams({ model: "gpt-4o", messages: SAMPLE_MESSAGES }, "https://api.openai.com/v1", "openai");
            expect(gpt4o.max_completion_tokens).toBe(16384);
            expect(gpt4o.max_tokens).toBeUndefined();

            const gpt51 = buildOpenAIChatParams({ model: "gpt-5.1", messages: SAMPLE_MESSAGES }, "https://api.openai.com/v1", "openai");
            expect(gpt51.max_completion_tokens).toBe(65536);
            expect(gpt51.max_tokens).toBeUndefined();

            const legacy = buildOpenAIChatParams({ model: "gpt-3.5-turbo", messages: SAMPLE_MESSAGES }, "https://api.openai.com/v1", "openai");
            expect(legacy.max_tokens).toBe(4096);
            expect(legacy.max_completion_tokens).toBeUndefined();

            const qwen = buildOpenAIChatParams(
                { model: "Qwen/Qwen4-35B-A3B", messages: SAMPLE_MESSAGES },
                "https://api.deepinfra.com/v1/openai",
                "deepinfra"
            );
            expect(qwen.max_tokens).toBe(65536);
            expect(qwen.max_completion_tokens).toBeUndefined();

            const unknown = buildOpenAIChatParams(
                { model: "my-unknown-local-model", messages: SAMPLE_MESSAGES },
                "http://localhost:8000/v1",
                "custom"
            );
            expect(unknown.max_tokens).toBeUndefined();
            expect(unknown.max_completion_tokens).toBeUndefined();
        });

        it("honors explicit maxTokens over providerConfig.maxTokens and model default", async () => {
            mockOpenAICreate.mockImplementationOnce(async () => (async function* () {
                yield { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] };
            })());
            mockOpenAICreate.mockImplementationOnce(async () => (async function* () {
                yield { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] };
            })());

            const provider = new OpenAIProvider();
            for await (const _ of provider.chat({
                model: "unknown-model",
                messages: SAMPLE_MESSAGES,
                config: { apiKey: "sk-test", maxTokens: 24000 },
            })) {
                // drain
            }
            expect(mockOpenAICreate.mock.calls[0]?.[0]?.max_tokens).toBe(24000);

            for await (const _ of provider.chat({
                model: "gpt-5.1",
                messages: SAMPLE_MESSAGES,
                maxTokens: 100000,
                config: { apiKey: "sk-test", maxTokens: 24000 },
            })) {
                // drain
            }
            expect(mockOpenAICreate.mock.calls[1]?.[0]?.max_completion_tokens).toBe(100000);
        });

        it("extracts maxOutputTokens in getModelInfo from provider API response or catalog fallback", async () => {
            const provider = new OpenAIProvider();
            mockOpenAIRetrieve.mockResolvedValueOnce({
                id: "custom/openrouter-model",
                context_length: 131072,
                top_provider: { max_completion_tokens: 32768 },
            });

            const fromProvider = await provider.getModelInfo("custom/openrouter-model", { apiKey: "sk-test" });
            expect(fromProvider.maxOutputTokens).toBe(32768);
            expect(fromProvider.maxOutputTokensSource).toBe("provider");

            mockOpenAIRetrieve.mockResolvedValueOnce({ id: "gpt-5.1" });
            const fromCatalog = await provider.getModelInfo("gpt-5.1", { apiKey: "sk-test" });
            expect(fromCatalog.maxOutputTokens).toBe(128000);
            expect(fromCatalog.maxOutputTokensSource).toBe("catalog");

            updateDynamicModelCatalog({
                anthropic: {
                    models: {
                        "claude-sonnet-4-5": { reasoning: true, limit: { context: 1000000, output: 64000 } },
                    },
                },
                "snowflake-cortex": {
                    models: {
                        "claude-sonnet-4-5": { reasoning: true, limit: { context: 200000, output: 16384 } },
                    },
                },
            });
            const scopedProvider = new OpenAIProvider();
            scopedProvider.name = "snowflake-cortex";
            mockOpenAIRetrieve.mockResolvedValueOnce({ id: "claude-sonnet-4-5" });
            const fromScopedCatalog = await scopedProvider.getModelInfo("claude-sonnet-4-5", { apiKey: "sk-test" });
            expect(fromScopedCatalog.maxOutputTokens).toBe(16384);
            expect(fromScopedCatalog.maxOutputTokensSource).toBe("catalog");
        });

        it("normalizes finish_reason 'length' to 'max_tokens' and ignores empty finish_reason", async () => {
            mockOpenAICreate.mockResolvedValueOnce((async function* () {
                yield { choices: [{ delta: { reasoning_content: "thinking..." }, finish_reason: "" }] };
                yield { choices: [{ delta: {}, finish_reason: "length" }] };
            })());

            const provider = new OpenAIProvider();
            const chunks = [];
            for await (const chunk of provider.chat({
                model: "deepseek-reasoner",
                messages: SAMPLE_MESSAGES,
                config: { apiKey: "sk-test" },
            })) {
                chunks.push(chunk);
            }

            expect(chunks.find((c) => c.stopReason !== undefined)?.stopReason).toBe("max_tokens");
        });
    });

    describe("OllamaProvider", () => {
        it("maps catalog/override maxTokens to num_predict, keeps 16384 fallback when unknown, and normalizes 'length'", async () => {
            updateDynamicModelCatalog({
                ollama: {
                    models: {
                        "qwen3:32b": { reasoning: true, limit: { context: 131072, output: 32768 } },
                    },
                },
            });

            mockOllamaShow.mockResolvedValue({ model_info: { "llama.context_length": 65536 } });
            mockOllamaChat.mockImplementation(async () => (async function* () {
                yield { message: { thinking: "still reasoning" }, done: false };
                yield { message: { content: "" }, done: true, done_reason: "length" };
            })());

            const provider = new OllamaProvider();

            // Catalog model -> 32768
            const chunks1 = [];
            for await (const c of provider.chat({ model: "qwen3:32b", messages: SAMPLE_MESSAGES })) {
                chunks1.push(c);
            }
            expect(mockOllamaChat.mock.calls[0]?.[0]?.options?.num_predict).toBe(32768);
            expect(chunks1.find((c) => c.stopReason !== undefined)?.stopReason).toBe("max_tokens");

            // Unknown local model -> safe 16384 fallback
            for await (const _ of provider.chat({ model: "my-local-model:latest", messages: SAMPLE_MESSAGES })) {
                // drain
            }
            expect(mockOllamaChat.mock.calls[1]?.[0]?.options?.num_predict).toBe(DEFAULT_OLLAMA_FALLBACK_MAX_TOKENS);

            // Explicit override wins over catalog & config
            for await (const _ of provider.chat({
                model: "qwen3:32b",
                messages: SAMPLE_MESSAGES,
                maxTokens: 48000,
                config: { maxTokens: 20000 },
            })) {
                // drain
            }
            expect(mockOllamaChat.mock.calls[2]?.[0]?.options?.num_predict).toBe(48000);

            // Provider-specific ollama catalog entry wins over canonical provider's larger limit
            updateDynamicModelCatalog({
                openai: {
                    models: {
                        "shared-model": { limit: { context: 128000, output: 65536 } },
                    },
                },
                ollama: {
                    models: {
                        "shared-model": { limit: { context: 128000, output: 8192 } },
                    },
                },
            });
            const scopedInfo = await provider.getModelInfo("shared-model");
            expect(scopedInfo.maxOutputTokens).toBe(8192);
            expect(scopedInfo.maxOutputTokensSource).toBe("catalog");
            for await (const _ of provider.chat({ model: "shared-model", messages: SAMPLE_MESSAGES })) {
                // drain
            }
            expect(mockOllamaChat.mock.calls[3]?.[0]?.options?.num_predict).toBe(8192);
        });
    });
});
