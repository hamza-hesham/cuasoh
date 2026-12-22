import type { ChatChunk, ChatMessage, OutOfBandReasoningField, ReasoningDetail } from "./types.js";
import { getInterleavedField, isOpenAIEndpoint, isOpenRouter, type ModelReasoningSpec } from "../helpers/models.js";
import { ThinkTagParser } from "./thinkTagParser.js";

export const OUT_OF_BAND_REASONING_FIELDS = [
    "reasoning_content",
    "reasoning",
    "thought",
] as const satisfies readonly OutOfBandReasoningField[];

const RESERVED_MESSAGE_FIELDS = new Set([
    "role",
    "content",
    "tool_calls",
    "tool_call_id",
    "name",
    "reasoning_details",
    "think_tag",
    "__proto__",
    "constructor",
    "prototype",
]);

export function isOutOfBandReasoningField(value: unknown): value is OutOfBandReasoningField {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed === value && !RESERVED_MESSAGE_FIELDS.has(trimmed);
}

/**
 * Endpoints that emit reasoning tokens on output (e.g. `reasoning` or `thought`)
 * but reject out-of-band reasoning properties on incoming assistant messages.
 */
export function isStrictNoReasoningInputEndpoint(baseUrl: string, providerName?: string): boolean {
    const lowerProvider = providerName?.toLowerCase().trim() ?? "";
    const lowerUrl = baseUrl.toLowerCase();
    if (lowerProvider === "groq" || lowerUrl.includes("api.groq.com")) {
        return true;
    }
    if (
        lowerProvider === "gemini" ||
        lowerProvider === "google" ||
        lowerUrl.includes("generativelanguage.googleapis.com")
    ) {
        return true;
    }
    return false;
}

/**
 * Endpoints hosted by Z.ai / ZhipuAI (BigModel) where preserved thinking is controlled
 * via the native `thinking: { type: "enabled", clear_thinking: false }` request parameter.
 */
export function isZhipuEndpoint(baseUrl: string, providerName?: string): boolean {
    const lowerProvider = providerName?.toLowerCase().trim() ?? "";
    const lowerUrl = baseUrl.toLowerCase();
    if (
        lowerProvider === "zai" ||
        lowerProvider === "z-ai" ||
        lowerProvider === "zai-coding-plan" ||
        lowerProvider === "zhipu" ||
        lowerProvider === "zhipuai" ||
        lowerProvider === "zhipuai-coding-plan"
    ) {
        return true;
    }
    return lowerUrl.includes("api.z.ai") || lowerUrl.includes("open.bigmodel.cn");
}

export type PreservedReasoningMode =
    | { kind: "openrouter" }
    | {
        kind: "compat";
        defaultField: OutOfBandReasoningField;
        requireReasoningContentOnToolCalls: boolean;
    };

/**
 * Resolves how preserved reasoning should be passed back across conversation turns
 * for an OpenAI-compatible chat request.
 * Returns `undefined` when thinking is disabled or when targeting endpoints that reject reasoning pass-back.
 */
export function resolvePreservedReasoningMode(options: {
    baseUrl: string;
    providerName?: string | undefined;
    spec: ModelReasoningSpec;
    thinking?: boolean | undefined;
}): PreservedReasoningMode | undefined {
    if (options.thinking === false) return undefined;
    if (isOpenRouter(options.baseUrl, options.providerName)) {
        return { kind: "openrouter" };
    }
    if (isOpenAIEndpoint(options.baseUrl) || isStrictNoReasoningInputEndpoint(options.baseUrl, options.providerName)) {
        return undefined;
    }
    const rawSpecField = getInterleavedField(options.spec.interleaved);
    const specField = isOutOfBandReasoningField(rawSpecField) ? rawSpecField : undefined;
    return {
        kind: "compat",
        defaultField: specField ?? "reasoning_content",
        requireReasoningContentOnToolCalls: specField === "reasoning_content",
    };
}

