import * as fs from "fs/promises";
import * as fsSync from "fs";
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
    /** Optional so session files written before this field existed still parse. */
    reasoningEffort?: string | undefined;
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
    tokensCache?: number;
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

/**
 * Resolves the root directory path where files for a specific session are stored.
 *
 * Sessions are housed within the user's home directory under `~/.lite-code/<sessionId>`.
 *
 * @param sessionId - Unique identifier of the session.
 * @returns Absolute filesystem path to the session directory.
 */
export function getSessionDir(sessionId: string) {
    return path.join(os.homedir(), ".lite-code", sessionId);
}

/**
 * Ensures that the session directory and all its required subdirectories
 * (`plans`, `intermediate_results`, `search_results`, `subagents`) exist on disk.
 *
 * @param sessionId - Unique identifier of the session.
 * @returns Promise that resolves when all directories are created.
 */
export async function ensureSessionFolders(sessionId: string) {
    const sessionDir = getSessionDir(sessionId);
    await fs.mkdir(sessionDir, { recursive: true });
    await Promise.all(
        SESSION_FOLDERS.map(folder =>
            fs.mkdir(path.join(sessionDir, folder), { recursive: true })
        )
    );
}

/**
 * Initializes and persists a brand-new session on disk.
 *
 * Generates a unique 8-character ID, sets up necessary session subdirectories,
 * creates the project tracking directory under `~/.lite-code/projects/<name>`,
 * builds the default session object, and performs an initial immediate save.
 *
 * @param rootPath - Root directory of the project workspace being worked on.
 * @returns The newly created `Session` instance, or `undefined` if creation failed.
 */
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

/**
 * Serializes the high-level metadata of a session to formatted JSON.
 *
 * In the split-file architecture, metadata (tokens, mode, workspace root,
 * settings, tasks) is stored in `session.json`, decoupled from the messages stream.
 *
 * @param session - The session whose metadata is to be serialized.
 * @returns Formatted JSON string representing the session metadata.
 */
export function serializeSessionMetadata(session: Session): string {
    const metadata = {
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        tokensIn: session.tokensIn ?? 0,
        tokensOut: session.tokensOut ?? 0,
        tokensCache: session.tokensCache ?? 0,
        lastPromptTokens: session.lastPromptTokens ?? 0,
        contextLength: session.contextLength ?? 131_072,
        agentMode: session.agentMode || "plan",
        rootPath: session.rootPath || "",
        settings: session.settings || {
            autoAcceptEdits: false,
            autoPlan: false,
            fullMode: false,
        },
        tasks: session.tasks || [],
    };
    return JSON.stringify(metadata, null, 2);
}

/**
 * Serializes chat messages and session flags into JSON Lines (JSONL) format.
 *
 * Supports incremental/append serialization via `startIndex`:
 * - If `startIndex === 0`, flags positioned at the beginning (`messageIndex === 0`) are emitted first.
 * - Each message from `startIndex` onwards is emitted as a `{ type: "message", ... }` line.
 * - Any flags belonging after a message (`messageIndex === i + 1`) are emitted following that message.
 * - Any flags positioned at the end (`messageIndex === messages.length`) are emitted when `startIndex === messages.length`.
 *
 * @param messages - Array of chat messages.
 * @param flags - Array of session flags (compaction markers, context level markers).
 * @param startIndex - Optional zero-based index to start serializing messages from (for append mode). Defaults to 0.
 * @returns Serialized JSONL string with trailing newline, or empty string if no new items.
 */
