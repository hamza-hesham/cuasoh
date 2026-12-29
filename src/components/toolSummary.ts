import { collapseWhitespace } from "./taskFormat.js";

export function formatChars(count: number): string {
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
    if (count >= 1_000) return `${Math.round(count / 1_000)}K`;
    return `${count}`;
}

function clampText(text: string, max: number): string {
    if (!text || max <= 0) return "";
    if (text.length <= max) return text;
    return max <= 3 ? text.slice(0, max) : text.slice(0, max - 3) + "...";
}

export function truncateSingleLine(str: string, max: number): string {
    return clampText(collapseWhitespace(str.split("\n")[0] || ""), max);
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
    return `${count} ${count === 1 ? singular : plural}`;
}

export interface CompactToolSummaryInput {
    toolName: string;
    status: "success" | "error" | "denied";
    content: string;
    truncated?: boolean | undefined;
    meta?: Record<string, unknown> | undefined;
    maxLength?: number | undefined;
}

/**
 * Returns a short, non-redundant outcome snippet for the collapsed single-line
 * tool call row on success, or `""` when the row already says enough (e.g.
 * `edit_file` with 1 edit and `+3 -1`). Errors and denials are rendered on a
 * separate `└` detail line instead.
 */
export function formatToolResultSummary({
    toolName,
    status,
    content,
    truncated,
    meta,
    maxLength = 48,
}: CompactToolSummaryInput): string {
    if (status !== "success") return "";
    const safeMeta = meta ?? {};

    switch (toolName) {
        case "read_file": {
            if (safeMeta.isImage) {
                const w = safeMeta.imageWidth;
                const h = safeMeta.imageHeight;
                return typeof w === "number" && typeof h === "number" ? `image ${w}×${h}` : "image";
            }
            const firstLine = content.split("\n")[0] || "";
            const match = firstLine.match(/^file: .+ \| lines: (\d+)-(\d+) of (\d+\+?)/);
            if (!match) return "";
            const start = Number(match[1]);
            const end = Number(match[2]);
            const total = match[3]!;
            if (start === 0 && end === 0 && total === "0") return "empty";
            const count = end - start + 1;
            if (start === 1 && !total.endsWith("+") && end === Number(total)) {
                return pluralize(count, "line");
            }
            return `${pluralize(count, "line")} of ${total}`;
        }

        case "list_directory": {
            if (content.trim() === "Directory is empty") return "empty";
            if (truncated) return "";
            const count = content.split("\n").filter((l) => l.trim().length > 0).length;
            return count > 0 ? pluralize(count, "item") : "";
        }

        case "grep": {
            if (safeMeta.skippedBinary) return "binary skipped";
            const matchCount = safeMeta.matchCount;
            if (typeof matchCount === "number") {
                if (matchCount === 0) return "no matches";
                const countText = `${matchCount}${safeMeta.matchesTruncated ? "+" : ""} ${matchCount === 1 ? "match" : "matches"}`;
                const filesMatched = safeMeta.filesMatched;
                if (typeof filesMatched === "number" && filesMatched > 1) {
                    return `${countText} · ${pluralize(filesMatched, "file")}`;
                }
                return countText;
            }
            if (/^No matches found\b/i.test(content)) return "no matches";
            return "";
        }

        case "edit_file": {
            const editsApplied = safeMeta.editsApplied;
            if (typeof editsApplied === "number" && editsApplied > 1) {
                return pluralize(editsApplied, "edit");
            }
            return "";
        }

        case "write_file": {
            const parts: string[] = [];
            if (typeof safeMeta.created === "boolean") {
                parts.push(safeMeta.created ? "created" : "overwrote");
            }
            if (typeof safeMeta.linesWritten === "number") {
                parts.push(pluralize(safeMeta.linesWritten, "line"));
            }
            return parts.join(" · ");
        }

        case "create_directory":
            return safeMeta.created === false ? "exists" : "created";

        case "delete_file":
            return "deleted";

        case "run_shell":
        case "run_command": {
            if (typeof safeMeta.exitCode === "number") {
                return "";
            }
            const bgMatch = content.match(/^Command running in background\.\s*Task ID:\s*(\S+)/im);
            if (bgMatch) {
                return `background · ${bgMatch[1]}`;
            }
            return truncateSingleLine(content, maxLength);
        }

        case "list_shell": {
            if (/^no\b.*\btasks?\b/i.test(content.trim())) return "none";
            return truncateSingleLine(content, maxLength);
        }

        case "manage_shell":
            return truncateSingleLine(content, maxLength);

        case "switch_agent_mode":
        case "wait":
            return "";

        case "ask_user": {
            const askUser = safeMeta.askUser as { cancelled?: boolean; answers?: unknown[] } | undefined;
            if (askUser?.cancelled) return "cancelled";
            if (Array.isArray(askUser?.answers) && askUser.answers.length > 0) {
                return `${askUser.answers.length} answered`;
            }
            return "";
        }

        default:
            return truncateSingleLine(content, maxLength);
    }
}

export function formatToolDetailLine(content: string, maxLength: number, toolName?: string): string {
    const cleaned =
        toolName === "run_shell" || toolName === "run_command"
            ? content.replace(/^Exit Code:\s*-?\d+\s*(?:Output:\s*)?/i, "")
            : content;
    return clampText(collapseWhitespace(cleaned), maxLength);
}