/**
 * Attaches preserved reasoning fields onto an outgoing assistant message payload.
 */
export function attachPreservedReasoning(
    param: Record<string, unknown>,
    m: ChatMessage,
    mode: PreservedReasoningMode,
    requireReasoningContent: boolean
): void {
    const details = m.metadata?.reasoningDetails;
    if (details && details.length > 0) {
        param.reasoning_details = details;
        return;
    }

    if (m.thinking) {
        if (m.metadata?.reasoningField === "think_tag") {
            param.content = `<think>${m.thinking}</think>${m.content || ""}`;
            return;
        }
        if (mode.kind === "openrouter") {
            param.reasoning = m.thinking;
            return;
        }
        const field: OutOfBandReasoningField = isOutOfBandReasoningField(m.metadata?.reasoningField)
            ? m.metadata.reasoningField
            : mode.defaultField;
        param[field] = m.thinking;
        return;
    }

    // Strict thinking endpoints (e.g. DeepSeek) reject tool-call assistant messages missing reasoning_content.
    if (mode.kind === "compat" && m.tool_calls && requireReasoningContent) {
        param.reasoning_content = "";
    }
}

/**
 * Extracts readable text from an OpenRouter `reasoning_details` delta array.
 * Used only as a display fallback when string reasoning deltas are absent.
 */
export function extractReasoningDetailsText(deltas: unknown): string {
    if (!Array.isArray(deltas)) return "";
    let text = "";
    for (const item of deltas) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        if (typeof entry.text === "string" && entry.text) {
            text += entry.text;
        } else if (typeof entry.summary === "string" && entry.summary) {
            text += entry.summary;
        }
    }
    return text;
}

const APPENDABLE_DETAIL_KEYS = new Set(["text", "summary", "data"]);

/**
 * Accumulates streamed OpenRouter `reasoning_details` delta blocks into complete entries.
 */
export class ReasoningDetailsAccumulator {
    private entries: ReasoningDetail[] = [];
    private emitted = false;

    private findMatchingEntry(item: Record<string, unknown>): ReasoningDetail | undefined {
        const itemType = typeof item.type === "string" ? item.type : undefined;
        const itemId = typeof item.id === "string" && item.id.length > 0 ? item.id : undefined;
        const itemIndex = typeof item.index === "number" ? item.index : undefined;

        const matchesType = (entry: ReasoningDetail) => !itemType || !entry.type || entry.type === itemType;
        const matchesId = (entry: ReasoningDetail) => !itemId || !entry.id || entry.id === itemId;
        const matchesIndex = (entry: ReasoningDetail) =>
            itemIndex === undefined || entry.index === undefined || entry.index === itemIndex;

        if (itemId) {
            const byId = this.entries.find(
                (entry) => entry.id === itemId && matchesType(entry) && matchesIndex(entry)
            );
            if (byId) return byId;
        }

        if (itemIndex !== undefined) {
            for (let i = this.entries.length - 1; i >= 0; i--) {
                const entry = this.entries[i]!;
                if (entry.index === itemIndex && matchesType(entry) && matchesId(entry)) {
                    return entry;
                }
            }
            return undefined;
        }

        if (itemId) {
            return undefined;
        }

        if (itemType === "reasoning.text" || itemType === "reasoning.summary") {
            const last = this.entries.at(-1);
            if (last && last.type === itemType && last.index === undefined && !last.id) {
                return last;
            }
        }
        return undefined;
    }

    private mergeEntry(existing: ReasoningDetail, item: Record<string, unknown>): void {
        for (const [key, value] of Object.entries(item)) {
            if (value === undefined) continue;
            if (APPENDABLE_DETAIL_KEYS.has(key) && typeof value === "string") {
                const prev = typeof existing[key] === "string" ? (existing[key] as string) : "";
                existing[key] = prev + value;
                continue;
            }
            if (value === null && existing[key] !== undefined && existing[key] !== null) {
                continue;
            }
            existing[key] = value;
        }
    }

