import type { AppConfig, SystemOneConfig } from "../config.js";
import { resolveProviderBaseUrl } from "./providerRegistry.js";
import { parseModelRef } from "./settings.js";

/**
 * Default OpenRouter System One endpoint compatible with TypeSafe Jev / Cloudflare Clef.
 */
export const DEFAULT_SYSTEM_ONE_ENDPOINT = "https://openrouter.ai/api/v1/systemone";

/**
 * Default probability threshold above which a `noul` risk check triggers a rejection.
 */
export const DEFAULT_RISK_THRESHOLD = 0.3;

/**
 * Default lower risk probability bound below which System One confidently allows a command.
 */
export const DEFAULT_LOW_RISK_THRESHOLD = 0.15;

/**
 * Default upper risk probability bound above which System One confidently denies a command.
 */
export const DEFAULT_HIGH_RISK_THRESHOLD = 0.6;

// ── Question Schema Types (/v1/systemone specification) ────────

export interface NoulQuestion {
    type: "noul";
    instructions: string;
    criteria?: {
        true?: string;
        false?: string;
    };
}

export interface ChoiceQuestion<TKey extends string = string> {
    type: "choice";
    instructions: string;
    criteria: Record<TKey, string>;
}

export interface ScoreQuestion {
    type: "score";
    instructions: string;
    criteria?: string[] | Record<string, string>;
    min?: number;
    max?: number;
}

export type SystemOneQuestion = NoulQuestion | ChoiceQuestion<any> | ScoreQuestion;

// ── Question Builder Helpers ───────────────────────────────────

export function noul(options: Omit<NoulQuestion, "type">): NoulQuestion {
    return {
        type: "noul",
        ...options,
    };
}

export function choice<TKey extends string>(
    options: Omit<ChoiceQuestion<TKey>, "type">
): ChoiceQuestion<TKey> {
    return {
        type: "choice",
        ...options,
    };
}

export function score(options: Omit<ScoreQuestion, "type">): ScoreQuestion {
    return {
        type: "score",
        ...options,
    };
}

// ── Normalized Answer Types ────────────────────────────────────

export interface NormalizedNoulAnswer {
    type: "noul";
    /** Calibrated probability in [0, 1] */
    noul: number;
}

export interface NormalizedChoiceAnswer<TKey extends string = string> {
    type: "choice";
    /** Top-scoring choice key */
    choice: TKey;
    /** Probability distribution across all choice keys */
    probabilities: Record<TKey, number>;
    /** Model confidence score in [0, 1] */
    confidence?: number;
}

export interface NormalizedScoreAnswer {
    type: "score";
    /** Ordinal / continuous weighted score */
    score: number;
    /** Model confidence score in [0, 1] */
    confidence?: number;
    /** Probability distribution across rubric levels */
    probabilities?: Record<string, number>;
    /** Legend mapping level identifiers to descriptions */
    legend?: Record<string, string>;
}

export type NormalizedAnswer =
    | NormalizedNoulAnswer
    | NormalizedChoiceAnswer<any>
    | NormalizedScoreAnswer;

export type InferSystemOneAnswers<TQuestions extends Record<string, SystemOneQuestion>> = {
    [K in keyof TQuestions]: TQuestions[K] extends NoulQuestion
        ? NormalizedNoulAnswer
        : TQuestions[K] extends ChoiceQuestion<infer TKey>
        ? NormalizedChoiceAnswer<TKey>
        : TQuestions[K] extends ScoreQuestion
        ? NormalizedScoreAnswer
        : NormalizedAnswer;
};

export interface SystemOneResponse<TQuestions extends Record<string, SystemOneQuestion>> {
    model?: string;
    answers: InferSystemOneAnswers<TQuestions>;
    usage?: {
        input_tokens: number;
        output_tokens: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost?: number;
    };
}

export interface ResolvedSystemOneConfig {
    provider?: string | undefined;
    model: string;
    baseUrl: string;
    apiKey?: string | undefined;
    threshold: number;
    lowThreshold?: number | undefined;
    highThreshold?: number | undefined;
}

export interface QuerySystemOneOptions<TQuestions extends Record<string, SystemOneQuestion>> {
    model: string;
    state: string | Record<string, any>;
    questions: TQuestions;
    baseUrl?: string | undefined;
    apiKey?: string | undefined;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
}

/**
 * Normalizes a full `/v1/systemone` endpoint URL.
 * If the user provides a base URL like `https://openrouter.ai/api/v1` or `https://api.typesafe.ai`,
 * appends `/systemone` or `/v1/systemone` appropriately.
 */
