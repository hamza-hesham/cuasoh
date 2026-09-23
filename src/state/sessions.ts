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

// --- Session Flag Types ---

export type CompactionFlag = {
    subtype: "compaction";
    timestamp: string;
    model?: string;
    /** Derived from position in the JSONL file — number of messages before this flag */
    messageIndex: number;
    summary: string;
    trigger?: "user" | "system";
};

export type ContextLevelFlag = {
    subtype: "context_level";
    timestamp: string;
    tokens: number;         // true token count when crossing milestone (e.g. 10145)
    contextLength: number;
    /** Derived from position in the JSONL file — number of messages before this flag */
    messageIndex: number;
};

export type SessionFlag = CompactionFlag | ContextLevelFlag;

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
    flags: Array<SessionFlag>;
    agentMode: "plan" | "build";
    rootPath: string;
    settings: SessionSettings;

}

export const SESSION_FOLDERS = [
    "plans",
    "intermediate_results",
    "search_results",
    "subagents",
] as const;

export function getSessionDir(sessionId: string) {
    return path.join(os.homedir(), ".lite-code", sessionId);
}

export async function ensureSessionFolders(sessionId: string) {
    const sessionDir = getSessionDir(sessionId);
    await fs.mkdir(sessionDir, { recursive: true });
    await Promise.all(
        SESSION_FOLDERS.map(folder =>
            fs.mkdir(path.join(sessionDir, folder), { recursive: true })
        )
    );
}

export async function createSession(rootPath: string) {
    const sessionId = randomUUID().slice(0, 8);
    const sessionFile = getSessionPath(sessionId);
    const projectDirectory = path.join(os.homedir(), ".lite-code", "projects", path.basename(rootPath));
    try {
        await ensureSessionFolders(sessionId);
        await fs.mkdir(projectDirectory, { recursive: true });
        const newSession = await getDefaultSession(sessionId, rootPath);
        await saveSession(newSession, sessionFile);
        return newSession;
    } catch (error) {
        console.error("Error creating session:", error);
    }
}

export function serializeSessionToJSONL(session: Session): string {
    const header = {
        type: "header",
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        tokensIn: session.tokensIn,
        tokensOut: session.tokensOut,
        lastPromptTokens: session.lastPromptTokens,
        contextLength: session.contextLength,
        agentMode: session.agentMode,
        rootPath: session.rootPath,
        settings: session.settings
    };

    const lines: string[] = [JSON.stringify(header)];

    // Group flags by messageIndex for positional interleaving with messages
    const flagsByIndex = new Map<number, SessionFlag[]>();
    if (session.flags) {
        for (const flag of session.flags) {
            const idx = flag.messageIndex;
            if (!flagsByIndex.has(idx)) flagsByIndex.set(idx, []);
            flagsByIndex.get(idx)!.push(flag);
        }
    }

    // Flags at position 0 (before any messages)
    for (const flag of flagsByIndex.get(0) || []) {
        lines.push(JSON.stringify({ type: "flag", ...flag }));
    }

    if (session.messages) {
        for (let i = 0; i < session.messages.length; i++) {
            lines.push(JSON.stringify({ type: "message", ...session.messages[i] }));
            // Write flags positioned after this message (messageIndex === i + 1)
            for (const flag of flagsByIndex.get(i + 1) || []) {
                lines.push(JSON.stringify({ type: "flag", ...flag }));
            }
        }
    }

    if (session.tasks) {
        for (const task of session.tasks) {
            lines.push(JSON.stringify({ type: "task", ...task }));
        }
    }

    return lines.join("\n") + "\n";
}

