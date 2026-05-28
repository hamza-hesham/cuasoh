import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { randomUUID } from "crypto";
import type { ChatMessage } from "../providers/types.js";
import type { Task } from "../helpers/types.js";
import { getDefaultSession } from "./appstate.js";

type SessionSettings = {
    autoAcceptEdits: boolean;
    autoPlan: boolean;
    fullMode: boolean;
}

export type Session = {
    id: string;
    createdAt: string;
    updatedAt: string;
    tokensIn: number;
    tokensOut: number;
    lastPromptTokens: number;
    contextLength: number;
    messages: Array<ChatMessage>;
    tasks: Array<Task>;
    agentMode: "plan" | "build";
    rootPath: string;
    settings: SessionSettings;

}

export async function createSession(rootPath: string) {
    const sessionId = randomUUID().slice(0, 8);
    const sessionFile = path.join(os.homedir(), ".lite-code", sessionId, "session.json");
    const projectDirectory = path.join(os.homedir(), ".lite-code", "projects", path.basename(rootPath));
    try {
        await fs.mkdir(path.join(os.homedir(), ".lite-code", sessionId), { recursive: true });
        await fs.mkdir(projectDirectory, { recursive: true });
        await fs.mkdir(path.join(projectDirectory, "guidelines"), { recursive: true });
        const newSession = await getDefaultSession(sessionId, rootPath);
        await fs.writeFile(sessionFile, JSON.stringify(newSession, null, 2));
        return newSession;
    } catch (error) {
        console.error("Error creating session:", error);
    }
}

export async function loadSession(sessionFile: string) {
    try {
        const session = await fs.readFile(sessionFile, "utf-8");
        return JSON.parse(session);
    } catch (error) {
        console.error("Error loading session:", error);
        return null;
    }
}

let pendingWrite: { latest: string } | null = null;

export async function saveSession(session: Session, sessionFile: string) {
    const data = JSON.stringify(session, null, 2);

    if (pendingWrite) {
        pendingWrite.latest = data;
        return;
    }

    pendingWrite = { latest: data };

    try {
        while (true) {
            const snapshot = pendingWrite.latest;
            await fs.writeFile(sessionFile, snapshot);
            if (pendingWrite.latest === snapshot) break;
        }
    } catch (error) {
        throw new Error("Failed to save session: " + error);
    } finally {
        pendingWrite = null;
    }
}


export async function deleteSession(sessionFile: string) {
    try {
        await fs.unlink(sessionFile);
    } catch (error) {
        console.error("Error deleting session:", error);
    }
}

export function getSessionPath(sessionId: string) {
    return path.join(os.homedir(), ".lite-code", sessionId, "session.json");
}
