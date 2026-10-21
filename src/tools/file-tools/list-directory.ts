import * as fs from "fs/promises";
import { defineTool } from "../define.js";
import type { ToolSpec, ToolResult } from "../types.js";

export async function listDirectory(dirPath: string): Promise<ToolResult> {
    try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true });
        if (entries.length === 0) {
            return {
                content: "Directory is empty",
                status: "success",
            };
        }

        const lines = entries
            .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
            .sort((a, b) => a.localeCompare(b));

        return {
            content: lines.join("\n"),
            status: "success",
        };
    } catch (error: any) {
        const message = error.code === "ENOENT"
            ? `Error: Directory not found: ${dirPath}`
            : error.code === "EACCES"
            ? `Error: Permission denied: ${dirPath}`
            : `Error listing directory: ${error}`;
        return {
            content: message,
            status: "error",
        };
    }
}

export const listDirectoryTool: ToolSpec = defineTool({
    name: "list_directory",
    description: "Lists files and folders inside a directory.",
    parameters: {
        type: "object",
        properties: {
            dirPath: {
                type: "string",
                description: "The relative or absolute path to the directory"
            }
        },
        required: ["dirPath"]
    },
    tags: ["file", "read"],
    output: {
        maxChars: 15_000,
        strategy: 'head',
        hint: 'Listing truncated. Target a subdirectory for a smaller listing.',
    },
    handler: async (args) => {
        return listDirectory(args.dirPath);
    }
});