export function serializeMessagesAndFlags(
    messages: ChatMessage[],
    flags: SessionFlag[] = [],
    startIndex: number = 0
): string {
    const lines: string[] = [];

    // Group flags by messageIndex
    const flagsByIndex = new Map<number, SessionFlag[]>();
    for (const flag of flags) {
        const idx = flag.messageIndex;
        if (!flagsByIndex.has(idx)) flagsByIndex.set(idx, []);
        flagsByIndex.get(idx)!.push(flag);
    }

    // Flags at position 0 (before any messages), only when starting from 0
    if (startIndex === 0) {
        for (const flag of flagsByIndex.get(0) || []) {
            lines.push(JSON.stringify({ type: "flag", ...flag }));
        }
    }

    for (let i = startIndex; i < messages.length; i++) {
        lines.push(JSON.stringify({ type: "message", ...messages[i] }));
        // Flags positioned immediately after this message (messageIndex === i + 1)
        for (const flag of flagsByIndex.get(i + 1) || []) {
            lines.push(JSON.stringify({ type: "flag", ...flag }));
        }
    }

    // Flags positioned at messages.length when starting from the end (e.g. appending new flags only)
    if (startIndex === messages.length) {
        for (const flag of flagsByIndex.get(messages.length) || []) {
            lines.push(JSON.stringify({ type: "flag", ...flag }));
        }
    }

    return lines.length > 0 ? lines.join("\n") + "\n" : "";
}

/**
 * Parses lines from `messages.jsonl` into arrays of messages and flags.
 *
 * Reconstructs flags with their proper `messageIndex` based on their sequential position
 * relative to the messages parsed up to that point. Ignores malformed lines safely.
 *
 * @param jsonlContent - Raw JSONL string read from disk.
 * @returns Object containing parsed `messages` and `flags`.
 */
export function parseMessagesFromJSONL(jsonlContent: string): { messages: ChatMessage[]; flags: SessionFlag[] } {
    const trimmed = jsonlContent.trim();
    if (!trimmed) return { messages: [], flags: [] };

    const lines = trimmed.split(/\r?\n/).filter(line => line.trim().length > 0);
    const messages: ChatMessage[] = [];
    const flags: SessionFlag[] = [];
    let messageCount = 0;

    for (const line of lines) {
        try {
            const item = JSON.parse(line);
            if (!item || typeof item !== "object") continue;

            if (item.type === "message") {
                const { type, ...msgData } = item;
                messages.push(msgData as ChatMessage);
                messageCount++;
            } else if (item.type === "flag") {
                const { type, ...flagData } = item;
                (flagData as SessionFlag).messageIndex = messageCount;
                flags.push(flagData as SessionFlag);
            }
        } catch {
            // Ignore malformed line
        }
    }

    return { messages, flags };
}

/**
 * Normalizes any session path (directory path, `session.json`, or legacy `session.jsonl`)
 * into the standard filesystem locations used across the split-file architecture.
 *
 * @param sessionPath - Path to the session directory or any session file.
 * @returns Object containing paths to `dir`, `metaFile` (session.json), `messagesFile` (messages.jsonl),
 *          and `legacyJsonlFile` (session.jsonl).
 */
export function resolveSessionPaths(sessionPath: string): {
    dir: string;
    metaFile: string;
    messagesFile: string;
    legacyJsonlFile: string;
} {
    const isFile = sessionPath.endsWith(".json") || sessionPath.endsWith(".jsonl");
    const dir = isFile ? path.dirname(sessionPath) : sessionPath;
    return {
        dir,
        metaFile: path.join(dir, "session.json"),
        messagesFile: path.join(dir, "messages.jsonl"),
        legacyJsonlFile: path.join(dir, "session.jsonl"),
    };
}

/**
 * Computes a lightweight checksum/signature string for a message to detect mutations.
 *
 * Used during append validation to ensure that existing message history has not been
 * modified or truncated before appending new messages.
 *
 * @param msg - The chat message to compute a signature for, if any.
 * @returns A string signature composed of role, content length, and timestamp.
 */
export function getMessageSignature(msg?: ChatMessage): string {
    if (!msg) return "";
    return `${msg.role}:${msg.content?.length || 0}:${msg.metadata?.time || ""}`;
}

/**
 * Computes a signature string for an array of flags to detect modifications, removals, or reordering.
 *
 * Used during append validation to ensure that existing flags have not been modified or removed,
 * and that any new flags are positioned at or after newly appended messages.
 *
 * @param flags - Array of session flags.
 * @returns A string signature identifying the sequence of flags.
 */
