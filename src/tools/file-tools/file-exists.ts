import * as fs from "fs/promises";
import type { ToolDefinition } from "../registry.js";

export async function fileExists(filePath: string): Promise<string> {
    try {
        await fs.access(filePath);
        return "true";
    } catch {
        return "false";
    }
}

export async function getFileExistsToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
            name: "file_exists",
            description: "Checks whether a file or directory exists. Returns true or false as text.",
            parameters: {
                type: "object",
                properties: {
                    filePath: {
                        type: "string",
                        description: "The relative or absolute path to the file"
                    }
                },
                required: ["filePath"]
            }
        }
    }
}