export function normalizeSystemOneEndpoint(rawUrl?: string): string {
    const trimmed = (rawUrl ?? "").trim().replace(/\/+$/, "");
    if (!trimmed) return DEFAULT_SYSTEM_ONE_ENDPOINT;
    if (trimmed.endsWith("/systemone") || trimmed.endsWith("/decisions") || trimmed.endsWith("/evaluate")) {
        return trimmed;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.hostname.toLowerCase() === "ai-gateway.vercel.sh") {
            if (trimmed.endsWith("/v1") || parsed.pathname === "" || parsed.pathname === "/") {
                return "https://ai-gateway.vercel.sh/typesafe/v1/systemone";
            }
            if (trimmed.endsWith("/typesafe")) {
                return `${trimmed}/v1/systemone`;
            }
        }
    } catch {
        // Non-URL inputs fall through to standard suffix normalization
    }
    if (trimmed.endsWith("/v1") || trimmed.endsWith("/alpha")) {
        return `${trimmed}/systemone`;
    }
    return `${trimmed}/v1/systemone`;
}

function getHostname(urlStr: string | undefined): string {
    if (!urlStr) return "";
    try {
        return new URL(urlStr).hostname.toLowerCase();
    } catch {
        return "";
    }
}

function parseUnitIntervalNumber(raw: unknown): number | undefined {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
        return undefined;
    }
    return raw;
}

/**
 * Resolves the System One configuration from `AppConfig` and environment variables.
 * Returns `null` if no System One model is configured by the user.
 */
export function resolveSystemOneConfig(config?: AppConfig | null): ResolvedSystemOneConfig | null {
    const settingsSysOne: SystemOneConfig | undefined =
        config?.settings?.systemOne ?? (config as any)?.systemOne;

    const rawModel = (
        settingsSysOne?.model ||
        process.env.SYSTEM_ONE_MODEL ||
        ""
    ).trim();

    if (!rawModel) {
        return null;
    }

    const parsedRef = parseModelRef(rawModel);
    const providerName = settingsSysOne?.provider?.trim() || parsedRef?.provider || undefined;
    const model = parsedRef?.model || rawModel;

    const providerCfg = providerName ? config?.providers?.[providerName] : undefined;
    const providerBaseUrl = providerName
        ? (providerCfg?.baseUrl || resolveProviderBaseUrl(providerName))
        : undefined;

    const baseUrl = normalizeSystemOneEndpoint(providerBaseUrl || DEFAULT_SYSTEM_ONE_ENDPOINT);

    const endpointHost = getHostname(baseUrl);
    const isOpenRouterHost = endpointHost === "openrouter.ai" || endpointHost.endsWith(".openrouter.ai");
    const isOllamaProvider = providerName?.toLowerCase() === "ollama";

    let apiKey: string | undefined;
    if (providerName) {
        if (!isOllamaProvider && providerCfg?.apiKey) {
            apiKey = providerCfg.apiKey;
        }
    } else if (isOpenRouterHost && config?.providers) {
        for (const [cfgProviderName, provCfg] of Object.entries(config.providers)) {
            if (
                provCfg?.apiKey &&
                (cfgProviderName.toLowerCase().includes("openrouter") ||
                    provCfg.baseUrl?.toLowerCase().includes("openrouter.ai"))
            ) {
                apiKey = provCfg.apiKey;
                break;
            }
        }
    }

    const rawThreshold =
        settingsSysOne?.threshold ??
        (process.env.SYSTEM_ONE_THRESHOLD ? Number(process.env.SYSTEM_ONE_THRESHOLD) : undefined);

    const threshold = parseUnitIntervalNumber(rawThreshold) ?? DEFAULT_RISK_THRESHOLD;

    const rawLowThreshold =
        settingsSysOne?.lowThreshold ??
        (process.env.SYSTEM_ONE_LOW_THRESHOLD ? Number(process.env.SYSTEM_ONE_LOW_THRESHOLD) : undefined);
    const lowThreshold = parseUnitIntervalNumber(rawLowThreshold);

    const rawHighThreshold =
        settingsSysOne?.highThreshold ??
        (process.env.SYSTEM_ONE_HIGH_THRESHOLD ? Number(process.env.SYSTEM_ONE_HIGH_THRESHOLD) : undefined);
    const highThreshold = parseUnitIntervalNumber(rawHighThreshold);

    return {
        ...(providerName ? { provider: providerName } : {}),
        model,
        baseUrl,
        apiKey,
        threshold,
        ...(lowThreshold !== undefined ? { lowThreshold } : {}),
        ...(highThreshold !== undefined ? { highThreshold } : {}),
    };
}