export function getFlagsSignature(flags: SessionFlag[]): string {
    if (!flags || flags.length === 0) return "";
    return flags.map(f => `${f.subtype}:${f.messageIndex}:${f.timestamp}`).join("|");
}

/**
 * Serializes an entire session into a legacy single monolithic JSONL file (`session.jsonl`).
 *
 * Preserves backwards compatibility:
 * - Line 1: Header object with session metadata.
 * - Followed sequentially by messages, flags (placed after corresponding messages), and tasks.
 *
 * @param session - The session object to serialize.
 * @returns JSONL formatted string containing all session records.
 */
export function serializeSessionToJSONL(session: Session): string {
    const header = {
        type: "header",
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        tokensIn: session.tokensIn,
        tokensOut: session.tokensOut,
        tokensCache: session.tokensCache ?? 0,
        lastPromptTokens: session.lastPromptTokens,
        contextLength: session.contextLength,
        agentMode: session.agentMode,
        rootPath: session.rootPath,
        settings: session.settings
    };

    const lines: string[] = [JSON.stringify(header)];

    const flagsByIndex = new Map<number, SessionFlag[]>();
    if (session.flags) {
        for (const flag of session.flags) {
            const idx = flag.messageIndex;
            if (!flagsByIndex.has(idx)) flagsByIndex.set(idx, []);
            flagsByIndex.get(idx)!.push(flag);
        }
    }

    for (const flag of flagsByIndex.get(0) || []) {
        lines.push(JSON.stringify({ type: "flag", ...flag }));
    }

    if (session.messages) {
        for (let i = 0; i < session.messages.length; i++) {
            lines.push(JSON.stringify({ type: "message", ...session.messages[i] }));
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

/**
 * Parses a legacy monolithic JSONL or legacy monolithic JSON session string into a `Session` object.
 *
 * Handles both JSON Lines format (header, messages, flags, tasks) and raw JSON formats.
 *
 * @param jsonlContent - Raw file content to parse.
 * @returns Fully constructed `Session` object, or `null` if parsing fails or ID is absent.
 */
export function parseSessionFromJSONL(jsonlContent: string): Session | null {
    const trimmed = jsonlContent.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith("{") && !trimmed.startsWith('{"type":')) {
        try {
            const rawParsed = JSON.parse(trimmed);
            if (rawParsed && rawParsed.id && Array.isArray(rawParsed.messages)) {
                return rawParsed as Session;
            }
        } catch {}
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
                (flagData as SessionFlag).messageIndex = messageCount;
                session.flags!.push(flagData as SessionFlag);
            } else if (!session.id && item.id && item.createdAt) {
                return item as Session;
            }
        } catch {}
    }

    if (!session.id) return null;

    return {
        id: session.id,
        createdAt: session.createdAt || new Date().toISOString(),
        updatedAt: session.updatedAt || new Date().toISOString(),
        tokensIn: session.tokensIn ?? 0,
        tokensOut: session.tokensOut ?? 0,
        tokensCache: session.tokensCache ?? 0,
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

/**
 * Writes data to a target file atomically using a temporary file and same-filesystem rename.
 *
 * Also maintains a non-empty `.bak` backup copy of the target file prior to replacement,
 * ensuring zero file truncation or data loss in the event of unexpected process crashes or power loss.
 *
 * @param targetPath - Absolute path of destination file.
 * @param data - String data to write.
 * @throws Error if directory creation, writing, or renaming fails.
 */
export async function writeAtomic(targetPath: string, data: string): Promise<void> {
    const dir = path.dirname(targetPath);
    await fs.mkdir(dir, { recursive: true });

    // Temp file in the same directory (guarantees same-filesystem atomic rename)
    const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}.${randomUUID().slice(0, 6)}`);

    try {
        await fs.writeFile(tmpPath, data, "utf-8");

        // Keep a backup of the existing non-empty file
        try {
            const stats = await fs.stat(targetPath);
            if (stats.size > 0) {
                const bakPath = targetPath + ".bak";
                await fs.copyFile(targetPath, bakPath);
            }
        } catch {
            // Target file doesn't exist yet
        }

        await fs.rename(tmpPath, targetPath);
    } catch (error) {
        await fs.unlink(tmpPath).catch(() => {});
        throw error;
    }
}

/**
 * Synchronous equivalent of `writeAtomic`.
 *
 * Used primarily during process exit handlers (`beforeExit`, `exit`) where async operations
 * cannot be awaited reliably by Node.js.
 *
 * @param targetPath - Absolute path of destination file.
 * @param data - String data to write.
 * @throws Error if writing or renaming fails.
 */
export function writeAtomicSync(targetPath: string, data: string): void {
    const dir = path.dirname(targetPath);
    fsSync.mkdirSync(dir, { recursive: true });

    const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}`);
    try {
        fsSync.writeFileSync(tmpPath, data, "utf-8");

        try {
            const stats = fsSync.statSync(targetPath);
            if (stats.size > 0) {
                const bakPath = targetPath + ".bak";
                fsSync.copyFileSync(targetPath, bakPath);
            }
        } catch {
            // Target doesn't exist yet
        }

        fsSync.renameSync(tmpPath, targetPath);
    } catch (error) {
        try {
            fsSync.unlinkSync(tmpPath);
        } catch {}
        throw error;
    }
}