    processDeltas(deltas?: unknown): void {
        if (!Array.isArray(deltas)) return;
        for (const rawItem of deltas) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as Record<string, unknown>;
            const existing = this.findMatchingEntry(item);
            if (existing) {
                this.mergeEntry(existing, item);
            } else {
                const created = {} as ReasoningDetail;
                this.mergeEntry(created, item);
                this.entries.push(created);
            }
        }
    }

    finalize(): ReasoningDetail[] | undefined {
        if (this.emitted || this.entries.length === 0) return undefined;
        this.emitted = true;
        return this.entries.map((entry) => ({ ...entry }));
    }
}

/**
 * Coordinates out-of-band reasoning fields, `reasoning_details` blocks, and inline `<think>` tags
 * across streamed OpenAI-compatible deltas.
 */
export class StreamReasoningParser {
    private readonly probeFields: readonly OutOfBandReasoningField[];
    private readonly detailsAccumulator = new ReasoningDetailsAccumulator();
    private readonly thinkTagParser = new ThinkTagParser();
    private hasDeltaReasoning = false;

    constructor(preferredField?: string) {
        this.probeFields = isOutOfBandReasoningField(preferredField)
            ? [preferredField, ...OUT_OF_BAND_REASONING_FIELDS.filter((f) => f !== preferredField)]
            : OUT_OF_BAND_REASONING_FIELDS;
    }

    processDelta(delta: any): Pick<ChatChunk, "thinking" | "reasoningField" | "content"> {
        const out: Pick<ChatChunk, "thinking" | "reasoningField" | "content"> = {};
        const wasDeltaReasoning = this.hasDeltaReasoning;
        let detected: { text: string; field: OutOfBandReasoningField } | undefined;

        for (const field of this.probeFields) {
            const val = delta?.[field];
            if (typeof val === "string" && val) {
                detected = { text: val, field };
                break;
            }
        }

        if (Array.isArray(delta?.reasoning_details) && delta.reasoning_details.length > 0) {
            this.detailsAccumulator.processDeltas(delta.reasoning_details);
            this.hasDeltaReasoning = true;
            if (!detected) {
                const extracted = extractReasoningDetailsText(delta.reasoning_details);
                if (extracted) {
                    detected = { text: extracted, field: "reasoning" };
                }
            }
        }

        if (detected) {
            this.hasDeltaReasoning = true;
            out.thinking = detected.text;
            out.reasoningField = detected.field;
        }

        if (!wasDeltaReasoning && this.hasDeltaReasoning) {
            const flushed = this.thinkTagParser.flush();
            if (flushed.thinking) {
                out.thinking = flushed.thinking + (out.thinking || "");
                out.reasoningField ??= "think_tag";
            }
            if (flushed.content) {
                out.content = flushed.content;
            }
        }

        if (delta?.content) {
            if (this.hasDeltaReasoning) {
                out.content = (out.content || "") + delta.content;
            } else {
                const parsed = this.thinkTagParser.feed(delta.content);
                if (parsed.thinking) {
                    out.thinking = parsed.thinking;
                    out.reasoningField = "think_tag";
                }
                if (parsed.content) {
                    out.content = parsed.content;
                }
            }
        }

        return out;
    }

    finalizeDetails(): ReasoningDetail[] | undefined {
        return this.detailsAccumulator.finalize();
    }

    flushThinkTags(): Pick<ChatChunk, "thinking" | "reasoningField" | "content"> | undefined {
        if (this.hasDeltaReasoning) return undefined;
        const flushed = this.thinkTagParser.flush();
        const chunk: Pick<ChatChunk, "thinking" | "reasoningField" | "content"> = {};
        if (flushed.thinking) {
            chunk.thinking = flushed.thinking;
            chunk.reasoningField = "think_tag";
        }
        if (flushed.content) {
            chunk.content = flushed.content;
        }
        return chunk.thinking || chunk.content ? chunk : undefined;
    }
}