/**
 * Updates `settings.systemOne` provider and model (or clears them when undefined)
 * while stripping stale `baseUrl` and `apiKey` overrides so endpoint/key resolution
 * cleanly follows the selected provider.
 */
export function withSystemOneProviderAndModel(
    config: AppConfig,
    providerName: string | undefined,
    modelName: string | undefined,
): AppConfig {
    const nextSystemOne: Record<string, any> = { ...(config.settings?.systemOne ?? {}) };
    delete nextSystemOne.baseUrl;
    delete nextSystemOne.apiKey;

    const normalizedProvider = providerName?.trim();
    const normalizedModel = modelName?.trim();
    if (normalizedProvider) {
        nextSystemOne.provider = normalizedProvider;
    } else {
        delete nextSystemOne.provider;
    }
    if (normalizedModel) {
        nextSystemOne.model = normalizedModel;
    } else {
        delete nextSystemOne.model;
    }

    const nextSettings: Record<string, any> = { ...(config.settings ?? {}) };
    if (Object.keys(nextSystemOne).length === 0) {
        delete nextSettings.systemOne;
    } else {
        nextSettings.systemOne = nextSystemOne;
    }

    return {
        ...config,
        settings: nextSettings,
    };
}

/**
 * Normalizes a single raw answer returned by OpenRouter `/v1/systemone`, TypeSafe Jev, or Cloudflare Clef.
 */
export function normalizeSystemOneAnswer(
    question: SystemOneQuestion,
    rawAnswer: Record<string, any> | undefined
): NormalizedAnswer {
    if (!rawAnswer || typeof rawAnswer !== "object") {
        throw new Error("Missing or invalid answer object in System One response");
    }

    if (question.type === "noul") {
        const val = rawAnswer.noul;
        if (typeof val !== "number" || Number.isNaN(val)) {
            throw new Error("Invalid 'noul' in System One response");
        }

        return {
            type: "noul",
            noul: Math.max(0, Math.min(1, val)),
        };
    }

    if (question.type === "choice") {
        const rawProbs = (rawAnswer.probabilities ?? rawAnswer.scores ?? {}) as Record<string, number>;
        const probabilities: Record<string, number> = {};
        const validKeys = new Set(Object.keys(question.criteria));
        for (const key of validKeys) {
            const v = Number(rawProbs[key]);
            probabilities[key] = Number.isFinite(v) && v >= 0 ? v : 0;
        }

        let topChoice: string =
            typeof rawAnswer.choice === "string" && validKeys.has(rawAnswer.choice)
                ? rawAnswer.choice
                : "";
        if (!topChoice) {
            let bestProb = 0; // Require strictly positive probability (> 0)
            for (const [k, p] of Object.entries(probabilities)) {
                if (p > bestProb) {
                    bestProb = p;
                    topChoice = k;
                }
            }
        }

        const confidence =
            typeof rawAnswer.confidence === "number" && Number.isFinite(rawAnswer.confidence)
                ? rawAnswer.confidence
                : undefined;

        return {
            type: "choice",
            choice: topChoice,
            probabilities,
            ...(confidence !== undefined ? { confidence } : {}),
        };
    }

    // score
    const scoreVal = typeof rawAnswer.score === "number" ? rawAnswer.score : Number(rawAnswer.score ?? 0);
    const confidence =
        typeof rawAnswer.confidence === "number" && Number.isFinite(rawAnswer.confidence)
            ? rawAnswer.confidence
            : undefined;

    let probabilities: Record<string, number> | undefined;
    if (
        rawAnswer.probabilities &&
        typeof rawAnswer.probabilities === "object" &&
        !Array.isArray(rawAnswer.probabilities)
    ) {
        probabilities = {};
        for (const [k, v] of Object.entries(rawAnswer.probabilities)) {
            const num = Number(v);
            probabilities[k] = Number.isFinite(num) ? num : 0;
        }
    }

    return {
        type: "score",
        score: Number.isFinite(scoreVal) ? scoreVal : 0,
        ...(confidence !== undefined ? { confidence } : {}),
        ...(probabilities ? { probabilities } : {}),
        ...(rawAnswer.legend && typeof rawAnswer.legend === "object" ? { legend: rawAnswer.legend } : {}),
    };
}

/**
 * Executes a single-pass structured decision query against a System One endpoint
 * (e.g. `https://openrouter.ai/api/v1/systemone`, TypeSafe Jev, Respan, or Cloudflare Clef).
 *
 * Automatically adapts payloads for models (such as `respan/*`) that require `state` to be
 * a string (or `{ input, output }`) and only support `noul` questions by decomposing `choice`
 * questions into per-option `noul` questions and reassembling the `NormalizedChoiceAnswer`.
 */
