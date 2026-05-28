import * as fs from "fs/promises";
import { sessionStore } from "../../state/SessionProvider.js";
import path from "path";
import * as os from "os";
import type { ToolDefinition } from "../registry.js";

export async function writeFile(filePath: string, content: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    const normalizedPath = path.resolve(filePath);
    if (session?.agentMode === "plan" && !normalizedPath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error: Unexpected write in plan mode`;
    }

    const allowedPaths = [
        session?.rootPath,
        path.join(os.homedir(), ".lite-code", session?.id!)
    ];
    const isAllowed = allowedPaths.some(allowed => normalizedPath.startsWith(allowed!));
    if (!isAllowed) {
        return `Error: Write refused. Path must be within the project root (${session?.rootPath}) or the session directory.`;
    }


    try {
        await fs.writeFile(normalizedPath, content, "utf-8");
        return `Successfully wrote to ${normalizedPath}`;
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: Directory not found: ${normalizedPath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${normalizedPath}`;
        return `Error writing to file: ${error}`;
    }
}

export async function getWriteFileToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
            name: "write_file",
            description: "Writes content to a local file.",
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
            }
        }
    }
}