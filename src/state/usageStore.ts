import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import type { TokenUsage } from "../providers/types.js";
import type { ClassifierTier } from "../tools/types.js";
import { calculateUsageCost, type CostSource } from "../helpers/pricing.js";
import { getUsageDir } from "./paths.js";

export type UsageSource =
    | "chat"
    | "subagent"
    | "compaction"
    | "title"
    | "classifier"
    | "system_one";

export interface LlmUsageEvent {
    v: 1;
    kind: "llm";
    ts: string;
    sessionId?: string | undefined;
    projectPath?: string | undefined;
    source: UsageSource;
    agentId?: string | undefined;
    agentMode?: "plan" | "build" | undefined;
    provider: string;
    model: string;
    tokensIn: number;
    tokensOut: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    tokensReasoning?: number | undefined;
    costUsd?: number | undefined;
    cacheSavingsUsd?: number | undefined;
    costSource: CostSource;
    durationMs?: number | undefined;
    ttftMs?: number | undefined;
    stopReason?: string | undefined;
}

export interface ToolUsageEvent {
    v: 1;
    kind: "tool";
    ts: string;
    sessionId?: string | undefined;
    projectPath?: string | undefined;
    agentId?: string | undefined;
    agentRole?: string | undefined;
    toolName: string;
    status: "success" | "error" | "denied";
    durationMs: number;
    classifierTier?: ClassifierTier | undefined;
    classifierCategory?: string | undefined;
    guardAction?: "allow" | "confirm" | "deny" | undefined;
    truncated?: boolean | undefined;
}

export type UsageLedgerEvent = LlmUsageEvent | ToolUsageEvent;

export interface RecordLlmUsageInput {
    source: UsageSource;
    provider: string;
    baseUrl?: string | undefined;
    model: string;
    usage: TokenUsage;
    sessionId?: string | undefined;
    projectPath?: string | undefined;
    agentId?: string | undefined;
    agentMode?: "plan" | "build" | undefined;
    durationMs?: number | undefined;
    ttftMs?: number | undefined;
    stopReason?: string | undefined;
    ts?: string | undefined;
}

export interface RecordToolUsageInput {
    sessionId?: string | undefined;
    projectPath?: string | undefined;
    agentId?: string | undefined;
    agentRole?: string | undefined;
    toolName: string;
    status: "success" | "error" | "denied";
    durationMs: number;
    classifierTier?: ClassifierTier | undefined;
    classifierCategory?: string | undefined;
    guardAction?: "allow" | "confirm" | "deny" | undefined;
    truncated?: boolean | undefined;
    ts?: string | undefined;
}

const DEBOUNCE_MS = 100;
const MAX_IN_MEMORY_EVENTS = 5000;
const MONTH_FILE_RE = /^events-(\d{4}-\d{2})\.jsonl$/;

let usageDirOverride: string | null = null;
let storeVersion = 0;
const listeners = new Set<() => void>();
const inMemoryEvents: UsageLedgerEvent[] = [];

interface PendingFileQueue {
    lines: string[];
    timer: NodeJS.Timeout | null;
    inFlight: Promise<void> | null;
    unsavedBatch: string | null;
}

const pendingWrites = new Map<string, PendingFileQueue>();

function effectiveUsageDir(): string {
    return usageDirOverride ?? getUsageDir();
}

function isPersistenceEnabled(): boolean {
    if (usageDirOverride !== null) return true;
    return !process.env.VITEST && process.env.LITE_CODE_DISABLE_USAGE !== "1";
}

function monthKeyFromIso(iso: string): string {
    const parsed = new Date(iso);
    const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
}

function ledgerFileForTimestamp(iso: string, dir: string): string {
    return path.join(dir, `events-${monthKeyFromIso(iso)}.jsonl`);
}

function notifyListeners(): void {
    storeVersion++;
    for (const listener of listeners) {
        listener();
    }
}

function pushInMemory(event: UsageLedgerEvent): void {
    inMemoryEvents.push(event);
    if (inMemoryEvents.length > MAX_IN_MEMORY_EVENTS) {
        inMemoryEvents.splice(0, inMemoryEvents.length - MAX_IN_MEMORY_EVENTS);
    }
}

