import * as fs from "fs/promises";
import { sessionStore } from "../state/SessionProvider.js";
import path from "path";
import * as os from "os"

// improve the readfile tool later 
// add options to range read and prevent large reads
export async function readFile(filePath: string): Promise<string> {
    try {
        const file = await fs.readFile(filePath, "utf-8");
        return file;
    } catch (error) {
        return `Error reading file: ${error}`;
    }
}

export async function writeFile(filePath: string, content: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !filePath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error unexpected Write in plan mode`
    }
    try {
        console.log(`Writing to file: ${filePath}`);
        console.log(`Content: ${content}`);
        await fs.writeFile(filePath, content, "utf-8");
        return `Successfully wrote to ${filePath}`;
    } catch (error) {
        return `Error writing to file: ${error}`;
    }
}

// Remove that tool Later and replace it with edit tool and refactor the file-tools

export async function insertFile(filePath: string, content: string, position: number): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !filePath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error unexpected Write in plan mode`
    }
    try {
        const file = await readFile(filePath);
        if (file.startsWith("Error reading file:")) {
            return file;
        }
        const lines = file.split("\n");
        const at = Math.max(0, Math.min(position - 1, lines.length));
        lines.splice(at, 0, ...content.split("\n"));
        await writeFile(filePath, lines.join("\n"));
        return `Successfully inserted into ${filePath}`;
    } catch (error) {
        return `Error inserting into file: ${error}`;
    }
}

// Sounds useless
export async function appendFile(filePath: string, content: string): Promise<string> {
    const session = sessionStore.getSnapshot();

    if (session?.agentMode === "plan" && !filePath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error unexpected Write in plan mode`
    }
    try {
        await fs.appendFile(filePath, content, "utf-8");
        return `Successfully appended to ${filePath}`;
    } catch (error) {
        return `Error appending file: ${error}`;
    }
}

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
    } catch (error) {
        return `Error listing directory: ${error}`;
    }
}

export async function createDirectory(dirPath: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !dirPath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error unexpected Write in plan mode`
    }
    try {
        await fs.mkdir(dirPath, { recursive: true });
        return `Successfully created directory: ${dirPath}`;
    } catch (error) {
        return `Error creating directory: ${error}`;
    }
}

export async function deleteFile(filePath: string): Promise<string> {
    const session = sessionStore.getSnapshot();
    if (session?.agentMode === "plan" && !filePath.startsWith(`${path.join(os.homedir(), ".lite-code", session.id)}`)) {
        return `Error unexpected Write in plan mode`
    }
    try {
        await fs.unlink(filePath);
        return `Successfully deleted file: ${filePath}`;
    } catch (error) {
        return `Error deleting file: ${error}`;
    }
}

export async function fileExists(filePath: string): Promise<string> {
    try {
        await fs.access(filePath);
        return "true";
    } catch {
        return "false";
    }
}