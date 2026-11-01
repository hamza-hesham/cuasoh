import * as fs from "fs/promises";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathSafetyGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";

export async function createDirectory(dirPath: string): Promise<ToolResult> {
    const normalizedPath = resolveSessionPath(dirPath);
    let alreadyExists = false;
    try {
        await fs.access(normalizedPath);
        alreadyExists = true;
    } catch {
        alreadyExists = false;
    }

    try {
        await fs.mkdir(normalizedPath, { recursive: true });
        return {
            content: `Successfully created directory: ${normalizedPath}`,
            status: "success",
            metadata: {
                filesModified: [normalizedPath],
                created: !alreadyExists,
            },
        };
    } catch (error: any) {
        const message = error.code === "EACCES"
            ? `Error: Permission denied: ${normalizedPath}`
            : `Error creating directory: ${error}`;
        return {
            content: message,
            status: "error",
        };
    }
}

export const createDirectoryTool: ToolSpec = defineTool({
    name: "create_directory",
    description: "Creates a directory recursively if it does not exist.",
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
    tags: ["file", "write"],
    guard: composeGuards(requireField("dirPath"), pathSafetyGuard),
    handler: async (args) => {
        return createDirectory(args.dirPath);
    }
});