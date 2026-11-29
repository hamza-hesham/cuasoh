import type { TokenUsage } from "../providers/types.js";
import { resolveModelCost } from "./models.js";

export type CostSource = "provider" | "estimated" | "local" | "unknown";

export interface CostCalculation {
    costUsd: number | undefined;
    cacheSavingsUsd: number;
    costSource: CostSource;
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

function isLocalUrl(baseUrl: string): boolean {
    try {
        const url = new URL(baseUrl);
        const host = url.hostname.toLowerCase();
        return LOCAL_HOSTNAMES.has(host) || host.endsWith(".local");
    } catch {
        const lower = baseUrl.toLowerCase();
        return lower.includes("localhost") || lower.includes("127.0.0.1") || lower.includes("::1");
    }
}

/**
 * Returns true when a request ran against a local inference endpoint (e.g. Ollama).
 */
export function isLocalProvider(provider?: string, baseUrl?: string): boolean {
    const effectiveBaseUrl =
        baseUrl || (provider?.toLowerCase() === "openai" ? process.env.OPENAI_BASE_URL : undefined);
    if (effectiveBaseUrl) {
        if (isLocalUrl(effectiveBaseUrl)) return true;
        if (provider?.toLowerCase() === "ollama") return false;
    }
    return provider?.toLowerCase() === "ollama";
}

/**
 * Computes USD cost and cache savings for one LLM usage report.
 *
 * Precedence:
 * 1. Authoritative `usage.provider_cost_usd` reported by the provider/gateway.
 * 2. `$0` for local providers (Ollama or localhost baseUrl).
 * 3. Cached `models.dev` rate card (`input`, `output`, `cache_read`, `cache_write`, `reasoning`, `context_over_200k`).
 * 4. `unknown` (`costUsd: undefined`) when no pricing data is available.
 */
export function calculateUsageCost(params: {
    model: string;
    provider?: string | undefined;
    baseUrl?: string | undefined;
    usage: TokenUsage;
}): CostCalculation {
    const { model, provider, baseUrl, usage } = params;

    const promptTotal = Math.max(0, Number(usage.prompt_tokens) || 0);
    const outTotal = Math.max(0, Number(usage.completion_tokens) || 0);
    const cacheRead = Math.max(0, Number(usage.cached_tokens) || 0);
    const cacheWrite = Math.max(0, Number(usage.cache_write_tokens) || 0);
    const uncachedIn = Math.max(0, promptTotal - cacheRead - cacheWrite);

    const spec = resolveModelCost(model, provider);

    let cacheSavingsUsd = 0;
    if (spec && cacheRead > 0) {
        const tier = promptTotal > 200_000 && spec.context_over_200k ? spec.context_over_200k : spec;
        const inputRate = tier.input;
        const cacheReadRate = tier.cache_read ?? spec.cache_read ?? inputRate;
        cacheSavingsUsd = Math.max(0, (cacheRead * (inputRate - cacheReadRate)) / 1_000_000);
    }

    if (
        typeof usage.provider_cost_usd === "number" &&
        Number.isFinite(usage.provider_cost_usd) &&
        usage.provider_cost_usd >= 0
    ) {
        const providerSavings =
            usage.provider_cost_usd === 0 || isLocalProvider(provider, baseUrl)
                ? 0
                : cacheSavingsUsd;
        return {
            costUsd: usage.provider_cost_usd,
            cacheSavingsUsd: providerSavings,
            costSource: "provider",
        };
    }

    if (isLocalProvider(provider, baseUrl)) {
        return {
            costUsd: 0,
            cacheSavingsUsd: 0,
            costSource: "local",
        };
    }

    if (!spec) {
        return {
            costUsd: undefined,
            cacheSavingsUsd: 0,
            costSource: "unknown",
        };
    }

    const tier = promptTotal > 200_000 && spec.context_over_200k ? spec.context_over_200k : spec;
    const inputRate = tier.input;
    const outputRate = tier.output;
    const cacheReadRate = tier.cache_read ?? spec.cache_read ?? inputRate;
    const cacheWriteRate = tier.cache_write ?? spec.cache_write ?? inputRate;

    const reasoningTokens = Math.min(outTotal, Math.max(0, Number(usage.reasoning_tokens) || 0));
    const visibleOut = Math.max(0, outTotal - reasoningTokens);
    const reasoningRate = spec.reasoning ?? outputRate;

    const costUsd =
        (uncachedIn * inputRate +
            cacheRead * cacheReadRate +
            cacheWrite * cacheWriteRate +
            visibleOut * outputRate +
            reasoningTokens * reasoningRate) /
        1_000_000;

    return {
        costUsd,
        cacheSavingsUsd,
        costSource: "estimated",
    };
}

/**
 * Formats a USD cost value cleanly for terminal UI surfaces.
 */
export function formatCost(
    costUsd: number | undefined,
    options?: { compact?: boolean | undefined },
): string {
    if (costUsd === undefined || !Number.isFinite(costUsd) || costUsd < 0) return "—";
    if (costUsd === 0) return "$0.00";
    if (options?.compact) {
        if (costUsd < 0.001) return "<$0.001";
        if (costUsd < 0.01) return `$${costUsd.toFixed(3)}`;
        if (costUsd < 100) return `$${costUsd.toFixed(2)}`;
        return `$${costUsd.toFixed(0)}`;
    }
    if (costUsd < 0.0001) return "<$0.0001";
    if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
    return `$${costUsd.toFixed(2)}`;
}
