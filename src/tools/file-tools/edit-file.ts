import * as fs from "fs/promises";
import { diffLines } from "diff";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";
import { getContentStats, pluralize } from "./utils.js";

export type Diff = {
    oldContent: string;
    newContent: string;
};

const MAX_REPORTED_MATCH_LINES = 20;

interface IndentAdjust {
    oldIndent: string;
    fileIndent: string;
}

interface MatchLocation {
    index: number;
    length: number;
    count: number;
    indices?: number[] | undefined;
    /** True when oldContent matched the file byte-for-byte, without any normalization. */
    exact?: boolean | undefined;
    /** Set when a line-trimmed fallback matched with a different common leading indentation. */
    indentAdjust?: IndentAdjust | undefined;
}

/** Only ASCII spaces/tabs count as horizontal whitespace (never NBSP or BOM). */
const LEADING_WS = /^[ \t]+/;
const TRAILING_WS = /[ \t]+$/;
const HORIZONTAL_WS_RUN = /[ \t]+/g;

interface FileLine {
    start: number;
    textEnd: number;
    end: number;
    text: string;
    hasEol: boolean;
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function trimHorizontal(line: string): string {
    return line.replace(LEADING_WS, "").replace(TRAILING_WS, "");
}

function collapseHorizontal(line: string): string {
    return trimHorizontal(line).replace(HORIZONTAL_WS_RUN, " ");
}

function commonIndentPrefix(lines: string[]): string {
    let prefix: string | undefined;
    for (const line of lines) {
        if (trimHorizontal(line).length === 0) continue;
        const m = LEADING_WS.exec(line);
        const indent = m ? m[0] : "";
        if (prefix === undefined) {
            prefix = indent;
        } else {
            let i = 0;
            const limit = Math.min(prefix.length, indent.length);
            while (i < limit && prefix[i] === indent[i]) i++;
            prefix = prefix.slice(0, i);
        }
        if (prefix.length === 0) return "";
    }
    return prefix ?? "";
}

function reindentReplacement(replacement: string, adjust: IndentAdjust): string {
    if (!replacement || adjust.oldIndent === adjust.fileIndent) return replacement;
    const lines = replacement.split("\n");
    const newIndent = commonIndentPrefix(lines);
    if (adjust.oldIndent && !newIndent.startsWith(adjust.oldIndent)) return replacement;
    if (adjust.fileIndent.startsWith(adjust.oldIndent) && newIndent.startsWith(adjust.fileIndent)) return replacement;
    return lines
        .map((line) =>
            trimHorizontal(line).length === 0 ? line : adjust.fileIndent + line.slice(adjust.oldIndent.length)
        )
        .join("\n");
}

function splitFileLines(content: string): FileLine[] {
    const lines: FileLine[] = [];
    let pos = content.startsWith("\uFEFF") ? 1 : 0;
    while (pos < content.length) {
        const nl = content.indexOf("\n", pos);
        if (nl === -1) {
            lines.push({
                start: pos,
                textEnd: content.length,
                end: content.length,
                text: content.slice(pos),
                hasEol: false,
            });
            break;
        }
        const textEnd = nl > pos && content[nl - 1] === "\r" ? nl - 1 : nl;
        lines.push({
            start: pos,
            textEnd,
            end: nl + 1,
            text: content.slice(pos, textEnd),
            hasEol: true,
        });
        pos = nl + 1;
    }
    return lines;
}

function findLineWindowMatch(
    fileLines: FileLine[],
    oldContent: string,
    normalize: (line: string) => string
): MatchLocation {
    const oldNorm = oldContent.replace(/\r\n/g, "\n");
    const hasLeadingNewline = oldNorm.startsWith("\n");
    const body = hasLeadingNewline ? oldNorm.slice(1) : oldNorm;
    const rawOldLines = body.split("\n");
    const hasTrailingNewline = rawOldLines.length > 1 && rawOldLines[rawOldLines.length - 1] === "";
    const effectiveOldLines = hasTrailingNewline ? rawOldLines.slice(0, -1) : rawOldLines;
    const m = effectiveOldLines.length;
    if (m === 0 || fileLines.length < m) {
        return { index: -1, length: 0, count: 0 };
    }

    const normOld = effectiveOldLines.map(normalize);
    const normFile = fileLines.map((l) => normalize(l.text));
    const startIdx = hasLeadingNewline ? 1 : 0;
    const found: { lineIdx: number; index: number; length: number }[] = [];

    for (let i = startIdx; i <= fileLines.length - m; i++) {
        let matched = true;
        for (let k = 0; k < m; k++) {
            if (normFile[i + k] !== normOld[k]) {
                matched = false;
                break;
            }
        }
        if (!matched) continue;

        const firstLine = fileLines[i]!;
        const lastLine = fileLines[i + m - 1]!;
        if (hasTrailingNewline && !lastLine.hasEol) continue;

        const spanStart = hasLeadingNewline ? fileLines[i - 1]!.textEnd : firstLine.start;
        const spanEnd = hasTrailingNewline ? lastLine.end : lastLine.textEnd;
        found.push({ lineIdx: i, index: spanStart, length: spanEnd - spanStart });
    }

    if (found.length === 1 && found[0]) {
        const hit = found[0];
        const matchedTexts = fileLines.slice(hit.lineIdx, hit.lineIdx + m).map((l) => l.text);
        const oldIndent = commonIndentPrefix(effectiveOldLines);
        const fileIndent = commonIndentPrefix(matchedTexts);
        return {
            index: hit.index,
            length: hit.length,
            count: 1,
            ...(oldIndent !== fileIndent ? { indentAdjust: { oldIndent, fileIndent } } : {}),
        };
    }
    if (found.length > 1) {
        return { index: -1, length: 0, count: found.length, indices: found.map((f) => f.index) };
    }
    return { index: -1, length: 0, count: 0 };
}

function findExactOccurrences(content: string, target: string): number[] {
    if (target.length === 0) return [];
    // Advance by one character so overlapping occurrences (e.g. "a\na" in "a\na\na")
    // are reported as ambiguous instead of silently picking the first.
    const indices: number[] = [];
    let pos = content.indexOf(target);
    while (pos !== -1) {
        indices.push(pos);
        pos = content.indexOf(target, pos + 1);
    }
    return indices;
}

function findMatch(content: string, oldContent: string): MatchLocation {
    // 1. Exact match
    const exactIndices = findExactOccurrences(content, oldContent);
    if (exactIndices.length === 1) {
        const firstIndex = exactIndices[0];
        if (firstIndex !== undefined) {
            return { index: firstIndex, length: oldContent.length, count: 1, exact: true };
        }
    }
    if (exactIndices.length > 1) {
        return { index: -1, length: 0, count: exactIndices.length, indices: exactIndices };
    }

    // 2. Line-ending normalized match (CRLF vs LF)
    const normMatches = [oldContent.replace(/\r?\n/g, "\r\n"), oldContent.replace(/\r\n/g, "\n")]
        .filter((t) => t !== oldContent)
        .flatMap((t) => findExactOccurrences(content, t).map((index) => ({ index, length: t.length })));
    if (normMatches.length === 1 && normMatches[0]) {
        return { ...normMatches[0], count: 1 };
    }
    if (normMatches.length > 1) {
        const indices = normMatches.map((m) => m.index).sort((a, b) => a - b);
        return { index: -1, length: 0, count: indices.length, indices };
    }

    // 3. Line-trimmed match (handle trailing whitespace on lines)
    if (!oldContent.trim()) return { index: -1, length: 0, count: 0 };

    const lines = oldContent.replace(/\r\n/g, "\n").split("\n");
    const hasTrailingNewline = lines.length > 1 && lines[lines.length - 1] === "";
    const effectiveLines = hasTrailingNewline ? lines.slice(0, -1) : lines;

    const regexParts = effectiveLines.map((line, idx) => {
        if (idx === 0 && line === "") return "(?:\\r\\n|(?<!\\r)\\n)";
        const trimmed = line.replace(TRAILING_WS, "");
        const start = idx === 0 && !trimmed ? "(?<=^|^\\uFEFF|\\n)" : "";
        const escaped = escapeRegExp(trimmed);
        if (idx === effectiveLines.length - 1 && !hasTrailingNewline) {
            const wsEnd = trimmed ? "[ \\t]*(?=\\r?\\n|$)" : "[ \\t]*(?=\\r?\\n)|[ \\t]+$";
            return `${start}${escaped}(?:${wsEnd}|${line.slice(trimmed.length)})`;
        }
        return `${start}${escaped}[ \\t]*\\r?\\n`;
    });

    const regex = new RegExp(regexParts.join(""), "g");
    const found: { index: number; length: number }[] = [];
    for (let m: RegExpExecArray | null; (m = regex.exec(content)) !== null; regex.lastIndex = m.index + 1) {
        found.push({ index: m.index, length: m[0].length });
    }
    if (found.length === 1 && found[0]) {
        return { ...found[0], count: 1 };
    }
    if (found.length > 1) {
        return { index: -1, length: 0, count: found.length, indices: found.map((f) => f.index) };
    }

    // 4. Whole-line leading + trailing horizontal-whitespace trimmed match 
    const fileLines = splitFileLines(content);
    const trimmedLineMatch = findLineWindowMatch(fileLines, oldContent, trimHorizontal);
    if (trimmedLineMatch.count !== 0) {
        return trimmedLineMatch;
    }

    // 5. Whole-line collapsed horizontal-whitespace match 
    const collapsedMatch = findLineWindowMatch(fileLines, oldContent, collapseHorizontal);
    if (collapsedMatch.count !== 0) {
        return collapsedMatch;
    }

    return { index: -1, length: 0, count: 0 };
}

function formatMatchLines(content: string, indices: number[] | undefined): string {
    if (!indices || indices.length === 0) return "";
    const uniqueLines: number[] = [];
    let line = 1;
    let nextNewline = content.indexOf("\n");
    for (const targetIndex of indices) {
        while (nextNewline !== -1 && nextNewline < targetIndex) {
            line++;
            nextNewline = content.indexOf("\n", nextNewline + 1);
        }
        if (uniqueLines[uniqueLines.length - 1] !== line) {
            uniqueLines.push(line);
        }
    }
    if (uniqueLines.length === 0) return "";
    const shown = uniqueLines.slice(0, MAX_REPORTED_MATCH_LINES);
    const remaining = uniqueLines.length - shown.length;
    const label = uniqueLines.length === 1 ? "line" : "lines";
    const suffix = remaining > 0 ? ` (+${pluralize(remaining, "more line")})` : "";
    return ` at ${label} ${shown.join(", ")}${suffix}`;
}

function getLineChangeCounts(oldContent: string, newContent: string): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (const change of diffLines(oldContent, newContent)) {
        if (change.added) added += change.count ?? 0;
        if (change.removed) removed += change.count ?? 0;
    }
    return { added, removed };
}