async function flushFileQueue(filePath: string): Promise<void> {
    const queue = pendingWrites.get(filePath);
    if (!queue) return;

    if (queue.timer) {
        clearTimeout(queue.timer);
        queue.timer = null;
    }

    if (queue.inFlight) {
        await queue.inFlight;
        if ((pendingWrites.get(filePath)?.lines.length ?? 0) > 0) {
            await flushFileQueue(filePath);
        }
        return;
    }

    if (queue.lines.length === 0) {
        if (!queue.unsavedBatch) {
            pendingWrites.delete(filePath);
        }
        return;
    }

    const batch = queue.lines.splice(0, queue.lines.length).join("");
    queue.unsavedBatch = batch;
    const run = (async () => {
        try {
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.appendFile(filePath, batch, "utf-8");
            queue.unsavedBatch = null;
        } catch (err) {
            queue.unsavedBatch = null;
            console.error(`Failed to write usage ledger ${filePath}:`, err);
        }
    })();

    queue.inFlight = run;
    try {
        await run;
    } finally {
        queue.inFlight = null;
        if (queue.lines.length > 0) {
            await flushFileQueue(filePath);
        } else if (!queue.timer && !queue.unsavedBatch) {
            pendingWrites.delete(filePath);
        }
    }
}

function enqueueLine(filePath: string, line: string): void {
    let queue = pendingWrites.get(filePath);
    if (!queue) {
        queue = { lines: [], timer: null, inFlight: null, unsavedBatch: null };
        pendingWrites.set(filePath, queue);
    }
    queue.lines.push(line);

    if (!queue.timer && !queue.inFlight) {
        queue.timer = setTimeout(() => {
            if (queue) queue.timer = null;
            void flushFileQueue(filePath);
        }, DEBOUNCE_MS);
        queue.timer.unref?.();
    }
}

/**
 * Reactive store interface for React `useSyncExternalStore`.
 */
export const usageStore = {
    getSnapshot: (): number => storeVersion,
    subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
};

/**
 * Overrides the directory used for usage ledgers (primarily for unit tests).
 */
export function setUsageDirOverride(dir: string | null): void {
    usageDirOverride = dir;
}

/**
 * Clears in-memory queues and cached events (primarily for unit tests).
 */
export function resetUsageStore(): void {
    for (const queue of pendingWrites.values()) {
        if (queue.timer) {
            clearTimeout(queue.timer);
            queue.timer = null;
        }
        queue.unsavedBatch = null;
    }
    pendingWrites.clear();
    inMemoryEvents.length = 0;
    storeVersion = 0;
    listeners.clear();
}

/**
 * Flushes all pending buffered usage writes to disk asynchronously.
 */
export async function flushUsage(): Promise<void> {
    const paths = Array.from(pendingWrites.keys());
    await Promise.all(paths.map((filePath) => flushFileQueue(filePath)));
}

/**
 * Synchronously flushes any remaining buffered usage writes on process exit.
 */
export function flushUsageSync(): void {
    for (const [filePath, queue] of pendingWrites.entries()) {
        if (queue.timer) {
            clearTimeout(queue.timer);
            queue.timer = null;
        }
        const unsaved = queue.unsavedBatch ?? "";
        queue.unsavedBatch = null;
        const queued = queue.lines.splice(0, queue.lines.length).join("");
        const batch = unsaved + queued;
        if (!batch) continue;
        try {
            fsSync.mkdirSync(path.dirname(filePath), { recursive: true });
            fsSync.appendFileSync(filePath, batch, "utf-8");
        } catch {
            // Best effort during exit; never block shutdown.
        }
    }
    pendingWrites.clear();
}

if (typeof process !== "undefined" && process.on) {
    process.on("beforeExit", () => {
        flushUsageSync();
    });
    process.on("exit", () => {
        flushUsageSync();
    });
}

/**
 * Merges a streaming `chunk.usage` update onto any earlier usage snapshot for the same call.
 */
