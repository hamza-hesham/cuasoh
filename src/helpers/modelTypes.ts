import type { ModelPurpose, ModelType } from "../providers/types.js";

const RAW_TYPE_MAP: Record<string, ModelType> = {
    decision: "decision",
    decisions: "decision",
    evaluation: "decision",
    systemone: "decision",
    "system_one": "decision",
    chat: "chat",
    language: "chat",
    completion: "chat",
    text: "chat",
    embedding: "embedding",
    embeddings: "embedding",
    rerank: "rerank",
    reranking: "rerank",
    image: "image",
    video: "video",
    audio: "audio",
    speech: "audio",
    transcription: "audio",
    realtime: "audio",
};

/**
 * Normalizes a raw provider type/mode string into a canonical `ModelType`.
 */
export function normalizeRawModelType(rawType: unknown): ModelType | undefined {
    if (typeof rawType !== "string") return undefined;
    const norm = rawType.trim().toLowerCase();
    if (!norm) return undefined;
    return RAW_TYPE_MAP[norm] ?? "other";
}

function toStringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const filtered = value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    return filtered.length > 0 ? filtered : undefined;
}

function inferFromOutputModalities(modalities: string[]): ModelType | undefined {
    const lower = modalities.map((m) => m.toLowerCase());
    if (lower.includes("decisions") || lower.includes("decision")) return "decision";
    if (lower.includes("embeddings") || lower.includes("embedding")) return "embedding";
    if (lower.includes("rerank") || lower.includes("reranking")) return "rerank";
    if (lower.includes("text")) return "chat";
    if (lower.includes("image")) return "image";
    if (lower.includes("video")) return "video";
    if (lower.includes("audio") || lower.includes("speech") || lower.includes("transcription")) {
        return "audio";
    }
    return undefined;
}

/**
 * Extracts normalized `modelType` and `outputModalities` from heterogeneous
 * `/v1/models`, `models.dev`, LiteLLM, or Ollama model metadata payloads.
 */
export function inferModelType(raw: unknown): {
    modelType?: ModelType;
    outputModalities?: string[];
} {
    if (!raw || typeof raw !== "object") return {};
    const record = raw as Record<string, any>;

    const outputModalities =
        toStringArray(record.architecture?.output_modalities) ??
        toStringArray(record.modalities?.output);

    // 1. Explicit type/mode fields take precedence (models.dev decision models often list modalities.output=["text"] alongside type="decision").
    const explicitType =
        normalizeRawModelType(record.type) ??
        normalizeRawModelType(record.model_info?.mode) ??
        normalizeRawModelType(record.mode);

    if (explicitType) {
        return {
            modelType: explicitType,
            ...(outputModalities ? { outputModalities } : {}),
        };
    }

    // 2. OpenRouter / gateway output_modalities.
    if (outputModalities) {
        const inferred = inferFromOutputModalities(outputModalities);
        if (inferred) {
            return { modelType: inferred, outputModalities };
        }
    }

    // 3. Ollama capabilities array (e.g. ["embedding"], ["decisions"], ["completion"]).
    const capabilities = toStringArray(record.capabilities);
    if (capabilities) {
        for (const cap of capabilities) {
            const mapped = normalizeRawModelType(cap);
            if (mapped && mapped !== "other") {
                return { modelType: mapped };
            }
        }
    }

    return outputModalities ? { outputModalities } : {};
}

/**
 * Filters a list of models according to the requested selection purpose:
 * - `chat`: keeps `chat` and untyped models, excluding specialized non-chat models (`decision`, `embedding`, `image`, etc.).
 * - `decision`: returns `decision` models when any are explicitly tagged; otherwise falls back to untyped models
 *   (so providers without `/v1/models` type metadata like Ollama or TypeSafe still work), excluding known non-decision types.
 * - `all` or undefined: returns all models unfiltered.
 */
export function filterModelsByPurpose<T extends { modelType?: ModelType | undefined }>(
    models: readonly T[],
    purpose?: ModelPurpose,
): T[] {
    if (!purpose || purpose === "all") {
        return [...models];
    }

    if (purpose === "chat") {
        return models.filter((m) => !m.modelType || m.modelType === "chat");
    }

    // purpose === "decision"
    const explicitDecisions = models.filter((m) => m.modelType === "decision");
    if (explicitDecisions.length > 0) {
        return explicitDecisions;
    }

    return models.filter((m) => !m.modelType);
}
