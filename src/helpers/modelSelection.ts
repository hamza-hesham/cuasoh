import { createHash } from "crypto";
import type { AppConfig } from "../config.js";
import type { ModelInfo, ModelPurpose, ProviderConnectionConfig } from "../providers/types.js";
import { getProvider } from "../providers/registry.js";
import { getRegistryProviderModels, getRegistryProviderModelType } from "./providerRegistry.js";
import { filterModelsByPurpose } from "./modelTypes.js";

export const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_ALL_PROVIDERS_TIMEOUT_MS = 8_000;
export const DEFAULT_PRELOAD_CONCURRENCY = 4;
export const MAX_RECENT_MODELS = 5;

const cleanPreferenceList = (list: readonly string[] | undefined): string[] =>
    (list ?? []).filter((entry) => typeof entry === "string" && entry.trim().length > 0);

/** Builds the stable preference key stored in config for pinned and recent models. */
export function toModelPreferenceKey(model: string, provider?: string | undefined): string {
    const cleanModel = model.trim();
    const cleanProvider = provider?.trim();
    return cleanProvider ? `${cleanProvider}/${cleanModel}` : cleanModel;
}

/** Toggles a model key in the pinned list (adding new pins at the front). */
export function togglePinnedModel(pinned: readonly string[] | undefined, key: string): string[] {
    const clean = key.trim();
    if (!clean) return [...(pinned ?? [])];
    const current = cleanPreferenceList(pinned);
    return current.includes(clean) ? current.filter((entry) => entry !== clean) : [clean, ...current];
}

/** Records a selected model at the front of the MRU recent list, deduplicated and capped. */
export function recordRecentModel(
    recent: readonly string[] | undefined,
    key: string,
    maxItems = MAX_RECENT_MODELS,
): string[] {
    const clean = key.trim();
    const current = cleanPreferenceList(recent);
    if (!clean) return current.slice(0, maxItems);
    return [clean, ...current.filter((entry) => entry !== clean)].slice(0, maxItems);
}

/** Returns a copy of `config` with activeProvider, model, and recentModels updated. */
export function withActiveModelConfig(config: AppConfig, providerName: string, modelName: string): AppConfig {
    return {
        ...config,
        activeProvider: providerName,
        model: modelName,
        settings: {
            ...(config.settings ?? {}),
            recentModels: recordRecentModel(
                config.settings?.recentModels,
                toModelPreferenceKey(modelName, providerName),
            ),
        },
    };
}

/** Returns a copy of `config` with the given model toggled in `settings.pinnedModels`. */
export function withToggledPinnedModel(
    config: AppConfig,
    providerName: string | undefined,
    modelName: string,
): AppConfig {
    return {
        ...config,
        settings: {
            ...(config.settings ?? {}),
            pinnedModels: togglePinnedModel(
                config.settings?.pinnedModels,
                toModelPreferenceKey(modelName, providerName),
            ),
        },
    };
}

export interface ConfiguredProviderEntry {
    name: string;
    displayName: string;
    config?: ProviderConnectionConfig | undefined;
}

export interface ProviderModelsFailure {
    provider: string;
    displayName: string;
    error: string;
}

export interface AllProviderModelsResult {
    models: ModelInfo[];
    failures: ProviderModelsFailure[];
    providersQueried: number;
}

export interface AllProviderModelsUpdate extends AllProviderModelsResult {
    pendingProviders: number;
    fromCache: boolean;
}

export interface FetchAllProviderModelsOptions {
    purpose?: ModelPurpose | undefined;
    timeoutMs?: number | undefined;
    useCache?: boolean | undefined;
    ttlMs?: number | undefined;
    forceRefresh?: boolean | undefined;
    onUpdate?: ((update: AllProviderModelsUpdate) => void) | undefined;
    signal?: AbortSignal | undefined;
    concurrency?: number | undefined;
}

export type ComparableModel = Pick<ModelInfo, "name" | "provider" | "providerDisplayName" | "modelType"> & {
    displayName?: string | undefined;
};

interface ProviderModelsCacheEntry {
    provider: string;
    models: ModelInfo[];
    fetchedAt: number;
}

interface InFlightProviderFetch {
    provider: string;
    promise: Promise<ModelInfo[]>;
}

const providerModelsCache = new Map<string, ProviderModelsCacheEntry>();
const inFlightProviderFetches = new Map<string, InFlightProviderFetch>();

