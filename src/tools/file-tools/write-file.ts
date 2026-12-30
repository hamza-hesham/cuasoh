import * as fs from "fs/promises";
import * as path from "path";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";
import { getContentStats, pluralize } from "./utils.js";

export async function writeFile(filePath: string, content: string): Promise<ToolResult> {
    const normalizedPath = resolveSessionPath(filePath);

    let alreadyExists = false;
    try {
        await fs.access(normalizedPath);
        alreadyExists = true;
    } catch {
        alreadyExists = false;
    }

    try {
        await fs.mkdir(path.dirname(normalizedPath), { recursive: true });
        await fs.writeFile(normalizedPath, content, "utf-8");
        const stats = getContentStats(content);
        const action = alreadyExists ? "overwrote" : "created";
        return {
            content: `Successfully ${action} ${normalizedPath} (${pluralize(stats.lines, "line")}, ${pluralize(stats.bytes, "byte")})`,
            status: "success",
            metadata: {
                filesModified: [normalizedPath],
                created: !alreadyExists,
                bytesWritten: stats.bytes,
                linesWritten: stats.lines,
            },
        };
    } catch (error: any) {
        const message = error.code === "ENOENT"
            ? `Error: Directory not found: ${normalizedPath}`
            : error.code === "EACCES"
            ? `Error: Permission denied: ${normalizedPath}`
            : `Error writing to file: ${error}`;
        return {
            content: message,
            status: "error",
        };
    }
}

export const writeFileTool: ToolSpec = defineTool({
    name: "write_file",
    description: "Writes content to a local file, creating missing parent directories automatically.",
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "The relative or absolute path to the file"
            },
            content: {
                type: "string",
                description: "The content to write to the file"
            }
        },
        required: ["filePath", "content"]
    },
    tags: ["file", "write"],
    guard: composeGuards(requireField("filePath"), pathSafetyGuard),
    handler: async (args) => {
        return writeFile(args.filePath, args.content);
    }
});