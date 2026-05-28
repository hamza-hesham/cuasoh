import * as fs from "fs/promises";
import type { ToolDefinition } from "../registry.js";

export async function listDirectory(dirPath: string): Promise<string> {
    try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true });
        if (entries.length === 0) {
            return "Directory is empty";
        }

        const lines = entries
            .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
            .sort((a, b) => a.localeCompare(b));

        return lines.join("\n");
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: Directory not found: ${dirPath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${dirPath}`;
        return `Error listing directory: ${error}`;
    }
}

export async function getListDirectoryToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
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
            }
        }
    }
}