const PROVIDER_ENV_KEYS: Record<string, readonly string[]> = {
    openai: ["OPENAI_BASE_URL", "OPENAI_CUSTOM_MODELS", "OPENAI_API_KEY"],
    ollama: ["OLLAMA_HOST", "OLLAMA_BASE_URL", "OLLAMA_API_KEY"],
    anthropic: [],
    gemini: [],
};
const DEFAULT_PROVIDER_ENV_KEYS = ["OPENAI_BASE_URL", "OPENAI_CUSTOM_MODELS"];

function buildProviderCacheKey(
    providerName: string,
    providerConfig: ProviderConnectionConfig | undefined,
    purpose: ModelPurpose,
): string {
    const headers = providerConfig?.defaultHeaders
        ? Object.entries(providerConfig.defaultHeaders).sort(([a], [b]) => a.localeCompare(b))
        : [];
    const envKeys = PROVIDER_ENV_KEYS[providerName] ?? DEFAULT_PROVIDER_ENV_KEYS;
    const env = envKeys.map((k) => (k.endsWith("_API_KEY") ? (process.env[k] ?? "") : (process.env[k]?.trim() ?? "")));
    const payload = JSON.stringify([
        providerName,
        purpose,
        providerConfig?.baseUrl?.trim() ?? "",
        providerConfig?.customModels?.trim() ?? "",
        providerConfig?.apiKey ?? "",
        headers,
        env,
    ]);
    return createHash("sha256").update(payload).digest("hex");
}

/** Invalidates cached model lists for one provider (or all providers when omitted). */
export function invalidateProviderModelsCache(providerName?: string): void {
    if (!providerName) {
        providerModelsCache.clear();
        inFlightProviderFetches.clear();
        return;
    }
    for (const map of [providerModelsCache, inFlightProviderFetches]) {
        for (const [key, entry] of map) {
            if (entry.provider === providerName) map.delete(key);
        }
    }
}

/** Compares two model lists by order and user-visible model metadata. */
export function areModelListsEqual(a: readonly ComparableModel[], b: readonly ComparableModel[]): boolean {
    return (
        a === b ||
        (a.length === b.length &&
            a.every((ma, i) => {
                const mb = b[i]!;
                return (
                    ma.name === mb.name &&
                    (ma.displayName ?? "") === (mb.displayName ?? "") &&
                    (ma.provider ?? "") === (mb.provider ?? "") &&
                    (ma.providerDisplayName ?? "") === (mb.providerDisplayName ?? "") &&
                    (ma.modelType ?? "") === (mb.modelType ?? "")
                );
            }))
    );
}

/** Formats a concise notice summarizing provider load failures and cached fallbacks. */
export function formatProviderFailuresNotice(
    failures: readonly ProviderModelsFailure[],
    models: readonly ModelInfo[],
): string | null {
    if (failures.length === 0) return null;
    const loadedProviders = new Set(models.map((m) => m.provider));
    const failed = failures.filter((f) => !loadedProviders.has(f.provider)).map((f) => f.displayName);
    const cached = failures.filter((f) => loadedProviders.has(f.provider)).map((f) => f.displayName);
    const parts = [
        ...(failed.length ? [`Some providers failed to load: ${failed.join(", ")}`] : []),
        ...(cached.length ? [`Refresh failed (using cached): ${cached.join(", ")}`] : []),
    ];
    return parts.length > 0 ? parts.join(" · ") : null;
}

function isModelsEndpointUnsupported(err: unknown): boolean {
    const status = (err as { status?: unknown } | null)?.status;
    return status === 404 || status === 405 || status === 501;
}

function resolveConfiguredProviderConfig(config: AppConfig, providerName: string): ProviderConnectionConfig | undefined {
    const saved = config.providers?.[providerName];
    if (saved) return saved;
    if (providerName !== config.activeProvider) return undefined;
    const { apiKey, baseUrl } = config as AppConfig & { apiKey?: string; baseUrl?: string };
    return apiKey || baseUrl ? { ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}) } : undefined;
}