interface SessionLogState {
    persistedMessageCount: number;
    persistedFlagCount: number;
    lastPersistedMessageSignature?: string;
    lastPersistedFlagsSignature?: string;
}

const sessionLogStates = new Map<string, SessionLogState>();

/**
 * Loads a session from disk with multi-tier fallback, self-healing, and automatic format migration.
 *
 * Loading resolution order:
 * 1. Split architecture: reads metadata from `session.json` and messages/flags from `messages.jsonl`.
 *    If either file is corrupted/0 bytes, automatically recovers from corresponding `.bak` backup.
 * 2. Monolithic JSON: reads legacy `session.json` with embedded `messages` array, and automatically
 *    migrates it to the split format.
 * 3. Monolithic JSONL: reads legacy `session.jsonl` (or `.bak`), parses it, and automatically
 *    migrates it to the split format.
 * 4. Crash recovery: searches directory for orphaned `.*.tmp.*` files to reconstruct the session.
 *
 * Updates internal log tracking state so subsequent saves know how many messages have already been persisted.
 *
 * @param sessionPath - Path to the session directory or any of its session files.
 * @returns Fully hydrated `Session` object, or `null` if the session could not be loaded.
 */
export async function loadSession(sessionPath: string): Promise<Session | null> {
    try {
        const { dir, metaFile, messagesFile, legacyJsonlFile } = resolveSessionPaths(sessionPath);

        let metaContent: string | null = null;
        let isLegacyJson = false;

        // Try reading session.json
        try {
            metaContent = await fs.readFile(metaFile, "utf-8");
        } catch (err: any) {
            if (err.code !== "ENOENT") throw err;
        }

        let recoveredMetaFromBak = false;
        // If session.json is empty (e.g. 0 bytes from crash), try backup session.json.bak
        if (!metaContent || metaContent.trim().length === 0) {
            try {
                metaContent = await fs.readFile(metaFile + ".bak", "utf-8");
                if (metaContent && metaContent.trim().length > 0) {
                    recoveredMetaFromBak = true;
                }
            } catch {}
        }

        let parsedMeta: any = null;
        if (metaContent && metaContent.trim().length > 0) {
            try {
                parsedMeta = JSON.parse(metaContent);
                // Check if it's an old monolithic JSON file (has parsedMeta.messages array)
                if (parsedMeta && Array.isArray(parsedMeta.messages) && parsedMeta.id) {
                    isLegacyJson = true;
                }
            } catch {
                parsedMeta = null;
            }
        }

        // Case 1: Split architecture (session.json has metadata, not monolithic)
        if (parsedMeta && parsedMeta.id && !isLegacyJson) {
            let messagesContent: string | null = null;
            let recoveredMessagesFromBak = false;
            try {
                messagesContent = await fs.readFile(messagesFile, "utf-8");
            } catch (err: any) {
                if (err.code !== "ENOENT") throw err;
            }

            if (!messagesContent || messagesContent.trim().length === 0) {
                try {
                    messagesContent = await fs.readFile(messagesFile + ".bak", "utf-8");
                    if (messagesContent && messagesContent.trim().length > 0) {
                        recoveredMessagesFromBak = true;
                    }
                } catch {}
            }

            let messages: ChatMessage[] = [];
            let flags: SessionFlag[] = [];

            if (messagesContent && messagesContent.trim().length > 0) {
                const parsedLog = parseMessagesFromJSONL(messagesContent);
                messages = parsedLog.messages;
                flags = parsedLog.flags;
            } else {
                // If messages.jsonl was missing, check legacy session.jsonl
                try {
                    const legacyContent = await fs.readFile(legacyJsonlFile, "utf-8");
                    if (legacyContent && legacyContent.trim().length > 0) {
                        const legacyParsed = parseSessionFromJSONL(legacyContent);
                        if (legacyParsed) {
                            messages = legacyParsed.messages || [];
                            flags = legacyParsed.flags || [];
                        }
                    }
                } catch {}
            }

            const session: Session = {
                id: parsedMeta.id,
                createdAt: parsedMeta.createdAt || new Date().toISOString(),
                updatedAt: parsedMeta.updatedAt || new Date().toISOString(),
                tokensIn: parsedMeta.tokensIn ?? 0,
                tokensOut: parsedMeta.tokensOut ?? 0,
                tokensCache: parsedMeta.tokensCache ?? 0,
                lastPromptTokens: parsedMeta.lastPromptTokens ?? 0,
                contextLength: parsedMeta.contextLength ?? 131_072,
                agentMode: parsedMeta.agentMode || "plan",
                rootPath: parsedMeta.rootPath || "",
                settings: parsedMeta.settings || {
                    autoAcceptEdits: false,
                    autoPlan: false,
                    fullMode: false,
                },
                tasks: parsedMeta.tasks || [],
                messages,
                flags,
            };

            sessionLogStates.set(dir, {
                persistedMessageCount: messages.length,
                persistedFlagCount: flags.length,
                lastPersistedMessageSignature: messages.length > 0
                    ? getMessageSignature(messages[messages.length - 1])
                    : "",
                lastPersistedFlagsSignature: getFlagsSignature(flags),
            });

            if (recoveredMetaFromBak && metaContent) {
                console.warn(`[lite-code] Successfully recovered session metadata from backup ${metaFile}.bak`);
                await writeAtomic(metaFile, metaContent).catch(() => {});
            }
            if (recoveredMessagesFromBak && messagesContent) {
                console.warn(`[lite-code] Successfully recovered messages from backup ${messagesFile}.bak`);
                await writeAtomic(messagesFile, messagesContent).catch(() => {});
            }

            return session;
        }

        // Case 2: Monolithic legacy JSON file (messages array inside session.json)
        if (isLegacyJson && parsedMeta && parsedMeta.id) {
            const session = parsedMeta as Session;
            sessionLogStates.set(dir, {
                persistedMessageCount: session.messages?.length || 0,
                persistedFlagCount: session.flags?.length || 0,
                lastPersistedMessageSignature: session.messages?.length
                    ? getMessageSignature(session.messages[session.messages.length - 1])
                    : "",
                lastPersistedFlagsSignature: getFlagsSignature(session.flags || []),
            });
            // Migrate to split format immediately
            await saveSession(session, metaFile, { immediate: true });
            return session;
        }

        // Case 3: Legacy session.jsonl file
        let legacyContent: string | null = null;
        try {
            legacyContent = await fs.readFile(legacyJsonlFile, "utf-8");
        } catch (err: any) {
            if (err.code !== "ENOENT") throw err;
        }

        if (!legacyContent || legacyContent.trim().length === 0) {
            try {
                legacyContent = await fs.readFile(legacyJsonlFile + ".bak", "utf-8");
            } catch {}
        }

        if (legacyContent && legacyContent.trim().length > 0) {
            const session = parseSessionFromJSONL(legacyContent);
            if (session && session.id) {
                sessionLogStates.set(dir, {
                    persistedMessageCount: session.messages?.length || 0,
                    persistedFlagCount: session.flags?.length || 0,
                    lastPersistedMessageSignature: session.messages?.length
                        ? getMessageSignature(session.messages[session.messages.length - 1])
                        : "",
                    lastPersistedFlagsSignature: getFlagsSignature(session.flags || []),
                });
                // Migrate to split format immediately
                await saveSession(session, metaFile, { immediate: true });
                return session;
            }
        }

        // Self-healing fallback: check any .tmp files in the directory as a last resort
        try {
            const files = await fs.readdir(dir);
            const tmpFiles = files
                .filter(f => f.includes(".tmp.") && f.startsWith("."))
                .sort()
                .reverse();

            for (const tmpFile of tmpFiles) {
                try {
                    const tmpContent = await fs.readFile(path.join(dir, tmpFile), "utf-8");
                    if (tmpContent && tmpContent.trim().length > 0) {
                        const recovered = parseSessionFromJSONL(tmpContent);
                        if (recovered && recovered.id) {
                            console.warn(`[lite-code] Successfully recovered session ${recovered.id} from temporary file ${tmpFile}`);
                            await saveSession(recovered, metaFile, { immediate: true });
                            return recovered;
                        }
                    }
                } catch {}
            }
        } catch {}

        return null;
    } catch (error) {
        console.error("Error loading session:", error);
        return null;
    }
}