export function parseSessionFromJSONL(jsonlContent: string): Session | null {
    const trimmed = jsonlContent.trim();
    if (!trimmed) return null;

    // Check if whole content is raw JSON (legacy format)
    if (trimmed.startsWith("{") && !trimmed.startsWith('{"type":')) {
        try {
            const rawParsed = JSON.parse(trimmed);
            if (rawParsed && rawParsed.id && Array.isArray(rawParsed.messages)) {
                return rawParsed as Session;
            }
        } catch {
            // Not valid whole JSON, fallback to line-by-line parsing
        }
    }

    const lines = trimmed.split(/\r?\n/).filter(line => line.trim().length > 0);
    if (lines.length === 0) return null;

    let session: Partial<Session> = {
        messages: [],
        tasks: [],
        flags: []
    };

    let messageCount = 0;

    for (const line of lines) {
        try {
            const item = JSON.parse(line);
            if (!item || typeof item !== "object") continue;

            if (item.type === "header") {
                const { type, ...headerData } = item;
                Object.assign(session, headerData);
            } else if (item.type === "message") {
                const { type, ...msgData } = item;
                session.messages!.push(msgData as ChatMessage);
                messageCount++;
            } else if (item.type === "task") {
                const { type, ...taskData } = item;
                session.tasks!.push(taskData as Task);
            } else if (item.type === "flag") {
                const { type, ...flagData } = item;
                // messageIndex is derived from position — how many messages appeared before this flag
                (flagData as SessionFlag).messageIndex = messageCount;
                session.flags!.push(flagData as SessionFlag);
            } else if (!session.id && item.id && item.createdAt) {
                // Handle raw single-line session object
                return item as Session;
            }
        } catch {
            // Ignore malformed lines silently
        }
    }

    if (!session.id) return null;

    return {
        id: session.id,
        createdAt: session.createdAt || new Date().toISOString(),
        updatedAt: session.updatedAt || new Date().toISOString(),
        tokensIn: session.tokensIn ?? 0,
        tokensOut: session.tokensOut ?? 0,
        lastPromptTokens: session.lastPromptTokens ?? 0,
        contextLength: session.contextLength ?? 131_072,
        messages: session.messages || [],
        tasks: session.tasks || [],
        flags: session.flags || [],
        agentMode: session.agentMode || "plan",
        rootPath: session.rootPath || "",
        settings: session.settings || {
            autoAcceptEdits: false,
            autoPlan: false,
            fullMode: false
        }
    };
}

export async function loadSession(sessionFile: string): Promise<Session | null> {
    try {
        let content: string | null = null;
        let isLegacyFile = sessionFile.endsWith(".json");
        let targetFile = sessionFile;

        try {
            content = await fs.readFile(targetFile, "utf-8");
        } catch (err: any) {
            if (err.code === "ENOENT") {
                if (targetFile.endsWith(".jsonl")) {
                    const legacyFile = targetFile.replace(/\.jsonl$/, ".json");
                    try {
                        content = await fs.readFile(legacyFile, "utf-8");
                        isLegacyFile = true;
                    } catch {
                        return null;
                    }
                } else if (targetFile.endsWith(".json")) {
                    const jsonlFile = targetFile.replace(/\.json$/, ".jsonl");
                    try {
                        content = await fs.readFile(jsonlFile, "utf-8");
                        targetFile = jsonlFile;
                        isLegacyFile = false;
                    } catch {
                        return null;
                    }
                } else {
                    return null;
                }
            } else {
                throw err;
            }
        }

        if (!content) return null;

        let session = parseSessionFromJSONL(content);

        if (!session) {
            try {
                const parsed = JSON.parse(content);
                if (parsed && parsed.id) {
                    session = parsed as Session;
                    isLegacyFile = true;
                }
            } catch {
                return null;
            }
        }

        if (isLegacyFile && session) {
            const jsonlPath = targetFile.endsWith(".jsonl")
                ? targetFile
                : targetFile.replace(/\.json$/, ".jsonl");
            await saveSession(session, jsonlPath);
        }

        return session;
    } catch (error) {
        console.error("Error loading session:", error);
        return null;
    }
}

let pendingWrite: { latest: string } | null = null;

export async function saveSession(session: Session, sessionFile: string) {
    const data = serializeSessionToJSONL(session);

    if (pendingWrite) {
        pendingWrite.latest = data;
        return;
    }

    pendingWrite = { latest: data };

    try {
        while (true) {
            const snapshot = pendingWrite.latest;
            await fs.writeFile(sessionFile, snapshot, "utf-8");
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
    if (sessionFile.endsWith(".jsonl")) {
        const legacyFile = sessionFile.replace(/\.jsonl$/, ".json");
        try {
            await fs.unlink(legacyFile);
        } catch {
            // Ignore if missing
        }
    }
}

export function getSessionPath(sessionId: string) {
    return path.join(getSessionDir(sessionId), "session.jsonl");
}