function withTimeout<T>(
    task: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
    label: string,
    outerSignal?: AbortSignal,
): Promise<T> {
    const controller = new AbortController();
    const effectiveSignal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal;
    if (timeoutMs <= 0) return task(effectiveSignal);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = () => new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s (${label})`);
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(timeoutError());
        }, timeoutMs);
        timer.unref?.();
    });
    const taskPromise = Promise.resolve()
        .then(() => task(effectiveSignal))
        .catch((err) => {
            throw controller.signal.aborted ? timeoutError() : err;
        });
    return Promise.race([taskPromise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Resolves configured providers from `config.providers` (plus `config.activeProvider`),
 * keeping the active provider first and sorting the rest alphabetically by display name.
 */
export function getConfiguredProviderEntries(config: AppConfig): ConfiguredProviderEntry[] {
    const candidateNames = new Set(
        [config.activeProvider, ...Object.keys(config.providers ?? {})]
            .map((name) => name?.trim())
            .filter((name): name is string => Boolean(name)),
    );
    const entries: ConfiguredProviderEntry[] = [];

    for (const name of candidateNames) {
        let provider: ReturnType<typeof getProvider>;
        try {
            provider = getProvider(name);
        } catch {
            continue;
        }
        const providerConfig = resolveConfiguredProviderConfig(config, name);
        const hasExplicit = Boolean(
            providerConfig?.apiKey?.trim() || providerConfig?.baseUrl?.trim() || providerConfig?.customModels?.trim(),
        );
        if (name !== config.activeProvider && !hasExplicit && !provider.isConfigured(providerConfig)) continue;
        entries.push({
            name,
            displayName: provider.displayName || name,
            ...(providerConfig !== undefined ? { config: providerConfig } : {}),
        });
    }

    return entries.sort((a, b) =>
        a.name === config.activeProvider
            ? -1
            : b.name === config.activeProvider
              ? 1
              : a.displayName.localeCompare(b.displayName),
    );
}

/**
 * Loads deduplicated models for a provider and selection purpose (`chat` or `decision`),
 * falling back to configured `customModels` and—when the live listing returns empty or
 * `/models` is unsupported—the local `models.dev` registry cache.
 */
export async function fetchModelsForProvider(
    providerName: string,
    providerConfig?: ProviderConnectionConfig,
    purpose: ModelPurpose = "chat",
    options?: { signal?: AbortSignal | undefined },
): Promise<ModelInfo[]> {
    let fetchError: unknown;
    let models: ModelInfo[] = [];
    const toModel = (name: string, withDisplayName = false): ModelInfo => {
        const modelType = getRegistryProviderModelType(providerName, name);
        return { name, ...(withDisplayName ? { displayName: name } : {}), ...(modelType ? { modelType } : {}) };
    };

    try {
        models = await getProvider(providerName).listModels(providerConfig, {
            purpose,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
    } catch (err) {
        if (options?.signal?.aborted) throw err;
        fetchError = err;
    }

    if (models.length === 0 && providerConfig?.customModels) {
        const custom = providerConfig.customModels.split(",").map((s) => s.trim()).filter(Boolean);
        models = filterModelsByPurpose(custom.map((name) => toModel(name, true)), purpose);
    }

    if (models.length === 0 && (!fetchError || isModelsEndpointUnsupported(fetchError))) {
        models = getRegistryProviderModels(providerName, purpose).map((name) => toModel(name));
    }

    const seen = new Set<string>();
    const unique = models.filter((m) => m.name && !seen.has(m.name) && seen.add(m.name));
    if (unique.length === 0 && fetchError) throw fetchError;
    return unique;
}

/**
 * Fetches models across all configured providers in parallel with a 5-minute TTL cache
 * (stale-while-revalidate), single-flight deduplication, progressive `onUpdate` callbacks,
 * and per-provider failure isolation.
 */
export async function fetchModelsForAllProviders(
    config: AppConfig,
    options?: FetchAllProviderModelsOptions,
): Promise<AllProviderModelsResult> {
    const purpose = options?.purpose ?? "chat";
    const timeoutMs = options?.timeoutMs ?? DEFAULT_ALL_PROVIDERS_TIMEOUT_MS;
    const useCache = options?.useCache ?? true;
    const ttlMs = options?.ttlMs ?? MODEL_CACHE_TTL_MS;
    const forceRefresh = options?.forceRefresh ?? false;
    const { onUpdate, signal } = options ?? {};
    const entries = getConfiguredProviderEntries(config);

    if (entries.length === 0) return { models: [], failures: [], providersQueried: 0 };

    const now = Date.now();
    const modelsByProvider = new Map<string, ModelInfo[]>();
    const failuresByProvider = new Map<string, ProviderModelsFailure>();
    const entriesToFetch: Array<{ entry: ConfiguredProviderEntry; cacheKey: string }> = [];

    for (const entry of entries) {
        const cacheKey = buildProviderCacheKey(entry.name, entry.config, purpose);
        const cached = useCache ? providerModelsCache.get(cacheKey) : undefined;
        if (cached) modelsByProvider.set(entry.name, cached.models);
        if (!cached || forceRefresh || now - cached.fetchedAt >= ttlMs) {
            entriesToFetch.push({ entry, cacheKey });
        }
    }

    const assembleResult = (): AllProviderModelsResult => ({
        models: entries.flatMap((e) => modelsByProvider.get(e.name) ?? []),
        failures: entries
            .map((e) => failuresByProvider.get(e.name))
            .filter((f): f is ProviderModelsFailure => Boolean(f)),
        providersQueried: entries.length,
    });

    const emitUpdate = (pendingProviders: number, fromCache: boolean) => {
        if (onUpdate && !signal?.aborted) onUpdate({ ...assembleResult(), pendingProviders, fromCache });
    };

    if (modelsByProvider.size > 0) emitUpdate(entriesToFetch.length, true);
    if (entriesToFetch.length === 0 || signal?.aborted) return assembleResult();

    let pending = entriesToFetch.length;

    const getOrStartFetch = (entry: ConfiguredProviderEntry, cacheKey: string): Promise<ModelInfo[]> => {
        if (useCache && !forceRefresh) {
            const fresh = providerModelsCache.get(cacheKey);
            if (fresh && Date.now() - fresh.fetchedAt < ttlMs) return Promise.resolve(fresh.models);
            const existing = inFlightProviderFetches.get(cacheKey);
            if (existing) return existing.promise;
        }

        const promise = withTimeout(
            (fetchSignal) => fetchModelsForProvider(entry.name, entry.config, purpose, { signal: fetchSignal }),
            timeoutMs,
            entry.displayName,
            useCache ? undefined : signal,
        )
            .then((rawModels) => {
                const stamped = rawModels.map((m) => ({
                    ...m,
                    provider: entry.name,
                    providerDisplayName: entry.displayName,
                }));
                // Identity check against inFlightProviderFetches rejects invalidated or superseded fetches.
                if (useCache && inFlightProviderFetches.get(cacheKey)?.promise === promise) {
                    if (stamped.length > 0) {
                        providerModelsCache.set(cacheKey, { provider: entry.name, models: stamped, fetchedAt: Date.now() });
                    } else {
                        providerModelsCache.delete(cacheKey);
                    }
                }
                return stamped;
            })
            .finally(() => {
                if (useCache && inFlightProviderFetches.get(cacheKey)?.promise === promise) {
                    inFlightProviderFetches.delete(cacheKey);
                }
            });

        // Prevent unhandled rejections if caller aborts early while shared fetch continues.
        promise.catch(() => {});
        if (useCache) inFlightProviderFetches.set(cacheKey, { provider: entry.name, promise });
        return promise;
    };

    const limit = options?.concurrency;
    const workers =
        limit !== undefined && Number.isFinite(limit) && limit > 0
            ? Math.max(1, Math.min(entriesToFetch.length, Math.floor(limit)))
            : entriesToFetch.length;

    let nextIndex = 0;
    const runWorker = async () => {
        while (nextIndex < entriesToFetch.length && !signal?.aborted) {
            const { entry, cacheKey } = entriesToFetch[nextIndex++]!;
            try {
                modelsByProvider.set(entry.name, await getOrStartFetch(entry, cacheKey));
                failuresByProvider.delete(entry.name);
            } catch (err) {
                failuresByProvider.set(entry.name, {
                    provider: entry.name,
                    displayName: entry.displayName,
                    error: err instanceof Error ? err.message : String(err),
                });
            } finally {
                pending = Math.max(0, pending - 1);
                emitUpdate(pending, false);
            }
        }
    };

    const fetchTasks = Promise.allSettled(Array.from({ length: workers }, runWorker));
    if (signal) {
        await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            const done = () => {
                signal.removeEventListener("abort", done);
                resolve();
            };
            signal.addEventListener("abort", done, { once: true });
            void fetchTasks.then(done);
        });
    } else {
        await fetchTasks;
    }

    return assembleResult();
}

/** Warms the in-memory provider model cache in the background without throwing. */
export function preloadModelsForAllProviders(
    config: AppConfig,
    options?: Pick<FetchAllProviderModelsOptions, "purpose" | "timeoutMs" | "ttlMs" | "signal" | "concurrency">,
): Promise<AllProviderModelsResult> {
    return fetchModelsForAllProviders(config, {
        useCache: true,
        ...options,
        purpose: options?.purpose ?? "chat",
        concurrency: options?.concurrency ?? DEFAULT_PRELOAD_CONCURRENCY,
    }).catch(() => ({ models: [], failures: [], providersQueried: 0 }));
}
