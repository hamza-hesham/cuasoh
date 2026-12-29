import { diffLines } from "diff";
import type { ToolResult } from "../tools/types.js";
import type { SessionFlag } from "../state/sessions.js";
import type {
    HeadlessRunResult,
    HeadlessRuntimeInfo,
    RecordedConfirmation,
} from "./types.js";

const PRIMARY_ARG_KEYS = new Set([
    "command",
    "filePath",
    "dirPath",
    "pattern",
    "directory",
    "action",
    "task_id",
    "role",
    "permissions",
    "ids",
    "id",
    "name",
    "mode",
    "seconds",
]);

const SECONDARY_ARG_KEYS = new Set([
    "startLine",
    "endLine",
    "cwd",
    "background",
    "persist",
    "timeout",
    "recursive",
    "caseInsensitive",
    "after",
]);

const PAYLOAD_ARG_KEYS = new Set([
    "content",
    "diff",
    "prompt",
    "description",
    "updates",
    "input",
    "questions",
]);

const PATH_LIKE_ARG_KEYS = new Set([
    "command",
    "filePath",
    "dirPath",
    "cwd",
    "directory",
    "path",
]);

function getArgPriority(key: string): number {
    if (PRIMARY_ARG_KEYS.has(key)) return 0;
    if (SECONDARY_ARG_KEYS.has(key)) return 1;
    if (PAYLOAD_ARG_KEYS.has(key)) return 3;
    return 2;
}

