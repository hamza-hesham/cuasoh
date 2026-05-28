import * as fs from "fs/promises";
import { sessionStore } from "../../state/SessionProvider.js";
import path from "path";
import * as os from "os";
import type { ToolDefinition } from "../registry.js";

export async function createDirectory(dirPath: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !dirPath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error: Unexpected directory creation in plan mode`;
    }

    try {
        await fs.mkdir(dirPath, { recursive: true });
        return `Successfully created directory: ${dirPath}`;
    } catch (error: any) {
        if (error.code === "EACCES") return `Error: Permission denied: ${dirPath}`;
        return `Error creating directory: ${error}`;
    }
}

export async function getCreateDirectoryToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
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
            }
        }
    }
}