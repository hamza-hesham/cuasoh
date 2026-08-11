import * as fs from "fs/promises";
import { sessionStore } from "../../state/SessionProvider.js";
import path from "path";
import * as os from "os";
import type { ToolDefinition } from "../registry.js";
import { normalizeContent } from "./utils.js";

type Diff = {
    oldContent: string;
    newContent: string;
}


export async function editFile(filePath: string, diff: Diff[]): Promise<string> {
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
        const currentContent = await fs.readFile(normalizedPath, "utf-8");
        const normalizedCurrentContent = normalizeContent(currentContent);

        const matches = [];

        for (let i = 0; i < diff.length; i++) {
            const d = diff[i];

            const normalizedOldContent = normalizeContent(d!.oldContent)

            const index = currentContent.indexOf(normalizedOldContent)

            if (index === -1) {
                return `Error: Diff not found in file. Ensure the content matches exactly `;
            }

            matches.push({
                index: index,
                diff: d
            })
        }

        matches.sort((a, b) => a.index - b.index);

        const applyDiff = (content: string, diff: Diff, index: number) => {
            const before = content.slice(0, index);
            const after = content.slice(index + diff.oldContent.length);
            return before + diff.newContent + after;
        }

        let newContent = currentContent;

        for (const match of matches) {
            newContent = applyDiff(newContent, match.diff!, match.index);
        }

        await fs.writeFile(normalizedPath, newContent);

        return `Successfully wrote to ${normalizedPath}`;
    } catch (error: any) {
        if (error.code === "ENOENT") return `Error: Directory not found: ${normalizedPath}`;
        if (error.code === "EACCES") return `Error: Permission denied: ${normalizedPath}`;
        return `Error writing to file: ${error}`;
    }
}

export async function getEditFileToolDefinition(): Promise<ToolDefinition> {
    return {
        type: "function",
        function: {
            name: "edit_file",
            description: "Edits a local file by replacing specific blocks of old content with new content.",
            parameters: {
                type: "object",
                properties: {
                    filePath: {
                        type: "string",
                        description: "The relative or absolute path to the file"
                    },
                    diff: {
                        type: "array",
                        description: "A list of edits/replacements to apply to the file",
                        items: {
                            type: "object",
                            properties: {
                                oldContent: {
                                    type: "string",
                                    description: "The exact sequence of characters to be replaced"
                                },
                                newContent: {
                                    type: "string",
                                    description: "The replacement content"
                                }
                            },
                            required: ["oldContent", "newContent"]
                        }
                    }
                },
                required: ["filePath", "diff"]
            }
        }
    }
}