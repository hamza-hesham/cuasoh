import * as fs from "fs/promises";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathReadGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";

export async function readFile(filePath: string, startLine?: number, endLine?: number): Promise<ToolResult> {
    const normalizedPath = resolveSessionPath(filePath);
    let content;
    try {
        content = await fs.readFile(normalizedPath, "utf-8");
    } catch (error: any) {
        if (error.code === "ENOENT") return { content: `Error: File not found: ${normalizedPath}`, status: "error" };
        if (error.code === "EACCES") return { content: `Error: Permission denied: ${normalizedPath}`, status: "error" };
        return { content: `Error reading file: ${error}`, status: "error" };
    }
    const lines = content.split("\n");
    const start = Math.max(1, startLine ?? 1);
    const end = Math.min(lines.length, endLine ?? lines.length);

    if (end < start) return { content: `Error: end line is smaller than start line`, status: "error" };
    if (start > lines.length) return { content: `Error: start line ( ${start} ) is greater than file length ( ${lines.length} )`, status: "error" };
    if (end > lines.length) return { content: `Error: end line ( ${end} ) is greater than file length ( ${lines.length} )`, status: "error" };

    const header = `file: ${filePath} | lines: ${start}-${end} of ${lines.length}`;
    const resultText = startLine === undefined && endLine === undefined
        ? [header, ...lines].join("\n")
        : [header, ...lines.slice(start - 1, end)].join("\n");

    return {
        content: resultText,
        status: "success",
        metadata: {
            filesRead: [filePath],
        },
    };
}

export const readFileTool: ToolSpec = defineTool({
    name: "read_file",
    description: `Reads a file from the filesystem and returns its content with a header showing the file path and line range.

ALWAYS use startLine and endLine when you only need part of a file. Never read an entire file just to inspect a section — large files will flood the context.

ALWAYS read a file before editing it in this session. Never write to a file you have not read.

Use list_directory first if you are unsure whether the file exists or where it is located.

The response header format is: file: <path> | lines: <start>-<end> of <total>
Use the total line count in the header to plan subsequent range reads.`,
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "Absolute path to the file. Always use absolute paths — relative paths are resolved from the process working directory, which may not be the project root.",
            },
            startLine: {
                type: "number",
                description: "First line to read, 1-based. Must be provided together with endLine. Omit both to read the entire file.",
            },
            endLine: {
                type: "number",
                description: "Last line to read, 1-based, inclusive. Must be provided together with startLine. Must be >= startLine and <= total lines in the file.",
            },
        },
        required: ["filePath"],
    },
    tags: ["file", "read"],
    guard: composeGuards(requireField("filePath"), pathReadGuard),
    output: {
        maxChars: 60_000,
        strategy: 'head',
        hint: 'File content truncated. Use startLine/endLine to read specific sections. Total lines shown in the header.',
    },
    handler: async (args) => {
        return readFile(args.filePath, args.startLine, args.endLine);
    }
});