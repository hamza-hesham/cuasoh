import * as fs from "fs/promises";
import type { ToolDefinition } from "../registry.js";
export async function readFile(filePath: string, startLine?: number, endLine?: number): Promise<string> {
    let content;
    try {
        content = await fs.readFile(filePath, "utf-8");
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: File not found: ${filePath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${filePath}`;
        return `Error reading file: ${error}`;
    }
    const lines = content.split("\n");
    const start = Math.max(1, startLine ?? 1)
    const end = Math.min(lines.length, endLine ?? lines.length)

    if (end < start) return `Error: end line is smaller than start line`;
    if (start > lines.length) return `Error: start line ( ${start} ) is greater than file length ( ${lines.length} )`;
    if (end > lines.length) return `Error: end line ( ${end} ) is greater than file length ( ${lines.length} )`;

    const header = `file: ${filePath} | lines: ${start}-${end} of ${lines.length}`
    if (startLine === undefined && endLine === undefined) return [header, ...lines].join("\n");


    return [header, ...lines.slice(start - 1, end)].join("\n");
}

export async function getReadFileToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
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
        }
    }
}