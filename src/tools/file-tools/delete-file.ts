import * as fs from "fs/promises";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";

export async function deleteFile(filePath: string): Promise<ToolResult> {
    const normalizedPath = resolveSessionPath(filePath);
    try {
        await fs.unlink(normalizedPath);
        return {
            content: `Successfully deleted file: ${normalizedPath}`,
            status: "success",
            metadata: {
                filesModified: [normalizedPath],
            },
        };
    } catch (error: any) {
        const message = error.code === "ENOENT"
            ? `Error: File not found: ${normalizedPath}`
            : error.code === "EACCES"
            ? `Error: Permission denied: ${normalizedPath}`
            : `Error deleting file: ${error}`;
        return {
            content: message,
            status: "error",
        };
    }
}

export const deleteFileTool: ToolSpec = defineTool({
    name: "delete_file",
    description: "Deletes a file from the local filesystem.",
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "The relative or absolute path to the file"
            }
        },
        required: ["filePath"]
    },
    tags: ["file", "write"],
    guard: composeGuards(requireField("filePath"), pathSafetyGuard),
    handler: async (args) => {
        return deleteFile(args.filePath);
    }
});