interface PendingSessionEntry {
    session: Session;
    timer: NodeJS.Timeout | null;
    inFlight: boolean;
    hasQueuedWrite: boolean;
}

const pendingSessions = new Map<string, PendingSessionEntry>();

/**
 * Flushes pending session writes for a specific session file to disk.
 *
 * Implements the core split-architecture persistence logic:
 * - Writes `session.json` (metadata) via atomic write (~1 KB).
 * - For `messages.jsonl`: if existing persisted message prefix matches and new messages/flags
 *   were appended, appends only the new lines with `fs.appendFile` (O(new_messages) cost).
 * - If history was truncated, compacted, or modified, performs an atomic rewrite of `messages.jsonl`.
 * - Handles concurrent queueing if another write is already in-flight.
 *
 * @param sessionFile - Path to the session file (e.g. `session.json`).
 */
async function flushSessionEntry(sessionFile: string): Promise<void> {
    const entry = pendingSessions.get(sessionFile);
    if (!entry) return;

    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }

    if (entry.inFlight) {
        entry.hasQueuedWrite = true;
        return;
    }

    entry.inFlight = true;
    try {
        while (true) {
            entry.hasQueuedWrite = false;
            const currentSession = entry.session;
            const { dir, metaFile, messagesFile } = resolveSessionPaths(sessionFile);

            await fs.mkdir(dir, { recursive: true });

            // 1. Write metadata (session.json) - small ~1 KB atomic write
            const metaData = serializeSessionMetadata(currentSession);
            await writeAtomic(metaFile, metaData);

            // 2. Write messages (messages.jsonl)
            let logState = sessionLogStates.get(dir);
            if (!logState) {
                logState = { persistedMessageCount: 0, persistedFlagCount: 0 };
                sessionLogStates.set(dir, logState);
            }

            const messages = currentSession.messages || [];
            const flags = currentSession.flags || [];

            let messagesFileExists = false;
            try {
                const s = await fs.stat(messagesFile);
                messagesFileExists = s.size > 0;
            } catch {
                messagesFileExists = false;
            }

            const lastSig = messages.length > 0 && logState.persistedMessageCount > 0
                ? getMessageSignature(messages[logState.persistedMessageCount - 1])
                : "";

            const prevFlagsSig = getFlagsSignature(flags.slice(0, logState.persistedFlagCount));
            const priorFlagsUnchanged = logState.persistedFlagCount === 0 || prevFlagsSig === (logState.lastPersistedFlagsSignature ?? "");

            const newFlags = flags.slice(logState.persistedFlagCount);
            const allNewFlagsAtEnd = newFlags.every(f => f.messageIndex >= logState.persistedMessageCount);

            const canAppend = messagesFileExists &&
                messages.length >= logState.persistedMessageCount &&
                flags.length >= logState.persistedFlagCount &&
                priorFlagsUnchanged &&
                allNewFlagsAtEnd &&
                (logState.persistedMessageCount === 0 || lastSig === logState.lastPersistedMessageSignature);

            if (canAppend) {
                const newMessagesCount = messages.length - logState.persistedMessageCount;
                const newFlagsCount = flags.length - logState.persistedFlagCount;

                if (newMessagesCount > 0 || newFlagsCount > 0) {
                    // Keep a backup before appending if none exists yet
                    try {
                        await fs.copyFile(messagesFile, messagesFile + ".bak");
                    } catch {}

                    const appendChunk = serializeMessagesAndFlags(messages, flags, logState.persistedMessageCount);
                    if (appendChunk) {
                        await fs.appendFile(messagesFile, appendChunk, "utf-8");
                    }
                    logState.persistedMessageCount = messages.length;
                    logState.persistedFlagCount = flags.length;
                    logState.lastPersistedMessageSignature = messages.length > 0
                        ? getMessageSignature(messages[messages.length - 1])
                        : "";
                    logState.lastPersistedFlagsSignature = getFlagsSignature(flags);
                }
            } else {
                // Full atomic rewrite of messages.jsonl (initial write, /clear, /compact, or modified prefix)
                const fullChunk = serializeMessagesAndFlags(messages, flags, 0);
                await writeAtomic(messagesFile, fullChunk);
                logState.persistedMessageCount = messages.length;
                logState.persistedFlagCount = flags.length;
                logState.lastPersistedMessageSignature = messages.length > 0
                    ? getMessageSignature(messages[messages.length - 1])
                    : "";
                logState.lastPersistedFlagsSignature = getFlagsSignature(flags);
            }

            if (!entry.hasQueuedWrite && entry.session === currentSession) {
                break;
            }
        }
    } catch (error) {
        console.error(`Failed to save session to ${sessionFile}:`, error);
    } finally {
        entry.inFlight = false;
        if (entry.hasQueuedWrite) {
            entry.hasQueuedWrite = false;
            flushSessionEntry(sessionFile).catch(err => {
                console.error("Error in queued session write:", err);
            });
        } else if (!entry.timer) {
            pendingSessions.delete(sessionFile);
        }
    }
}