export async function editFile(filePath: string, diff: Diff[]): Promise<ToolResult> {
    if (!filePath || typeof filePath !== "string") {
        return { content: "Error: filePath is required and must be a string.", status: "error" };
    }

    if (!Array.isArray(diff) || diff.length === 0) {
        return { content: "Error: diff must be a non-empty array of replacements.", status: "error" };
    }

    for (let i = 0; i < diff.length; i++) {
        const d = diff[i];
        if (!d || typeof d !== "object") {
            return { content: `Error: diff[${i}] is not a valid replacement object.`, status: "error" };
        }
        if (typeof d.oldContent !== "string" || typeof d.newContent !== "string") {
            return { content: `Error: diff[${i}] must have string 'oldContent' and 'newContent'.`, status: "error" };
        }
        if (d.oldContent.length === 0) {
            return { content: `Error: diff[${i}].oldContent cannot be empty. Specify the exact content to replace.`, status: "error" };
        }
    }

    const normalizedPath = resolveSessionPath(filePath);

    let action = "reading";
    try {
        const buffer = await fs.readFile(normalizedPath);
        let currentContent: string;
        try {
            // ignoreBOM keeps a leading BOM in the string so it is written back unchanged.
            currentContent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
        } catch {
            return {
                content: `Error: ${normalizedPath} is not valid UTF-8 text; edit_file will not modify it because re-encoding would corrupt its bytes.`,
                status: "error",
            };
        }

        // Apply diffs sequentially in memory (Claude MultiEdit semantics) so later
        // items see earlier replacements, writing once at the end for atomicity.
        let workingContent = currentContent;

        for (let i = 0; i < diff.length; i++) {
            const d = diff[i];
            if (!d) continue;

            const match = findMatch(workingContent, d.oldContent);

            if (match.count === 0) {
                const preview = d.oldContent.length > 80 ? `${d.oldContent.slice(0, 80)}...` : d.oldContent;
                return {
                    content: `Error: Diff not found in file (diff item ${i + 1}). No changes were written — re-read the file before retrying:\n${preview}`,
                    status: "error",
                };
            }

            if (match.count > 1) {
                const preview = d.oldContent.length > 80 ? `${d.oldContent.slice(0, 80)}...` : d.oldContent;
                const rawLineInfo = formatMatchLines(workingContent, match.indices);
                const lineInfo =
                    rawLineInfo && workingContent !== currentContent
                        ? `${rawLineInfo} (after earlier edits in this call)`
                        : rawLineInfo;
                return {
                    content: `Error: Found ${match.count} occurrences of oldContent in file (diff item ${i + 1})${lineInfo}. No changes were written — ensure oldContent has enough context to be unique:\n${preview}`,
                    status: "error",
                };
            }

            // Never split a CRLF pair; honor explicit exact CRLF <-> LF conversions, else match local EOL.
            const splitsCrlf = match.index > 0 && workingContent[match.index] === "\n" && workingContent[match.index - 1] === "\r";
            const index = splitsCrlf ? match.index - 1 : match.index;
            const length = splitsCrlf ? match.length + 1 : match.length;
            const keepEol =
                match.exact &&
                !splitsCrlf &&
                d.oldContent.replace(/\r\n/g, "\n") === d.newContent.replace(/\r\n/g, "\n");
            let replacement = match.indentAdjust
                ? reindentReplacement(d.newContent.replace(/\r\n/g, "\n"), match.indentAdjust)
                : d.newContent;
            if (!keepEol) {
                let nl = workingContent.indexOf("\n", index);
                if (nl === -1) nl = workingContent.lastIndexOf("\n", index - 1);
                replacement = replacement.replace(/\r?\n/g, nl > 0 && workingContent[nl - 1] === "\r" ? "\r\n" : "\n");
            }

            workingContent =
                workingContent.slice(0, index) + replacement + workingContent.slice(index + length);
        }

        action = "writing to";
        await fs.writeFile(normalizedPath, workingContent, "utf-8");

        const stats = getContentStats(workingContent);
        const { added, removed } = getLineChangeCounts(currentContent, workingContent);
        const editsApplied = diff.length;
        return {
            content: `Successfully applied ${pluralize(editsApplied, "edit")} to ${normalizedPath} (+${added} −${removed} lines; file now ${pluralize(stats.lines, "line")}, ${pluralize(stats.bytes, "byte")})`,
            status: "success",
            metadata: {
                filesModified: [normalizedPath],
                editsApplied,
                linesAdded: added,
                linesRemoved: removed,
                bytesWritten: stats.bytes,
            },
        };
    } catch (error: any) {
        if (error?.code === "ENOENT") return { content: `Error: File not found: ${normalizedPath}`, status: "error" };
        if (error?.code === "EACCES") return { content: `Error: Permission denied: ${normalizedPath}`, status: "error" };
        if (error?.code === "EISDIR") return { content: `Error: Path is a directory, not a file: ${normalizedPath}`, status: "error" };
        return { content: `Error ${action} file: ${error?.message || error}`, status: "error" };
    }
}