export function formatCharCount(count: number): string {
    if (count < 1000) return `${count}`;
    if (count < 1_000_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K`;
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return "0ms";
    if (ms < 1000) return `${Math.round(ms)}ms`;
    if (ms < 60_000) {
        const seconds = ms / 1000;
        return `${seconds.toFixed(ms < 10_000 ? 2 : 1)}s`;
    }
    const mins = Math.floor(ms / 60_000);
    const secs = ((ms % 60_000) / 1000).toFixed(1);
    return `${mins}m ${secs}s`;
}

function formatStringArg(value: string, maxChars: number): string {
    if (value.length <= maxChars) {
        return JSON.stringify(value);
    }
    const clipped = `${value.slice(0, Math.max(1, maxChars - 3))}...`;
    const isMultiline = value.includes("\n") || value.includes("\r");
    if (isMultiline) {
        const lineCount = value.split(/\r?\n/).length;
        return `${JSON.stringify(clipped)} (${lineCount} lines, ${formatCharCount(value.length)} chars)`;
    }
    return `${JSON.stringify(clipped)} (${formatCharCount(value.length)} chars)`;
}

type DiffBlock = { oldContent: string; newContent: string };

function formatEditDiffArg(value: unknown): string | undefined {
    let parsed: unknown = value;
    if (typeof parsed === "string") {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return undefined;
        }
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const validDiffs = list.filter(
        (item): item is DiffBlock =>
            item !== null &&
            typeof item === "object" &&
            typeof (item as DiffBlock).oldContent === "string" &&
            typeof (item as DiffBlock).newContent === "string"
    );
    if (validDiffs.length === 0) {
        return undefined;
    }

    let added = 0;
    let removed = 0;
    for (const block of validDiffs) {
        for (const change of diffLines(block.oldContent, block.newContent)) {
            if (change.added) added += change.count ?? 0;
            if (change.removed) removed += change.count ?? 0;
        }
    }
    const count = validDiffs.length;
    return `[${count} ${count === 1 ? "edit" : "edits"}: +${added}/-${removed} lines]`;
}

function formatWriteContentArg(value: string): string {
    if (value.length <= 100 && !value.includes("\n") && !value.includes("\r")) {
        return JSON.stringify(value);
    }
    const lineCount = value.length === 0 ? 0 : value.split(/\r?\n/).length;
    const preview = value.length > 80 ? `${value.slice(0, 77)}...` : value;
    return `${JSON.stringify(preview)} (${lineCount} ${lineCount === 1 ? "line" : "lines"}, ${formatCharCount(value.length)} chars)`;
}

function formatAskUserQuestionsArg(value: unknown): string | undefined {
    let parsed: unknown = value;
    if (typeof parsed === "string") {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return undefined;
        }
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "question" in parsed) {
        parsed = [parsed];
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
        return undefined;
    }
    const firstQ = typeof parsed[0]?.question === "string" ? parsed[0].question.trim() : "";
    const countLabel = `${parsed.length} ${parsed.length === 1 ? "question" : "questions"}`;
    if (!firstQ) {
        return `[${countLabel}]`;
    }
    const clipped = firstQ.length > 80 ? `${firstQ.slice(0, 77)}...` : firstQ;
    return `[${countLabel}: ${JSON.stringify(clipped)}]`;
}

function formatGenericArgValue(key: string, value: unknown): string {
    if (typeof value === "string") {
        const maxChars = PATH_LIKE_ARG_KEYS.has(key) ? 240 : 160;
        return formatStringArg(value, maxChars);
    }
    if (value === null || typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    let serialized: string;
    try {
        serialized = JSON.stringify(value) ?? String(value);
    } catch {
        serialized = String(value);
    }
    if (serialized.length > 160) {
        return `${serialized.slice(0, 157)}... (${formatCharCount(serialized.length)} chars)`;
    }
    return serialized;
}

export function formatToolArgs(toolName: string, args?: Record<string, any>): string {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
        return "";
    }

    const entries = Object.entries(args)
        .filter(([, value]) => value !== undefined)
        .map(([key, value], index) => ({ key, value, index }));

    if (entries.length === 0) {
        return "";
    }

    entries.sort((a, b) => {
        const diff = getArgPriority(a.key) - getArgPriority(b.key);
        return diff !== 0 ? diff : a.index - b.index;
    });

    return entries
        .map(({ key, value }) => {
            let formatted: string | undefined;
            if (toolName === "edit_file" && key === "diff") {
                formatted = formatEditDiffArg(value);
            } else if (toolName === "write_file" && key === "content" && typeof value === "string") {
                formatted = formatWriteContentArg(value);
            } else if (toolName === "ask_user" && key === "questions") {
                formatted = formatAskUserQuestionsArg(value);
            }
            if (formatted === undefined) {
                formatted = formatGenericArgValue(key, value);
            }
            return `${key}=${formatted}`;
        })
        .join(" ");
}

export function formatVerboseRunnerStart(info: HeadlessRuntimeInfo): string {
    const autoLabel = info.skipPermissions
        ? "skip-permissions"
        : info.autoAcceptEdits
          ? "on"
          : "off";
    return `[runner] session=${info.sessionId} provider=${info.providerName} model=${info.model} mode=${info.agentMode} auto=${autoLabel} root=${info.rootPath}`;
}

export function formatVerboseToolStart(toolName: string, args?: Record<string, any>): string {
    const formattedArgs = formatToolArgs(toolName, args);
    return formattedArgs ? `[tool:start] ${toolName} ${formattedArgs}` : `[tool:start] ${toolName}`;
}

export function formatVerboseToolComplete(toolName: string, result: ToolResult): string {
    const meta = result.metadata;
    const details: string[] = [result.status];

    if (meta?.durationMs !== undefined) {
        details.push(formatDuration(meta.durationMs));
    }
    if (meta?.exitCode !== undefined) {
        details.push(`exit=${meta.exitCode}`);
    }

    const gv = meta?.guardVerdict;
    if (gv) {
        const tier = gv.tier ?? meta?.classifierTier;
        const category = gv.category ?? meta?.classifierCategory;
        const isDefaultUnguardedAllow =
            gv.action === "allow" && !tier && !category && !gv.reason;
        if (!isDefaultUnguardedAllow) {
            const prob = gv.probability !== undefined ? ` (p=${gv.probability.toFixed(2)})` : "";
            details.push(
                `guard=${gv.action}${tier ? `/${tier}` : ""}${category ? `:${category}` : ""}${prob}`
            );
        }
    } else if (meta?.classifierTier || meta?.classifierCategory) {
        details.push(
            `guard=${meta.classifierTier ?? "unknown"}${meta.classifierCategory ? `:${meta.classifierCategory}` : ""}`
        );
    }

    if (meta?.isImage) {
        const dims =
            meta.imageWidth && meta.imageHeight ? ` ${meta.imageWidth}x${meta.imageHeight}` : "";
        details.push(`image${meta.imageMediaType ? ` ${meta.imageMediaType}` : ""}${dims}`);
    }

    if (meta?.truncated) {
        const lenDiff =
            meta.originalLength != null
                ? ` ${formatCharCount(meta.originalLength)}->${formatCharCount((result.content ?? "").length)}`
                : "";
        const spill = meta.spillPath ? ` spill=${meta.spillPath}` : "";
        details.push(`truncated${lenDiff}${spill}`);
    }

    let rawContent = result.content ?? "";
    if (toolName === "run_shell" || toolName === "run_command") {
        rawContent = rawContent.replace(/^Exit Code:\s*-?\d+\r?\nOutput:\r?\n/, "");
    }
    const trimmed = rawContent.trim();

    let preview = "";
    if (trimmed.length > 0) {
        const lines = trimmed.split(/\r?\n/);
        const firstNonEmpty = lines.find(line => line.trim().length > 0) ?? "";
        const normalized = firstNonEmpty.replace(/\t/g, "  ").trim();
        const maxPreviewChars = result.status === "success" ? 180 : 240;
        const clipped = normalized.length > maxPreviewChars;
        const linePreview = clipped
            ? `${normalized.slice(0, maxPreviewChars - 3)}...`
            : normalized;

        if (lines.length > 1) {
            const extraLines = lines.length - 1;
            preview = `${linePreview} (+${extraLines} ${extraLines === 1 ? "line" : "lines"}, ${formatCharCount(trimmed.length)} chars)`;
        } else if (clipped) {
            preview = `${linePreview} (${formatCharCount(trimmed.length)} chars)`;
        } else {
            preview = linePreview;
        }
    }

    return `[tool:done] ${toolName} (${details.join(", ")})${preview ? ` -> ${preview}` : ""}`;
}

export function formatVerboseConfirmation(confirmation: RecordedConfirmation): string {
    const formattedArgs = formatToolArgs(confirmation.toolName, confirmation.args);
    const extras: string[] = [];
    if (confirmation.tier) extras.push(`tier=${confirmation.tier}`);
    if (confirmation.category) extras.push(`category=${confirmation.category}`);
    if (confirmation.targetDir) {
        extras.push(`targetDir=${JSON.stringify(confirmation.targetDir)}`);
    }
    if (confirmation.reason) {
        extras.push(`reason=${formatStringArg(confirmation.reason, 160)}`);
    }
    const argPart = formattedArgs ? ` ${formattedArgs}` : "";
    const extraPart = extras.length > 0 ? ` [${extras.join(" ")}]` : "";
    return `[confirm] ${confirmation.toolName}${argPart}: ${String(confirmation.decision)} (${confirmation.approved ? "approved" : "denied"})${extraPart}`;
}

export function formatVerboseUsage(
    step: number,
    usage: {
        prompt_tokens?: number | undefined;
        completion_tokens?: number | undefined;
        total_tokens?: number | undefined;
        cached_tokens?: number | undefined;
    }
): string {
    const inTok = Number(usage?.prompt_tokens) || 0;
    const outTok = Number(usage?.completion_tokens) || 0;
    const cachedTok = Number(usage?.cached_tokens) || 0;
    const totalTok =
        usage?.total_tokens !== undefined ? Number(usage.total_tokens) || 0 : inTok + outTok;
    const cachedPart = cachedTok > 0 ? ` cached=${cachedTok}` : "";
    return `[usage] step ${step}: in=${inTok} out=${outTok}${cachedPart} total=${totalTok}`;
}

export function formatVerboseRetry(
    attempt: number,
    maxRetries: number,
    delayMs: number,
    error: string
): string {
    return `[retry] attempt ${attempt}/${maxRetries} in ${formatDuration(delayMs)}: ${formatStringArg(error, 200)}`;
}

export function formatVerboseFlag(flag: SessionFlag): string {
    if (flag.subtype === "compaction") {
        const tokensPart = flag.tokens != null ? ` tokens=${flag.tokens}` : "";
        return `[flag] compaction trigger=${flag.trigger ?? "system"}${tokensPart}`;
    }
    const pct = flag.contextLength > 0 ? Math.round((flag.tokens / flag.contextLength) * 100) : 0;
    return `[flag] context_level ${flag.tokens}/${flag.contextLength} (${pct}%)`;
}

export function formatVerboseRunSummary(
    result: HeadlessRunResult,
    stats: { steps: number; durationMs: number }
): string {
    const parts: string[] = [
        `status=${result.status}`,
        `steps=${stats.steps}`,
        `tools=${result.toolResults.length}`,
        `duration=${formatDuration(stats.durationMs)}`,
    ];
    if (result.confirmations.length > 0) {
        parts.push(`confirmations=${result.confirmations.length}`);
    }
    if (result.usage) {
        const cachedPart = result.usage.cached_tokens
            ? ` cached=${result.usage.cached_tokens}`
            : "";
        parts.push(
            `tokens=${result.usage.total_tokens} (in=${result.usage.prompt_tokens} out=${result.usage.completion_tokens}${cachedPart})`
        );
    }
    return `[done] ${parts.join(" ")}`;
}
