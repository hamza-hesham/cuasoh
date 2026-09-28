import * as fs from "fs/promises";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";

export async function deleteFile(filePath: string): Promise<ToolResult> {
    try {
        await fs.unlink(filePath);
        return {
            content: `Successfully deleted file: ${filePath}`,
            status: "success",
            metadata: {
                filesModified: [filePath],
            },
        };
    } catch (error: any) {
        const message = error.code === "ENOENT"
            ? `Error: File not found: ${filePath}`
            : error.code === "EACCES"
            ? `Error: Permission denied: ${filePath}`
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