/**
 * Schedules a session to be saved to disk, debounced by default or executed immediately.
 *
 * Uses a 150ms debounce window for standard updates to coalesce rapid token streaming and state events.
 * Passing `options.immediate: true` flushes pending changes immediately without waiting for the timer.
 *
 * @param session - The session state to persist.
 * @param sessionFile - Destination session file path (typically `session.json`).
 * @param options - Save options; set `immediate: true` for synchronous/unbuffered execution.
 */
export async function saveSession(session: Session, sessionFile: string, options?: { immediate?: boolean }) {
    if (!session || !session.id) return;

    let entry = pendingSessions.get(sessionFile);
    if (!entry) {
        entry = {
            session,
            timer: null,
            inFlight: false,
            hasQueuedWrite: false,
        };
        pendingSessions.set(sessionFile, entry);
    } else {
        entry.session = session;
    }

    if (options?.immediate) {
        if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
        }
        await flushSessionEntry(sessionFile);
    } else {
        if (!entry.timer && !entry.inFlight) {
            entry.timer = setTimeout(() => {
                if (entry) entry.timer = null;
                flushSessionEntry(sessionFile).catch(err => {
                    console.error("Error saving debounced session:", err);
                });
            }, 150);
        } else if (entry.inFlight) {
            entry.hasQueuedWrite = true;
        }
    }
}