export const editFileTool: ToolSpec = defineTool({
    name: "edit_file",
    description:
        "Edits a local file by replacing specific blocks of old content with new content. " +
        "Items in diff are applied sequentially and atomically (each edit sees prior edits in the same call; " +
        "if any item fails, the file is left unchanged). Keep oldContent concise with just enough surrounding lines to be unique.",
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "The relative or absolute path to the file"
            },
            diff: {
                type: "array",
                description: "An ordered list of replacements to apply sequentially and atomically to the file",
                items: {
                    type: "object",
                    properties: {
                        oldContent: {
                            type: "string",
                            description: "The content to replace (include enough surrounding context to match uniquely)"
                        },
                        newContent: {
                            type: "string",
                            description: "The replacement content"
                        }
                    },
                    required: ["oldContent", "newContent"]
                }
            }
        },
        required: ["filePath", "diff"]
    },
    tags: ["file", "write"],
    guard: composeGuards(requireField("filePath"), requireField("diff"), pathSafetyGuard),
    handler: async (args): Promise<ToolResult> => {
        let parsedDiff = args.diff;
        if (typeof parsedDiff === "string") {
            try {
                parsedDiff = JSON.parse(parsedDiff);
            } catch {
                return {
                    content: "Error: Invalid diff format. Could not parse diff JSON string.",
                    status: "error",
                };
            }
        }
        if (!Array.isArray(parsedDiff)) {
            if (parsedDiff && typeof parsedDiff === "object" && "oldContent" in parsedDiff && "newContent" in parsedDiff) {
                parsedDiff = [parsedDiff];
            } else {
                return {
                    content: "Error: diff must be an array of replacements containing oldContent and newContent.",
                    status: "error",
                };
            }
        }
        return editFile(args.filePath, parsedDiff);
    }
});