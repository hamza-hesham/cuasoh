import * as fs from "fs/promises";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";

export type Diff = {
    oldContent: string;
    newContent: string;
};

interface MatchLocation {
    index: number;
    length: number;
    count: number;
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findExactOccurrences(content: string, target: string): number[] {
    const indices: number[] = [];
    let pos = 0;
    while ((pos = content.indexOf(target, pos)) !== -1) {
        indices.push(pos);
        pos += target.length > 0 ? target.length : 1;
    }
    return indices;
}

function findMatch(content: string, oldContent: string): MatchLocation {
    // 1. Exact match
    const exactIndices = findExactOccurrences(content, oldContent);
    if (exactIndices.length === 1) {
        const firstIndex = exactIndices[0];
        if (firstIndex !== undefined) {
            return { index: firstIndex, length: oldContent.length, count: 1 };
        }
    }
    if (exactIndices.length > 1) {
        return { index: -1, length: 0, count: exactIndices.length };
    }

    // 2. Line-ending normalized match (CRLF vs LF)
    const isFileCrlf = content.includes("\r\n");
    const normalizedTarget = isFileCrlf
        ? oldContent.replace(/\r?\n/g, "\r\n")
        : oldContent.replace(/\r\n/g, "\n");

    if (normalizedTarget !== oldContent) {
        const normIndices = findExactOccurrences(content, normalizedTarget);
        if (normIndices.length === 1) {
            const firstIndex = normIndices[0];
            if (firstIndex !== undefined) {
                return { index: firstIndex, length: normalizedTarget.length, count: 1 };
            }
        }
        if (normIndices.length > 1) {
            return { index: -1, length: 0, count: normIndices.length };
        }
    }

    // 3. Line-trimmed match (handle trailing whitespace on lines)
    const lines = oldContent.replace(/\r\n/g, "\n").split("\n");
    const hasTrailingNewline = lines.length > 1 && lines[lines.length - 1] === "";
    const effectiveLines = hasTrailingNewline ? lines.slice(0, -1) : lines;

    const regexParts = effectiveLines.map((line, idx) => {
        const escaped = escapeRegExp(line.trimEnd());
        const isLast = idx === effectiveLines.length - 1;
        if (isLast) {
            return hasTrailingNewline ? `${escaped}[ \t]*\r?\n` : `${escaped}[ \t]*`;
        }
        return `${escaped}[ \t]*\r?\n`;
    });

    const regex = new RegExp(regexParts.join(""), "g");
    const matches = [...content.matchAll(regex)];

    if (matches.length === 1) {
        const firstMatch = matches[0];
        if (firstMatch && firstMatch.index !== undefined && firstMatch[0] !== undefined) {
            return { index: firstMatch.index, length: firstMatch[0].length, count: 1 };
        }
    }
    if (matches.length > 1) {
        return { index: -1, length: 0, count: matches.length };
    }

    return { index: -1, length: 0, count: 0 };
}

export async function editFile(filePath: string, diff: Diff[]): Promise<string> {
    if (!filePath || typeof filePath !== "string") {
        return "Error: filePath is required and must be a string.";
    }

    if (!Array.isArray(diff) || diff.length === 0) {
        return "Error: diff must be a non-empty array of replacements.";
    }

    for (let i = 0; i < diff.length; i++) {
        const d = diff[i];
        if (!d || typeof d !== "object") {
            return `Error: diff[${i}] is not a valid replacement object.`;
        }
        if (typeof d.oldContent !== "string" || typeof d.newContent !== "string") {
            return `Error: diff[${i}] must have string 'oldContent' and 'newContent'.`;
        }
        if (d.oldContent.length === 0) {
            return `Error: diff[${i}].oldContent cannot be empty. Specify the exact content to replace.`;
        }
    }

    const normalizedPath = resolveSessionPath(filePath);

    try {
        const currentContent = await fs.readFile(normalizedPath, "utf-8");
        const isCrlf = currentContent.includes("\r\n");

        interface MatchInfo {
            index: number;
            length: number;
            diff: Diff;
            diffIndex: number;
        }

        const matches: MatchInfo[] = [];

        for (let i = 0; i < diff.length; i++) {
            const d = diff[i];
            if (!d) continue;

            const match = findMatch(currentContent, d.oldContent);

            if (match.count === 0) {
                const preview = d.oldContent.length > 80 ? `${d.oldContent.slice(0, 80)}...` : d.oldContent;
                return `Error: Diff not found in file (diff item ${i + 1}). Ensure the content matches exactly:\n${preview}`;
            }

            if (match.count > 1) {
                const preview = d.oldContent.length > 80 ? `${d.oldContent.slice(0, 80)}...` : d.oldContent;
                return `Error: Found ${match.count} occurrences of oldContent in file (diff item ${i + 1}). Ensure oldContent has enough context to be unique:\n${preview}`;
            }

            matches.push({
                index: match.index,
                length: match.length,
                diff: d,
                diffIndex: i
            });
        }

        // Validate that no diff regions overlap
        const sortedByPos = [...matches].sort((a, b) => a.index - b.index);
        for (let i = 0; i < sortedByPos.length - 1; i++) {
            const current = sortedByPos[i];
            const next = sortedByPos[i + 1];
            if (current && next && current.index + current.length > next.index) {
                return `Error: Diff item ${current.diffIndex + 1} and diff item ${next.diffIndex + 1} overlap in the file.`;
            }
        }

        // Apply diffs in descending order (bottom to top) to prevent index drift
        const sortedDescending = [...matches].sort((a, b) => b.index - a.index);

        let newContent = currentContent;
        for (const match of sortedDescending) {
            const before = newContent.slice(0, match.index);
            const after = newContent.slice(match.index + match.length);

            // Format replacement to match the file's line ending style
            const formattedNewContent = isCrlf
                ? match.diff.newContent.replace(/\r?\n/g, "\r\n")
                : match.diff.newContent.replace(/\r\n/g, "\n");

            newContent = before + formattedNewContent + after;
        }

        await fs.writeFile(normalizedPath, newContent, "utf-8");

        return `Successfully wrote to ${normalizedPath}`;
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: File not found: ${normalizedPath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${normalizedPath}`;
        if (error.code === "EISDIR") return `Error: Path is a directory, not a file: ${normalizedPath}`;
        return `Error writing to file: ${error?.message || error}`;
    }
}

export const editFileTool: ToolSpec = defineTool({
    name: "edit_file",
    description: "Edits a local file by replacing specific blocks of old content with new content.",
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "The relative or absolute path to the file"
            },
            diff: {
                type: "array",
                description: "A list of edits/replacements to apply to the file",
                items: {
                    type: "object",
                    properties: {
                        oldContent: {
                            type: "string",
                            description: "The exact sequence of characters to be replaced"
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
        const res = await editFile(args.filePath, parsedDiff);
        const isError = res.startsWith("Error:");
        return {
            content: res,
            status: isError ? "error" : "success",
            ...(isError ? {} : { metadata: { filesModified: [resolveSessionPath(args.filePath)] } }),
        };
    }
});