/**
 * Synchronously flushes all pending in-memory session changes across all active sessions.
 *
 * Called on Node process lifecycle events (`beforeExit`, `exit`) to ensure no unsaved
 * messages or metadata are lost when the application shuts down or is terminated.
 */
export function flushAllSessionsSync(): void {
    for (const [sessionFile, entry] of pendingSessions.entries()) {
        if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
        }
        try {
            const { dir, metaFile, messagesFile } = resolveSessionPaths(sessionFile);
            fsSync.mkdirSync(dir, { recursive: true });

            // 1. Meta sync write
            const metaData = serializeSessionMetadata(entry.session);
            writeAtomicSync(metaFile, metaData);

            // 2. Messages sync append or rewrite
            const logState = sessionLogStates.get(dir) || { persistedMessageCount: 0, persistedFlagCount: 0 };
            const messages = entry.session.messages || [];
            const flags = entry.session.flags || [];

            let messagesFileExists = false;
            try {
                const s = fsSync.statSync(messagesFile);
                messagesFileExists = s.size > 0;
            } catch {
                messagesFileExists = false;
            }

            const lastSig = messages.length > 0 && logState.persistedMessageCount > 0
                ? getMessageSignature(messages[logState.persistedMessageCount - 1])
                : "";

            const prevFlagsSig = getFlagsSignature(flags.slice(0, logState.persistedFlagCount));
            const priorFlagsUnchanged = logState.persistedFlagCount === 0 || prevFlagsSig === (logState.lastPersistedFlagsSignature ?? "");

            const newFlags = flags.slice(logState.persistedFlagCount);
            const allNewFlagsAtEnd = newFlags.every(f => f.messageIndex >= logState.persistedMessageCount);

            const canAppend = messagesFileExists &&
                messages.length >= logState.persistedMessageCount &&
                flags.length >= logState.persistedFlagCount &&
                priorFlagsUnchanged &&
                allNewFlagsAtEnd &&
                (logState.persistedMessageCount === 0 || lastSig === logState.lastPersistedMessageSignature);

            if (canAppend) {
                const newMessagesCount = messages.length - logState.persistedMessageCount;
                const newFlagsCount = flags.length - logState.persistedFlagCount;
                if (newMessagesCount > 0 || newFlagsCount > 0) {
                    const appendChunk = serializeMessagesAndFlags(messages, flags, logState.persistedMessageCount);
                    if (appendChunk) {
                        fsSync.appendFileSync(messagesFile, appendChunk, "utf-8");
                    }
                }
            } else {
                const fullChunk = serializeMessagesAndFlags(messages, flags, 0);
                writeAtomicSync(messagesFile, fullChunk);
            }
        } catch (error) {
            console.error(`Failed to flush session sync to ${sessionFile}:`, error);
        }
    }
    pendingSessions.clear();
}