export async function querySystemOne<TQuestions extends Record<string, SystemOneQuestion>>({
    model,
    state,
    questions,
    baseUrl,
    apiKey,
    signal,
    timeoutMs = Number(process.env.SYSTEM_ONE_TIMEOUT_MS) || 8_000,
}: QuerySystemOneOptions<TQuestions>): Promise<SystemOneResponse<TQuestions>> {
    const endpoint = normalizeSystemOneEndpoint(baseUrl);
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
    };
    if (apiKey) {
        headers["Authorization"] = `Bearer ${apiKey}`;
    }

    const isRespanModel = /(?:^|\/)respan\b|^span-/i.test(model.trim());

    // Respan requires `state` to be either a string or an `{ input, output }` message object.
    let wireState: string | Record<string, any> = state;
    if (
        isRespanModel &&
        typeof state === "object" &&
        state !== null &&
        !("input" in state && "output" in state)
    ) {
        wireState = JSON.stringify(state, null, 2);
    }

    // Respan only accepts `noul` questions; decompose any `choice` question into per-option `noul` questions.
    let wireQuestions: Record<string, SystemOneQuestion> = questions;
    const decomposedChoices = new Map<string, { question: ChoiceQuestion<any>; subKeys: Map<string, string> }>();

    if (isRespanModel) {
        wireQuestions = {};
        for (const [qKey, q] of Object.entries(questions)) {
            if (q.type === "choice") {
                const subKeys = new Map<string, string>();
                for (const [optKey, optDesc] of Object.entries(q.criteria)) {
                    const wireSubKey = `__choice_${qKey}__${optKey}`;
                    subKeys.set(optKey, wireSubKey);
                    wireQuestions[wireSubKey] = {
                        type: "noul",
                        instructions: `${q.instructions}\nOption "${optKey}": ${optDesc}`,
                        criteria: {
                            true: optDesc,
                            false: `Does not match option "${optKey}".`,
                        },
                    };
                }
                decomposedChoices.set(qKey, { question: q, subKeys });
            } else {
                wireQuestions[qKey] = q;
            }
        }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("System One request timed out")), timeoutMs);
    const onExternalAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
        const response = await fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({
                model,
                state: wireState,
                questions: wireQuestions,
            }),
            signal: controller.signal,
        });


        if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            throw new Error(`System One HTTP ${response.status}: ${errorText || response.statusText}`);
        }

        const data = (await response.json()) as Record<string, any>;
        const rawAnswers = (data?.answers ?? data?.result?.answers) as Record<string, any> | undefined;

        if (!rawAnswers || typeof rawAnswers !== "object" || Array.isArray(rawAnswers)) {
            throw new Error("Malformed System One response: missing 'answers' object");
        }

        const normalizedAnswers: Record<string, NormalizedAnswer> = {};
        for (const [key, q] of Object.entries(questions)) {
            const decomposed = decomposedChoices.get(key);
            if (decomposed) {
                const scores: Record<string, number> = {};
                for (const [optKey, wireSubKey] of decomposed.subKeys.entries()) {
                    const subAns = normalizeSystemOneAnswer(
                        { type: "noul", instructions: "" },
                        rawAnswers[wireSubKey]
                    ) as NormalizedNoulAnswer;
                    scores[optKey] = subAns.noul;
                }
                normalizedAnswers[key] = normalizeSystemOneAnswer(decomposed.question, {
                    type: "choice",
                    scores,
                });
            } else {
                normalizedAnswers[key] = normalizeSystemOneAnswer(q, rawAnswers[key]);
            }
        }

        const rawUsage = data?.usage;
        const usage = rawUsage
            ? {
                  input_tokens: rawUsage.input_tokens ?? rawUsage.prompt_tokens ?? 0,
                  output_tokens: rawUsage.output_tokens ?? rawUsage.completion_tokens ?? 0,
                  ...(typeof rawUsage.prompt_tokens === "number" ? { prompt_tokens: rawUsage.prompt_tokens } : {}),
                  ...(typeof rawUsage.completion_tokens === "number" ? { completion_tokens: rawUsage.completion_tokens } : {}),
                  ...(typeof rawUsage.total_tokens === "number" ? { total_tokens: rawUsage.total_tokens } : {}),
                  ...(typeof rawUsage.cost === "number" ? { cost: rawUsage.cost } : {}),
              }
            : undefined;

        return {
            ...(typeof data.model === "string" ? { model: data.model } : {}),
            answers: normalizedAnswers as InferSystemOneAnswers<TQuestions>,
            ...(usage ? { usage } : {}),
        };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onExternalAbort);
    }
}