export function coalesceTokenUsage(prev: TokenUsage | null, incoming: TokenUsage): TokenUsage {
    const promptTokens =
        typeof incoming.prompt_tokens === "number" && incoming.prompt_tokens > 0
            ? incoming.prompt_tokens
            : (prev?.prompt_tokens ?? incoming.prompt_tokens ?? 0);
    const completionTokens =
        typeof incoming.completion_tokens === "number" && incoming.completion_tokens > 0
            ? incoming.completion_tokens
            : (prev?.completion_tokens ?? incoming.completion_tokens ?? 0);
    const rawCached = incoming.cached_tokens ?? (incoming as any).prompt_tokens_details?.cached_tokens;
    const cachedTokens =
        typeof rawCached === "number" && rawCached > 0
            ? rawCached
            : (prev?.cached_tokens ?? rawCached ?? 0);
    const cacheWriteTokens =
        typeof incoming.cache_write_tokens === "number" && incoming.cache_write_tokens > 0
            ? incoming.cache_write_tokens
            : prev?.cache_write_tokens;
    const reasoningTokens =
        typeof incoming.reasoning_tokens === "number" && incoming.reasoning_tokens > 0
            ? incoming.reasoning_tokens
            : prev?.reasoning_tokens;
    const totalTokens =
        typeof incoming.total_tokens === "number" && incoming.total_tokens >= promptTokens + completionTokens
            ? incoming.total_tokens
            : promptTokens + completionTokens;
    const providerCost = incoming.provider_cost_usd ?? prev?.provider_cost_usd;

    return {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
        cached_tokens: cachedTokens,
        ...(cacheWriteTokens !== undefined ? { cache_write_tokens: cacheWriteTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoning_tokens: reasoningTokens } : {}),
        ...(providerCost !== undefined ? { provider_cost_usd: providerCost } : {}),
    };
}

/**
 * Normalizes, prices, buffers, and broadcasts a single LLM usage event.
 */
export function recordLlmUsage(input: RecordLlmUsageInput): LlmUsageEvent {
    const ts = input.ts ?? new Date().toISOString();
    const promptTotal = Math.max(0, Number(input.usage.prompt_tokens) || 0);
    const tokensOut = Math.max(0, Number(input.usage.completion_tokens) || 0);
    const tokensCacheRead = Math.max(0, Number(input.usage.cached_tokens) || 0);
    const tokensCacheWrite = Math.max(0, Number(input.usage.cache_write_tokens) || 0);
    const tokensIn = Math.max(0, promptTotal - tokensCacheRead - tokensCacheWrite);
    const tokensReasoning =
        typeof input.usage.reasoning_tokens === "number" && input.usage.reasoning_tokens > 0
            ? input.usage.reasoning_tokens
            : undefined;

    const cost = calculateUsageCost({
        model: input.model,
        provider: input.provider,
        baseUrl: input.baseUrl,
        usage: input.usage,
    });

    const event: LlmUsageEvent = {
        v: 1,
        kind: "llm",
        ts,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
        source: input.source,
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.agentMode ? { agentMode: input.agentMode } : {}),
        provider: input.provider || "unknown",
        model: input.model || "unknown",
        tokensIn,
        tokensOut,
        tokensCacheRead,
        tokensCacheWrite,
        ...(tokensReasoning !== undefined ? { tokensReasoning } : {}),
        ...(cost.costUsd !== undefined ? { costUsd: cost.costUsd } : {}),
        ...(cost.cacheSavingsUsd > 0 ? { cacheSavingsUsd: cost.cacheSavingsUsd } : {}),
        costSource: cost.costSource,
        ...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
            ? { durationMs: Math.max(0, Math.round(input.durationMs)) }
            : {}),
        ...(typeof input.ttftMs === "number" && Number.isFinite(input.ttftMs)
            ? { ttftMs: Math.max(0, Math.round(input.ttftMs)) }
            : {}),
        ...(input.stopReason ? { stopReason: input.stopReason } : {}),
    };

    if (isPersistenceEnabled()) {
        enqueueLine(ledgerFileForTimestamp(ts, effectiveUsageDir()), JSON.stringify(event) + "\n");
    } else {
        pushInMemory(event);
    }
    notifyListeners();
    return event;
}

