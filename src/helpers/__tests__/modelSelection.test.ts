import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../config.js";
import type { AIProvider, ModelInfo } from "../../providers/types.js";
import { getProvider, registerProvider, unregisterProvider } from "../../providers/registry.js";
import { clearDynamicProviderRegistry } from "../providerRegistry.js";
import {
    DEFAULT_PRELOAD_CONCURRENCY,
    MODEL_CACHE_TTL_MS,
    areModelListsEqual,
    fetchModelsForAllProviders,
    fetchModelsForProvider,
    formatProviderFailuresNotice,
    getConfiguredProviderEntries,
    invalidateProviderModelsCache,
    preloadModelsForAllProviders,
    recordRecentModel,
    toModelPreferenceKey,
    togglePinnedModel,
} from "../modelSelection.js";

const cfg = (activeProvider: string, providers: AppConfig["providers"] = {}, model = "m"): AppConfig => ({
    activeProvider,
    model,
    providers,
});

const models = (...names: string[]): ModelInfo[] => names.map((name) => ({ name, displayName: name }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeMockProvider(
    name: string,
    displayName: string,
    options: { configured?: boolean; models?: ModelInfo[]; listImpl?: AIProvider["listModels"] } = {},
): AIProvider {
    return {
        name,
        displayName,
        isConfigured: () => options.configured ?? true,
        listModels: options.listImpl ?? (async () => options.models ?? []),
        async *chat() {},
    };
}

describe("helpers/modelSelection", () => {
    const registered: string[] = [];
    const savedEnv: Record<string, string | undefined> = {};
    const ENV_KEYS = [
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "OPENAI_CUSTOM_MODELS",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OLLAMA_HOST",
        "OLLAMA_BASE_URL",
    ];

    const addTestProvider = (provider: AIProvider) => {
        registerProvider(provider.name, provider);
        registered.push(provider.name);
    };

    beforeEach(() => {
        clearDynamicProviderRegistry();
        invalidateProviderModelsCache();
        for (const key of ENV_KEYS) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        for (const name of registered.splice(0)) unregisterProvider(name);
        for (const key of ENV_KEYS) {
            if (savedEnv[key] === undefined) delete process.env[key];
            else process.env[key] = savedEnv[key];
        }
        clearDynamicProviderRegistry();
        invalidateProviderModelsCache();
    });

    describe("getConfiguredProviderEntries", () => {
        it("returns only user-defined providers in config.providers plus activeProvider, excluding unconfigured built-ins", () => {
            process.env.ANTHROPIC_API_KEY = "sk-ant-env";
            process.env.GEMINI_API_KEY = "gem-env";
            addTestProvider(makeMockProvider("openrouter", "OpenRouter"));
            const entries = getConfiguredProviderEntries(
                cfg("openrouter", { openrouter: { apiKey: "sk-or-123" }, ollama: {} }, "openai/gpt-4o"),
            );
            expect(entries.map((e) => e.name)).toEqual(["openrouter", "ollama"]);
        });

        it("places activeProvider first and sorts remaining providers alphabetically by displayName", () => {
            addTestProvider(makeMockProvider("zeta", "Zeta Cloud"));
            addTestProvider(makeMockProvider("alpha", "Alpha AI"));
            addTestProvider(makeMockProvider("mid", "Middle Labs"));
            const entries = getConfiguredProviderEntries(
                cfg("zeta", { mid: { apiKey: "m-key" }, alpha: { apiKey: "a-key" }, zeta: { apiKey: "z-key" } }, "z-1"),
            );
            expect(entries.map((e) => e.name)).toEqual(["zeta", "alpha", "mid"]);
        });

        it("includes openai when explicitly configured in config.providers", () => {
            const entries = getConfiguredProviderEntries(
                cfg("ollama", { ollama: {}, openai: { apiKey: "sk-openai" } }, "llama3.2"),
            );
            expect(entries.map((e) => e.name)).toEqual(["ollama", "openai"]);
        });

        it("includes local keyless OpenAI-compatible providers with baseUrl or customModels", () => {
            addTestProvider(makeMockProvider("local-vllm", "Local vLLM", { configured: false }));
            addTestProvider(makeMockProvider("custom-list", "Custom List", { configured: false }));
            const entries = getConfiguredProviderEntries(
                cfg("local-vllm", {
                    "local-vllm": { baseUrl: "http://localhost:8000/v1" },
                    "custom-list": { customModels: "my-model-1" },
                }),
            );
            expect(entries.map((e) => e.name)).toEqual(["local-vllm", "custom-list"]);
        });

        it("skips non-active entries with empty config when isConfigured returns false and ignores unknown providers", () => {
            const entries = getConfiguredProviderEntries(
                cfg("ollama", { ollama: {}, anthropic: {}, gemini: {}, "deleted-provider": { apiKey: "stale" } }),
            );
            expect(entries.map((e) => e.name)).toEqual(["ollama"]);
        });
    });

    describe("fetchModelsForAllProviders", () => {
        it("aggregates models from all configured providers, stamps provider metadata, and preserves identical IDs across providers", async () => {
            addTestProvider(
                makeMockProvider("openrouter", "OpenRouter", { models: models("gpt-4o", "gpt-4o", "claude-sonnet-4") }),
            );
            vi.spyOn(getProvider("openai"), "listModels").mockResolvedValue(models("gpt-4o", "o3-mini"));

            const result = await fetchModelsForAllProviders(
                cfg("openrouter", { openrouter: { apiKey: "sk-or" }, openai: { apiKey: "sk-openai" } }),
                { purpose: "chat" },
            );
            expect(result.providersQueried).toBe(2);
            expect(result.failures).toEqual([]);
            expect(result.models).toEqual([
                { name: "gpt-4o", displayName: "gpt-4o", provider: "openrouter", providerDisplayName: "OpenRouter" },
                { name: "claude-sonnet-4", displayName: "claude-sonnet-4", provider: "openrouter", providerDisplayName: "OpenRouter" },
                { name: "gpt-4o", displayName: "gpt-4o", provider: "openai", providerDisplayName: "OpenAI" },
                { name: "o3-mini", displayName: "o3-mini", provider: "openai", providerDisplayName: "OpenAI" },
            ]);
        });

        it("returns healthy provider models and isolates failing or timing-out providers into failures", async () => {
            addTestProvider(makeMockProvider("healthy", "Healthy Provider", { models: models("fast-model") }));
            addTestProvider(makeMockProvider("broken", "Broken Provider", {
                listImpl: async () => { throw new Error("Unauthorized (401)"); },
            }));
            addTestProvider(makeMockProvider("slow", "Slow Provider", { listImpl: () => new Promise(() => {}) }));

            const result = await fetchModelsForAllProviders(
                cfg("healthy", { healthy: { apiKey: "k1" }, broken: { apiKey: "k2" }, slow: { apiKey: "k3" } }),
                { purpose: "chat", timeoutMs: 25 },
            );
            expect(result.providersQueried).toBe(3);
            expect(result.models).toEqual([
                { name: "fast-model", displayName: "fast-model", provider: "healthy", providerDisplayName: "Healthy Provider" },
            ]);
            expect(result.failures).toHaveLength(2);
            expect(result.failures.find((f) => f.provider === "broken")?.error).toContain("Unauthorized (401)");
            expect(result.failures.find((f) => f.provider === "slow")?.error).toContain("Timed out");
        });

        it("returns empty models and failure list when all providers fail", async () => {
            addTestProvider(makeMockProvider("broken", "Broken Provider", {
                listImpl: async () => { throw new Error("Connection refused"); },
            }));

            const result = await fetchModelsForAllProviders(
                cfg("broken", { broken: { baseUrl: "http://127.0.0.1:1" } }, ""),
            );
            expect(result).toEqual({
                providersQueried: 1,
                models: [],
                failures: [{ provider: "broken", displayName: "Broken Provider", error: "Connection refused" }],
            });
        });

        it("returns empty result with zero queried providers when none are valid", async () => {
            expect(await fetchModelsForAllProviders(cfg("nonexistent", {}, ""))).toEqual({
                models: [],
                failures: [],
                providersQueried: 0,
            });
        });

        it("serves cached models within the 5-minute TTL and runs SWR background reload after TTL expiry", async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
            expect(MODEL_CACHE_TTL_MS).toBe(5 * 60 * 1000);

            let callCount = 0;
            const listImpl = vi.fn(async () => (++callCount <= 2 ? models("model-a") : models("model-a", "model-b")));
            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl }));
            const config = cfg("alpha", { alpha: { apiKey: "k-alpha" } }, "model-a");

            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["model-a"]);
            expect(listImpl).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(4 * 60 * 1000);
            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["model-a"]);
            expect(listImpl).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(61 * 1000);
            const updates1: Array<{ fromCache: boolean; names: string[] }> = [];
            await fetchModelsForAllProviders(config, {
                onUpdate: (u) => updates1.push({ fromCache: u.fromCache, names: u.models.map((m) => m.name) }),
            });
            expect(listImpl).toHaveBeenCalledTimes(2);
            expect(updates1).toEqual([
                { fromCache: true, names: ["model-a"] },
                { fromCache: false, names: ["model-a"] },
            ]);

            vi.advanceTimersByTime(MODEL_CACHE_TTL_MS + 1000);
            const updates2: Array<{ fromCache: boolean; names: string[] }> = [];
            const fourth = await fetchModelsForAllProviders(config, {
                onUpdate: (u) => updates2.push({ fromCache: u.fromCache, names: u.models.map((m) => m.name) }),
            });
            expect(listImpl).toHaveBeenCalledTimes(3);
            expect(updates2).toEqual([
                { fromCache: true, names: ["model-a"] },
                { fromCache: false, names: ["model-a", "model-b"] },
            ]);
            expect(fourth.models.map((m) => m.name)).toEqual(["model-a", "model-b"]);
        });

        it("warms cache via preloadModelsForAllProviders and deduplicates concurrent in-flight fetches", async () => {
            const gate = deferred<ModelInfo[]>();
            const listImpl = vi.fn(() => gate.promise);
            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl }));
            const config = cfg("alpha", { alpha: { apiKey: "k-alpha" } }, "m1");

            const preloadPromise = preloadModelsForAllProviders(config);
            const fetchPromise = fetchModelsForAllProviders(config);
            await Promise.resolve();
            expect(listImpl).toHaveBeenCalledTimes(1);

            gate.resolve(models("m1"));
            const [preloaded, fetched] = await Promise.all([preloadPromise, fetchPromise]);
            expect(preloaded.models.map((m) => m.name)).toEqual(["m1"]);
            expect(fetched.models.map((m) => m.name)).toEqual(["m1"]);
            expect(listImpl).toHaveBeenCalledTimes(1);
        });

        it("streams fast providers before slow providers finish while preserving canonical order", async () => {
            const slowGate = deferred<ModelInfo[]>();
            addTestProvider(makeMockProvider("slow-active", "Slow Active", { listImpl: () => slowGate.promise }));
            addTestProvider(makeMockProvider("fast-other", "Fast Other", { models: models("fast-1") }));

            const updates: Array<{ pendingProviders: number; models: string[] }> = [];
            const promise = fetchModelsForAllProviders(
                cfg("slow-active", { "slow-active": { apiKey: "k1" }, "fast-other": { apiKey: "k2" } }),
                { onUpdate: (u) => updates.push({ pendingProviders: u.pendingProviders, models: u.models.map((m) => `${m.provider}:${m.name}`) }) },
            );

            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(updates).toEqual([{ pendingProviders: 1, models: ["fast-other:fast-1"] }]);

            slowGate.resolve(models("slow-1"));
            const result = await promise;
            expect(updates).toEqual([
                { pendingProviders: 1, models: ["fast-other:fast-1"] },
                { pendingProviders: 0, models: ["slow-active:slow-1", "fast-other:fast-1"] },
            ]);
            expect(result.models.map((m) => `${m.provider}:${m.name}`)).toEqual(["slow-active:slow-1", "fast-other:fast-1"]);
        });

        it("preserves cached models on refresh failure and does not cache cold failures", async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

            let shouldFail = false;
            let coldAttempts = 0;
            addTestProvider(makeMockProvider("flaky", "Flaky Provider", {
                listImpl: async () => {
                    if (shouldFail) throw new Error("Gateway down");
                    return models("cached-model");
                },
            }));
            addTestProvider(makeMockProvider("cold-broken", "Cold Broken", {
                listImpl: async () => {
                    if (++coldAttempts === 1) throw new Error("Network error");
                    return models("recovered-model");
                },
            }));

            const config = cfg("flaky", { flaky: { apiKey: "k1" }, "cold-broken": { apiKey: "k2" } });
            const first = await fetchModelsForAllProviders(config);
            expect(first.models.map((m) => m.name)).toEqual(["cached-model"]);
            expect(first.failures).toHaveLength(1);

            vi.advanceTimersByTime(MODEL_CACHE_TTL_MS + 1000);
            shouldFail = true;
            const second = await fetchModelsForAllProviders(config);
            expect(second.models.map((m) => `${m.provider}:${m.name}`)).toEqual(["flaky:cached-model", "cold-broken:recovered-model"]);
            expect(second.failures).toEqual([{ provider: "flaky", displayName: "Flaky Provider", error: "Gateway down" }]);
            expect(formatProviderFailuresNotice(second.failures, second.models)).toBe("Refresh failed (using cached): Flaky Provider");
        });

        it("invalidates cache on config fingerprint change, forceRefresh, and invalidateProviderModelsCache generation guard", async () => {
            const staleGate = deferred<ModelInfo[]>();
            let callNum = 0;
            const listImpl = vi.fn(() => (++callNum === 1 ? staleGate.promise : Promise.resolve(models(`fresh-v${callNum}`))));
            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl }));

            const config1 = cfg("alpha", { alpha: { apiKey: "key-1" } });
            const staleFetch = fetchModelsForAllProviders(config1);
            invalidateProviderModelsCache("alpha");

            expect((await fetchModelsForAllProviders(config1)).models.map((m) => m.name)).toEqual(["fresh-v2"]);
            staleGate.resolve(models("stale-v1"));
            await staleFetch;

            expect((await fetchModelsForAllProviders(config1)).models.map((m) => m.name)).toEqual(["fresh-v2"]);
            expect(listImpl).toHaveBeenCalledTimes(2);

            const config2 = cfg("alpha", { alpha: { apiKey: "key-2" } });
            expect((await fetchModelsForAllProviders(config2)).models.map((m) => m.name)).toEqual(["fresh-v3"]);
            expect((await fetchModelsForAllProviders(config2, { forceRefresh: true })).models.map((m) => m.name)).toEqual(["fresh-v4"]);
            expect(listImpl).toHaveBeenCalledTimes(4);
        });

        it("does not allow an older in-flight fetch to overwrite a newer forceRefresh cache entry", async () => {
            const olderGate = deferred<ModelInfo[]>();
            let calls = 0;
            const listImpl = vi.fn(() => (++calls === 1 ? olderGate.promise : Promise.resolve(models("newer-model"))));
            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl }));
            const config = cfg("alpha", { alpha: { apiKey: "k-alpha" } });

            const olderFetch = fetchModelsForAllProviders(config);
            await Promise.resolve();

            const forced = await fetchModelsForAllProviders(config, { forceRefresh: true });
            expect(forced.models.map((m) => m.name)).toEqual(["newer-model"]);

            olderGate.resolve(models("stale-model"));
            await olderFetch;

            const cached = await fetchModelsForAllProviders(config);
            expect(cached.models.map((m) => m.name)).toEqual(["newer-model"]);
            expect(listImpl).toHaveBeenCalledTimes(2);
        });

        it("compares model lists with areModelListsEqual and formats combined failure notices", () => {
            expect(areModelListsEqual(
                [{ name: "a", displayName: "A", provider: "p1", providerDisplayName: "P1" }],
                [{ name: "a", displayName: "A", provider: "p1", providerDisplayName: "P1" }],
            )).toBe(true);
            expect(areModelListsEqual([{ name: "a", provider: "p1" }], [{ name: "b", provider: "p1" }])).toBe(false);

            expect(formatProviderFailuresNotice(
                [{ provider: "p1", displayName: "Provider One", error: "500" }, { provider: "p2", displayName: "Provider Two", error: "401" }],
                [{ name: "m1", provider: "p1" }],
            )).toBe("Some providers failed to load: Provider Two · Refresh failed (using cached): Provider One");
        });

        it("does not cache empty model lists and evicts stale cache when a live refresh returns empty", async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

            let phase = 0;
            const listImpl = vi.fn(async () => (++phase === 2 ? models("pulled-model") : []));
            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl }));
            const config = cfg("alpha", { alpha: { apiKey: "k-alpha" } }, "");

            expect((await fetchModelsForAllProviders(config)).models).toEqual([]);
            expect(listImpl).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(60 * 1000);
            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["pulled-model"]);
            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["pulled-model"]);
            expect(listImpl).toHaveBeenCalledTimes(2);

            expect((await fetchModelsForAllProviders(config, { forceRefresh: true })).models).toEqual([]);
            expect((await fetchModelsForAllProviders(config)).models).toEqual([]);
            expect(listImpl).toHaveBeenCalledTimes(4);
        });

        it("bounds concurrent requests when concurrency is specified, starts activeProvider first, and stops queued providers on abort", async () => {
            expect(DEFAULT_PRELOAD_CONCURRENCY).toBe(4);
            const startOrder: string[] = [];
            let activeInFlight = 0;
            let maxInFlight = 0;
            const resolvers = new Map<string, (list: ModelInfo[]) => void>();

            for (const [name, display] of [["active", "Active"], ["p1", "P1"], ["p2", "P2"], ["p3", "P3"], ["p4", "P4"]] as const) {
                addTestProvider(makeMockProvider(name, display, {
                    listImpl: (_cfg, opts) => {
                        startOrder.push(name);
                        maxInFlight = Math.max(maxInFlight, ++activeInFlight);
                        return new Promise<ModelInfo[]>((resolve, reject) => {
                            resolvers.set(name, (list) => { activeInFlight--; resolve(list); });
                            opts?.signal?.addEventListener("abort", () => { activeInFlight--; reject(new Error("Aborted")); }, { once: true });
                        });
                    },
                }));
            }

            const config = cfg("active", {
                p4: { apiKey: "k4" }, p2: { apiKey: "k2" }, active: { apiKey: "ka" }, p3: { apiKey: "k3" }, p1: { apiKey: "k1" },
            });

            const preloadPromise = preloadModelsForAllProviders(config, { concurrency: 2 });
            await Promise.resolve();
            expect(startOrder).toEqual(["active", "p1"]);
            expect(maxInFlight).toBe(2);

            resolvers.get("active")?.([{ name: "m-active" }]);
            await new Promise((r) => setTimeout(r, 0));
            expect(startOrder).toEqual(["active", "p1", "p2"]);

            resolvers.get("p1")?.([{ name: "m-p1" }]);
            resolvers.get("p2")?.([{ name: "m-p2" }]);
            await new Promise((r) => setTimeout(r, 0));
            expect(startOrder).toEqual(["active", "p1", "p2", "p3", "p4"]);
            expect(maxInFlight).toBe(2);

            resolvers.get("p3")?.([{ name: "m-p3" }]);
            resolvers.get("p4")?.([{ name: "m-p4" }]);
            expect((await preloadPromise).models.map((m) => m.name)).toEqual(["m-active", "m-p1", "m-p2", "m-p3", "m-p4"]);

            invalidateProviderModelsCache();
            startOrder.length = 0;
            resolvers.clear();
            const controller = new AbortController();
            const aborted = preloadModelsForAllProviders(config, { concurrency: 2, signal: controller.signal });
            await Promise.resolve();
            expect(startOrder).toEqual(["active", "p1"]);

            controller.abort();
            await aborted;
            await new Promise((r) => setTimeout(r, 0));
            expect(startOrder).toEqual(["active", "p1"]);
        });

        it("skips queued provider fetches when their cache entry is populated concurrently", async () => {
            const alphaGate = deferred<ModelInfo[]>();
            const alphaList = vi.fn(() => alphaGate.promise);
            const betaList = vi.fn(async () => models("beta-model"));
            const gammaList = vi.fn(async () => models("gamma-model"));

            addTestProvider(makeMockProvider("alpha", "Alpha AI", { listImpl: alphaList }));
            addTestProvider(makeMockProvider("beta", "Beta AI", { listImpl: betaList }));
            addTestProvider(makeMockProvider("gamma", "Gamma AI", { listImpl: gammaList }));

            const preloadPromise = preloadModelsForAllProviders(
                cfg("alpha", { alpha: { apiKey: "k-alpha" }, beta: { apiKey: "k-beta" }, gamma: { apiKey: "k-gamma" } }),
                { concurrency: 1 },
            );
            await Promise.resolve();
            expect(alphaList).toHaveBeenCalledTimes(1);
            expect(betaList).not.toHaveBeenCalled();

            await fetchModelsForAllProviders(cfg("beta", { beta: { apiKey: "k-beta" } }));
            expect(betaList).toHaveBeenCalledTimes(1);

            alphaGate.resolve(models("alpha-model"));
            const result = await preloadPromise;
            expect(betaList).toHaveBeenCalledTimes(1);
            expect(gammaList).toHaveBeenCalledTimes(1);
            expect(result.models.map((m) => `${m.provider}:${m.name}`)).toEqual([
                "alpha:alpha-model",
                "beta:beta-model",
                "gamma:gamma-model",
            ]);
        });

        it("invalidates ollama cache key when OLLAMA_HOST changes and aborts uncached fetches on caller signal", async () => {
            const ollamaSpy = vi.spyOn(getProvider("ollama"), "listModels")
                .mockResolvedValueOnce(models("host-a-model"))
                .mockResolvedValueOnce(models("host-b-model"));

            process.env.OLLAMA_HOST = "http://host-a:11434";
            const config = cfg("ollama", { ollama: {} }, "host-a-model");
            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["host-a-model"]);

            process.env.OLLAMA_HOST = "http://host-b:11434";
            expect((await fetchModelsForAllProviders(config)).models.map((m) => m.name)).toEqual(["host-b-model"]);
            expect(ollamaSpy).toHaveBeenCalledTimes(2);

            let receivedSignal: AbortSignal | undefined;
            addTestProvider(makeMockProvider("uncached-slow", "Uncached Slow", {
                listImpl: (_cfg, opts) => {
                    receivedSignal = opts?.signal;
                    return new Promise<ModelInfo[]>((_resolve, reject) => {
                        opts?.signal?.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
                    });
                },
            }));

            const controller = new AbortController();
            const pending = fetchModelsForAllProviders(
                cfg("uncached-slow", { "uncached-slow": { apiKey: "k" } }),
                { useCache: false, signal: controller.signal },
            );
            await Promise.resolve();
            expect(receivedSignal?.aborted).toBe(false);

            controller.abort();
            await pending;
            expect(receivedSignal?.aborted).toBe(true);
        });
    });

    describe("fetchModelsForProvider", () => {
        it("rethrows abort errors instead of falling back to customModels when aborted", async () => {
            const controller = new AbortController();
            controller.abort();
            addTestProvider(makeMockProvider("abortable", "Abortable Provider", {
                listImpl: async (_c, opts) => {
                    if (opts?.signal?.aborted) throw Object.assign(new Error("Request was aborted."), { name: "AbortError" });
                    return [];
                },
            }));

            await expect(
                fetchModelsForProvider("abortable", { customModels: "fallback-model" }, "chat", { signal: controller.signal }),
            ).rejects.toThrow("Request was aborted.");
        });

        it("does not leak untyped customModels into purpose=decision fetches", async () => {
            addTestProvider(makeMockProvider("proxy", "Proxy", { models: [] }));
            const result = await fetchModelsForProvider(
                "proxy",
                { customModels: "deepseek-v4-flash, gpt-5.2" },
                "decision",
            );
            expect(result).toEqual([]);
        });
    });

    describe("pinned and recent model helpers", () => {
        it("builds preference keys, toggles pins, and maintains bounded deduplicated recents", () => {
            expect(toModelPreferenceKey("claude-sonnet-4", "anthropic")).toBe("anthropic/claude-sonnet-4");
            expect(toModelPreferenceKey("deepseek/r1", "openrouter")).toBe("openrouter/deepseek/r1");
            expect(toModelPreferenceKey("qwen3:4b")).toBe("qwen3:4b");

            const p1 = togglePinnedModel(undefined, "anthropic/claude-sonnet-4");
            expect(p1).toEqual(["anthropic/claude-sonnet-4"]);
            const p2 = togglePinnedModel(p1, "openai/gpt-5.2");
            expect(p2).toEqual(["openai/gpt-5.2", "anthropic/claude-sonnet-4"]);
            expect(togglePinnedModel(p2, "openai/gpt-5.2")).toEqual(["anthropic/claude-sonnet-4"]);

            let recent: string[] = [];
            for (const key of ["a/1", "a/2", "a/3", "a/4", "a/5", "a/6"]) {
                recent = recordRecentModel(recent, key);
            }
            expect(recent).toEqual(["a/6", "a/5", "a/4", "a/3", "a/2"]);
            expect(recordRecentModel(recent, "a/3")).toEqual(["a/3", "a/6", "a/5", "a/4", "a/2"]);
        });
    });
});
