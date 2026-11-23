import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    noul,
    choice,
    score,
    normalizeSystemOneEndpoint,
    resolveSystemOneConfig,
    withSystemOneProviderAndModel,
    normalizeSystemOneAnswer,
    querySystemOne,
    DEFAULT_SYSTEM_ONE_ENDPOINT,
} from "../systemOne.js";
import type { AppConfig } from "../../config.js";

describe("systemOne helper", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        delete process.env.SYSTEM_ONE_MODEL;
        delete process.env.SYSTEM_ONE_THRESHOLD;
        delete process.env.SYSTEM_ONE_LOW_THRESHOLD;
        delete process.env.SYSTEM_ONE_HIGH_THRESHOLD;
        delete process.env.OPENAI_API_KEY;
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        vi.restoreAllMocks();
    });

    describe("normalizeSystemOneEndpoint", () => {
        it("returns default OpenRouter endpoint when empty", () => {
            expect(normalizeSystemOneEndpoint()).toBe(DEFAULT_SYSTEM_ONE_ENDPOINT);
            expect(normalizeSystemOneEndpoint("   ")).toBe(DEFAULT_SYSTEM_ONE_ENDPOINT);
        });

        it("preserves URLs already ending in /systemone or /decisions", () => {
            expect(normalizeSystemOneEndpoint("https://openrouter.ai/api/v1/systemone")).toBe(
                "https://openrouter.ai/api/v1/systemone"
            );
            expect(normalizeSystemOneEndpoint("https://api.deepinfra.com/v1/decisions/")).toBe(
                "https://api.deepinfra.com/v1/decisions"
            );
        });

        it("appends /systemone to /v1 base URLs and /v1/systemone to root domains", () => {
            expect(normalizeSystemOneEndpoint("https://openrouter.ai/api/v1")).toBe(
                "https://openrouter.ai/api/v1/systemone"
            );
            expect(normalizeSystemOneEndpoint("https://api.typesafe.ai")).toBe(
                "https://api.typesafe.ai/v1/systemone"
            );
        });

        it("normalizes Vercel AI Gateway /v1 URLs to /typesafe/v1/systemone", () => {
            expect(normalizeSystemOneEndpoint("https://ai-gateway.vercel.sh/v1")).toBe(
                "https://ai-gateway.vercel.sh/typesafe/v1/systemone"
            );
            expect(normalizeSystemOneEndpoint("https://ai-gateway.vercel.sh")).toBe(
                "https://ai-gateway.vercel.sh/typesafe/v1/systemone"
            );
            expect(normalizeSystemOneEndpoint("https://ai-gateway.vercel.sh/v1/decisions")).toBe(
                "https://ai-gateway.vercel.sh/v1/decisions"
            );
        });
    });

    describe("resolveSystemOneConfig", () => {
        it("returns null when no System One model is configured", () => {
            const cfg: AppConfig = {
                activeProvider: "ollama",
                model: "qwen3:4b",
                providers: { ollama: {} },
            };
            expect(resolveSystemOneConfig(cfg)).toBeNull();
        });

        it("resolves from AppConfig.settings.systemOne and falls back to OpenRouter provider apiKey", () => {
            const cfg: AppConfig = {
                activeProvider: "openrouter",
                model: "anthropic/claude-sonnet-4",
                providers: {
                    openrouter: {
                        apiKey: "or-key-123",
                        baseUrl: "https://openrouter.ai/api/v1",
                    },
                },
                settings: {
                    systemOne: {
                        model: "typesafe/jev-1.13",
                        threshold: 0.65,
                    },
                },
            };

            const resolved = resolveSystemOneConfig(cfg);
            expect(resolved).toEqual({
                model: "typesafe/jev-1.13",
                baseUrl: DEFAULT_SYSTEM_ONE_ENDPOINT,
                apiKey: "or-key-123",
                threshold: 0.65,
            });
        });

        it("resolves provider::model from SYSTEM_ONE_MODEL env var using configured provider", () => {
            process.env.SYSTEM_ONE_MODEL = "vercel::baseten/elephant-1";

            const cfg: AppConfig = {
                activeProvider: "anthropic",
                model: "claude-sonnet-4",
                providers: {
                    vercel: {
                        apiKey: "vg-cfg-key",
                        baseUrl: "https://ai-gateway.vercel.sh/v1",
                    },
                },
            };

            expect(resolveSystemOneConfig(cfg)).toEqual({
                provider: "vercel",
                model: "baseten/elephant-1",
                baseUrl: "https://ai-gateway.vercel.sh/typesafe/v1/systemone",
                apiKey: "vg-cfg-key",
                threshold: 0.3,
            });
        });

        it("resolves optional lowThreshold and highThreshold from config or environment variables", () => {
            process.env.SYSTEM_ONE_MODEL = "clef-flash";
            process.env.SYSTEM_ONE_LOW_THRESHOLD = "0.12";
            process.env.SYSTEM_ONE_HIGH_THRESHOLD = "0.55";

            expect(resolveSystemOneConfig(null)).toEqual({
                model: "clef-flash",
                baseUrl: DEFAULT_SYSTEM_ONE_ENDPOINT,
                apiKey: undefined,
                threshold: 0.3,
                lowThreshold: 0.12,
                highThreshold: 0.55,
            });
        });

        it("never leaks unrelated provider keys or env vars when provider apiKey is missing", () => {
            process.env.OPENAI_API_KEY = "sk-openai-secret";
            process.env.AI_GATEWAY_API_KEY = "vg-env-secret";
            const cfg: AppConfig = {
                activeProvider: "anthropic",
                model: "claude-sonnet-4",
                providers: {
                    anthropic: { apiKey: "sk-ant-secret" },
                    openai: { apiKey: "sk-openai-cfg" },
                    vercel: {},
                },
                settings: {
                    systemOne: {
                        provider: "vercel",
                        model: "baseten/elephant-1",
                    },
                },
            };

            const resolved = resolveSystemOneConfig(cfg);
            expect(resolved?.baseUrl).toBe("https://ai-gateway.vercel.sh/typesafe/v1/systemone");
            expect(resolved?.apiKey).toBeUndefined();
        });

        it("resolves Ollama baseUrl when systemOne.provider is ollama without an apiKey", () => {
            process.env.OPENAI_API_KEY = "sk-openai-secret";
            const cfg: AppConfig = {
                activeProvider: "openai",
                model: "gpt-4o",
                providers: {
                    openai: { apiKey: "sk-openai-cfg" },
                    ollama: { baseUrl: "http://127.0.0.1:11434" },
                },
                settings: {
                    systemOne: {
                        provider: "ollama",
                        model: "clef-flash",
                    },
                },
            };

            expect(resolveSystemOneConfig(cfg)).toEqual({
                provider: "ollama",
                model: "clef-flash",
                baseUrl: "http://127.0.0.1:11434/v1/systemone",
                apiKey: undefined,
                threshold: 0.3,
            });
        });
    });

    describe("withSystemOneProviderAndModel", () => {
        it("sets and clears provider/model, strips legacy baseUrl/apiKey, and preserves thresholds", () => {
            const cfg: AppConfig = {
                activeProvider: "kiro",
                model: "m",
                providers: {},
                settings: {
                    systemOne: {
                        provider: "ollama",
                        model: "clef-flash",
                        baseUrl: "http://localhost:11434",
                        apiKey: "stale-key",
                        threshold: 0.4,
                    } as any,
                },
            };

            const updated = withSystemOneProviderAndModel(cfg, "openrouter", "respan/span-01-lite:free");
            expect(updated.settings?.systemOne).toEqual({
                provider: "openrouter",
                model: "respan/span-01-lite:free",
                threshold: 0.4,
            });

            const cleared = withSystemOneProviderAndModel(cfg, undefined, undefined);
            expect(cleared.settings?.systemOne).toEqual({
                threshold: 0.4,
            });

            const emptyCfg: AppConfig = {
                activeProvider: "kiro",
                model: "m",
                providers: {},
                settings: {
                    systemOne: {
                        provider: "openrouter",
                        model: "respan/span-01-lite:free",
                    },
                },
            };
            expect(withSystemOneProviderAndModel(emptyCfg, undefined, undefined).settings?.systemOne).toBeUndefined();
        });
    });

    describe("normalizeSystemOneAnswer", () => {
        it("normalizes OpenRouter/TypeSafe noul and choice answers", () => {
            const qNoul = noul({ instructions: "Is it risky?" });
            const ansNoul = normalizeSystemOneAnswer(qNoul, {
                type: "noul",
                noul: 0.87,
            });
            expect(ansNoul).toEqual({ type: "noul", noul: 0.87 });

            const qChoice = choice({
                instructions: "Category?",
                criteria: { safe: "Safe", risky: "Risky" },
            });
            const ansChoice = normalizeSystemOneAnswer(qChoice, {
                type: "choice",
                choice: "risky",
                probabilities: { safe: 0.1, risky: 0.9 },
            });
            expect(ansChoice).toEqual({
                type: "choice",
                choice: "risky",
                probabilities: { safe: 0.1, risky: 0.9 },
            });
        });

        it("normalizes Cloudflare Clef format (noul field & scores map without explicit choice field)", () => {
            const qNoul = noul({ instructions: "Is it risky?" });
            expect(normalizeSystemOneAnswer(qNoul, { type: "noul", noul: 0.12 })).toEqual({
                type: "noul",
                noul: 0.12,
            });

            const qChoice = choice({
                instructions: "Category?",
                criteria: { a: "Option A", b: "Option B" },
            });
            expect(
                normalizeSystemOneAnswer(qChoice, {
                    type: "choice",
                    scores: { a: 0.25, b: 0.75 },
                })
            ).toEqual({
                type: "choice",
                choice: "b",
                probabilities: { a: 0.25, b: 0.75 },
            });
        });

        it("returns empty choice when all probabilities are zero or choice is an unknown key", () => {
            const qChoice = choice({
                instructions: "Category?",
                criteria: { safe_local: "Safe", destructive: "Risky" },
            });
            expect(
                normalizeSystemOneAnswer(qChoice, {
                    type: "choice",
                    probabilities: { safe_local: 0, destructive: 0 },
                })
            ).toEqual({
                type: "choice",
                choice: "",
                probabilities: { safe_local: 0, destructive: 0 },
            });

            expect(
                normalizeSystemOneAnswer(qChoice, {
                    type: "choice",
                    choice: "unknown_hallucinated_category",
                    probabilities: { safe_local: 0, destructive: 0 },
                })
            ).toEqual({
                type: "choice",
                choice: "",
                probabilities: { safe_local: 0, destructive: 0 },
            });
        });

        it("normalizes score answers", () => {
            const qScore = score({
                instructions: "Severity",
                criteria: ["Low", "Medium", "High"],
            });
            expect(
                normalizeSystemOneAnswer(qScore, {
                    type: "score",
                    score: 2,
                    confidence: 0.91,
                })
            ).toEqual({
                type: "score",
                score: 2,
                confidence: 0.91,
            });
        });
    });

    describe("querySystemOne", () => {
        it("sends typed payload and parses response", async () => {
            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({
                    model: "typesafe/jev-1.13",
                    answers: {
                        is_risky: { type: "noul", noul: 0.04 },
                        category: {
                            type: "choice",
                            choice: "safe_local",
                            probabilities: { safe_local: 0.96, destructive: 0.04 },
                        },
                    },
                    usage: { input_tokens: 30, output_tokens: 0 },
                }),
            });
            vi.stubGlobal("fetch", fetchMock);

            const res = await querySystemOne({
                model: "typesafe/jev-1.13",
                apiKey: "test-key",
                state: { command: "npm test" },
                questions: {
                    is_risky: noul({ instructions: "Is it risky?" }),
                    category: choice({
                        instructions: "Category",
                        criteria: {
                            safe_local: "Safe",
                            destructive: "Destructive",
                        },
                    }),
                },
            });

            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [url, init] = fetchMock.mock.calls[0]!;
            expect(url).toBe(DEFAULT_SYSTEM_ONE_ENDPOINT);
            expect(init.method).toBe("POST");
            expect(init.headers["Authorization"]).toBe("Bearer test-key");

            expect(res.answers.is_risky.noul).toBe(0.04);
            expect(res.answers.category.choice).toBe("safe_local");
        });

        it("throws on non-2xx HTTP status", async () => {
            vi.stubGlobal(
                "fetch",
                vi.fn().mockResolvedValue({
                    ok: false,
                    status: 401,
                    statusText: "Unauthorized",
                    text: async () => "Invalid API Key",
                })
            );

            await expect(
                querySystemOne({
                    model: "typesafe/jev-1.13",
                    state: "test",
                    questions: {
                        flag: noul({ instructions: "check" }),
                    },
                })
            ).rejects.toThrow(/System One HTTP 401: Invalid API Key/);
        });

        it("automatically serializes state and decomposes choice questions into noul questions for Respan models", async () => {
            const fetchMock = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({
                    model: "respan/span-01-lite-20260925",
                    answers: {
                        is_risky: { type: "noul", noul: 0.02 },
                        __choice_category__safe_local: { type: "noul", noul: 0.94 },
                        __choice_category__destructive: { type: "noul", noul: 0.03 },
                    },
                }),
            });
            vi.stubGlobal("fetch", fetchMock);

            const res = await querySystemOne({
                model: "respan/span-01-lite",
                apiKey: "or-key",
                state: { command: "git status" },
                questions: {
                    is_risky: noul({ instructions: "Is it risky?" }),
                    category: choice({
                        instructions: "Classify command",
                        criteria: {
                            safe_local: "Safe local op",
                            destructive: "Destructive op",
                        },
                    }),
                },
            });

            expect(fetchMock).toHaveBeenCalledTimes(1);
            const [, init] = fetchMock.mock.calls[0]!;
            const parsedBody = JSON.parse(init.body);
            expect(typeof parsedBody.state).toBe("string");
            expect(parsedBody.questions.__choice_category__safe_local.type).toBe("noul");
            expect(parsedBody.questions.__choice_category__destructive.type).toBe("noul");
            expect(parsedBody.questions.category).toBeUndefined();

            expect(res.answers.is_risky.noul).toBe(0.02);
            expect(res.answers.category.choice).toBe("safe_local");
            expect(res.answers.category.probabilities).toEqual({
                safe_local: 0.94,
                destructive: 0.03,
            });
        });

    });
});