/**
 * Buffers and broadcasts a single tool execution / classifier guard event.
 */
export function recordToolUsage(input: RecordToolUsageInput): ToolUsageEvent {
    const ts = input.ts ?? new Date().toISOString();
    const event: ToolUsageEvent = {
        v: 1,
        kind: "tool",
        ts,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.agentRole ? { agentRole: input.agentRole } : {}),
        toolName: input.toolName,
        status: input.status,
        durationMs: Math.max(0, Math.round(Number(input.durationMs) || 0)),
        ...(input.classifierTier ? { classifierTier: input.classifierTier } : {}),
        ...(input.classifierCategory ? { classifierCategory: input.classifierCategory } : {}),
        ...(input.guardAction ? { guardAction: input.guardAction } : {}),
        ...(input.truncated ? { truncated: true } : {}),
    };

    if (isPersistenceEnabled()) {
        enqueueLine(ledgerFileForTimestamp(ts, effectiveUsageDir()), JSON.stringify(event) + "\n");
    } else {
        pushInMemory(event);
    }
    notifyListeners();
    return event;
}

function monthKeyWithMargin(date: Date): string {
    const shifted = new Date(date.getTime() - 24 * 60 * 60 * 1000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
}

/**
 * Reads ledger events across monthly JSONL files matching the requested filters.
 */
export async function readUsageEvents(options?: {
    since?: Date | undefined;
    sessionId?: string | undefined;
}): Promise<UsageLedgerEvent[]> {
    const sinceMs = options?.since?.getTime();
    const sessionId = options?.sessionId;

    const filterEvent = (event: UsageLedgerEvent): boolean => {
        if (sessionId && event.sessionId !== sessionId) return false;
        const tsMs = Date.parse(event.ts);
        if (Number.isNaN(tsMs)) return false;
        if (sinceMs !== undefined && tsMs < sinceMs) return false;
        return true;
    };

    if (!isPersistenceEnabled()) {
        return inMemoryEvents.filter(filterEvent).sort((a, b) => a.ts.localeCompare(b.ts));
    }

    await flushUsage();

    const dir = effectiveUsageDir();
    let entries: string[];
    try {
        entries = await fs.readdir(dir);
    } catch {
        return [];
    }

    // Pad by -1 day in UTC so local midnight boundaries around month edges are always included.
    const minMonthKey = options?.since ? monthKeyWithMargin(options.since) : undefined;

    const matchingFiles = entries
        .map((name) => {
            const match = MONTH_FILE_RE.exec(name);
            return match ? { name, monthKey: match[1]! } : null;
        })
        .filter((item): item is { name: string; monthKey: string } => {
            if (!item) return false;
            if (minMonthKey && item.monthKey < minMonthKey) return false;
            return true;
        })
        .sort((a, b) => a.monthKey.localeCompare(b.monthKey));

    const results: UsageLedgerEvent[] = [];
    for (const file of matchingFiles) {
        let raw: string;
        try {
            raw = await fs.readFile(path.join(dir, file.name), "utf-8");
        } catch {
            continue;
        }
        for (const line of raw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const parsed = JSON.parse(line);
                if (!parsed || typeof parsed !== "object") continue;
                if (parsed.kind !== "llm" && parsed.kind !== "tool") continue;
                const event = parsed as UsageLedgerEvent;
                if (filterEvent(event)) {
                    results.push(event);
                }
            } catch {
                // Skip malformed lines cleanly.
            }
        }
    }

    results.sort((a, b) => a.ts.localeCompare(b.ts));
    return results;
}

/**
 * Exports aggregated usage statistics or raw events as a JSON snapshot under the usage directory.
 */
export async function exportUsageSnapshot(data: unknown): Promise<string> {
    const targetDir = effectiveUsageDir();
    await fs.mkdir(targetDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const targetPath = path.join(targetDir, `export-${stamp}.json`);
    await fs.writeFile(targetPath, JSON.stringify(data, null, 2), "utf-8");
    return targetPath;
}
