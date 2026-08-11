import * as fs from "fs/promises";
import { sessionStore } from "../../state/SessionProvider.js";
import path from "path";
import * as os from "os";
import type { ToolDefinition } from "../registry.js";

export async function deleteFile(filePath: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !filePath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error: Unexpected file deletion in plan mode`;
    }

    try {
        await fs.unlink(filePath);
        return `Successfully deleted file: ${filePath}`;
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: File not found: ${filePath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${filePath}`;
        return `Error deleting file: ${error}`;
    }
}

export async function getDeleteFileToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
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
            }
        }
    }
}