if (typeof process !== "undefined" && process.on) {
    process.on("beforeExit", () => {
        flushAllSessionsSync();
    });
    process.on("exit", () => {
        flushAllSessionsSync();
    });
}

/**
 * Deletes a session and cancels any pending debounced writes or timers for it.
 *
 * Cleans up all files associated with the session:
 * `session.json`, `session.json.bak`, `messages.jsonl`, `messages.jsonl.bak`,
 * `session.jsonl`, and `session.jsonl.bak`.
 *
 * @param sessionPath - Path to the session directory or session file to delete.
 */
export async function deleteSession(sessionPath: string) {
    const { dir } = resolveSessionPaths(sessionPath);

    const entry = pendingSessions.get(sessionPath);
    if (entry?.timer) {
        clearTimeout(entry.timer);
    }
    pendingSessions.delete(sessionPath);
    sessionLogStates.delete(dir);

    const filesToDelete = [
        path.join(dir, "session.json"),
        path.join(dir, "session.json.bak"),
        path.join(dir, "messages.jsonl"),
        path.join(dir, "messages.jsonl.bak"),
        path.join(dir, "session.jsonl"),
        path.join(dir, "session.jsonl.bak"),
    ];

    for (const f of filesToDelete) {
        try {
            await fs.unlink(f);
        } catch {}
    }
}

/**
 * Returns the primary file path (`session.json`) for a given session ID.
 *
 * In the split-file architecture, `session.json` acts as the entry point file for the session.
 *
 * @param sessionId - Unique identifier of the session.
 * @returns Absolute filesystem path to `session.json`.
 */
export function getSessionPath(sessionId: string) {
    return path.join(getSessionDir(sessionId), "session.json");
}

