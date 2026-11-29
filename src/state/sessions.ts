import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import type { ChatMessage } from "../providers/types.js";
import type { Task } from "../helpers/types.js";
import type { AgentMode } from "../agents/modes.js";
import type { ShellApprovalRule } from "../tools/guards/shell-classifier/types.js";
import type { SettingsValues } from "../helpers/settings.js";
import { getDefaultSession } from "./appstate.js";
import { getSessionDir, getSessionsDir, getSessionsIndexFile, getProjectsDir } from "./paths.js";

export { getSessionDir };

export type SessionSettings = SettingsValues & {
    /** Optional so session files written before this field existed still parse. */
    reasoningEffort?: string | undefined;
    /** Additional directories the agent is allowed to access and edit in this session. */
    allowedDirs?: string[] | undefined;
    /** Structured semantic and exact shell approval rules approved by the user for this session. */
    shellApprovalRules?: ShellApprovalRule[] | undefined;
};

// --- Session Flag Types ---

export type CompactionFlag = {
    subtype: "compaction";
    timestamp: string;
    model?: string | undefined;
    /** Derived from position in the JSONL file — number of messages before this flag */
    messageIndex: number;
    summary: string;
    trigger?: "user" | "system" | undefined;
    tokens?: number | undefined;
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
    title?: string | undefined;
    createdAt: string;
    updatedAt: string;
    tokensIn: number;
    tokensOut: number;
    tokensCache?: number;
    tokensCacheWrite?: number;
    costUsd?: number;
    lastPromptTokens: number;
    contextLength: number;
    messages: Array<ChatMessage>;
    tasks: Array<Task>;
    flags: Array<SessionFlag>;
    agentMode: AgentMode;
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
 * Sessions live under `~/.lite-code/sessions/<sessionId>`. See `paths.ts` for the
 * full layout.
 *
 * @param sessionId - Unique identifier of the session.
 * @returns Absolute filesystem path to the session directory.
 */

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
export async function createSession(rootPath: string, title?: string) {
    const sessionId = randomUUID().slice(0, 8);
    const sessionFile = getSessionPath(sessionId);
    const projectDirectory = path.join(getProjectsDir(), path.basename(rootPath));
    try {
        await ensureSessionFolders(sessionId);
        await fs.mkdir(projectDirectory, { recursive: true });
        const newSession = await getDefaultSession(sessionId, rootPath, title);
        await saveSession(newSession, sessionFile, { immediate: true });
        trackLiveSession(sessionId);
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
    const metadata: Record<string, any> = {
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        tokensIn: session.tokensIn ?? 0,
        tokensOut: session.tokensOut ?? 0,
        tokensCache: session.tokensCache ?? 0,
        tokensCacheWrite: session.tokensCacheWrite ?? 0,
        costUsd: session.costUsd ?? 0,
        lastPromptTokens: session.lastPromptTokens ?? 0,
        contextLength: session.contextLength ?? 131_072,
        agentMode: session.agentMode || "plan",
        rootPath: session.rootPath || "",
        settings: session.settings || {},
        tasks: session.tasks || [],
    };
    if (session.title) {
        metadata.title = session.title;
    }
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
 * Normalizes any session path (directory path or `session.json`) into the standard
 * filesystem locations used across the split-file architecture.
 *
 * @param sessionPath - Path to the session directory or its metadata file.
 * @returns Object containing paths to `dir`, `metaFile` (session.json) and
 *          `messagesFile` (messages.jsonl).
 */
export function resolveSessionPaths(sessionPath: string): {
    dir: string;
    metaFile: string;
    messagesFile: string;
} {
    const isFile = sessionPath.endsWith(".json") || sessionPath.endsWith(".jsonl");
    const dir = isFile ? path.dirname(sessionPath) : sessionPath;
    return {
        dir,
        metaFile: path.join(dir, "session.json"),
        messagesFile: path.join(dir, "messages.jsonl"),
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
    const imageCount = msg.images?.length || 0;
    return `${msg.role}:${msg.content?.length || 0}:${msg.metadata?.time || ""}${imageCount > 0 ? `:img=${imageCount}` : ""}`;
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
 * True when a session holds no real conversation and is therefore safe to discard.
 *
 * A brand-new session is seeded with two placeholder messages — the ASCII-art
 * banner (`metadata.isAsciiArt`) and the system prompt — so "no user/assistant/
 * tool messages" is the emptiness signal rather than "no messages at all". A
 * session emptied with `/clear` looks the same, which is exactly what should
 * disappear on exit. Tasks count as content: a session that planned real work
 * is worth keeping even if its chat was cleared.
 *
 * The in-memory shape and the on-disk shape are identical, so `isSessionDirEmpty`
 * reuses this single predicate rather than restating it.
 *
 * @param session - The session to inspect.
 * @returns `true` when the session carries no conversation.
 */
export function isSessionEmpty(session: Session): boolean {
    if (session.tasks && session.tasks.length > 0) return false;
    if (session.title) return false;
    return (session.messages ?? []).every(
        msg => msg.role === "system" || msg.metadata?.isAsciiArt === true
    );
}

/**
 * Synchronous on-disk counterpart of `isSessionEmpty`, for shutdown paths where
 * async reads cannot be awaited.
 *
 * Reads `session.json` for its `tasks` and `messages.jsonl` for its message
 * stream, then defers to the shared predicate. A missing or unreadable file
 * yields an empty session — which is the correct read for a half-created one.
 *
 * @param sessionDir - Path to the session directory.
 * @returns `true` when the stored session carries no conversation.
 */
export function isSessionDirEmpty(sessionDir: string): boolean {
    const { metaFile, messagesFile } = resolveSessionPaths(sessionDir);

    let meta: any = null;
    try {
        const raw = fsSync.readFileSync(metaFile, "utf-8");
        if (raw.trim()) meta = JSON.parse(raw);
    } catch {
        // Missing or corrupt metadata — treat as an empty session.
    }

    let messages: ChatMessage[] = [];
    try {
        const log = fsSync.readFileSync(messagesFile, "utf-8");
        messages = parseMessagesFromJSONL(log).messages;
    } catch {
        // No message log yet — an empty message list is correct.
    }

    return isSessionEmpty({
        title: meta?.title,
        messages,
        tasks: Array.isArray(meta?.tasks) ? meta.tasks : [],
    } as Session);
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
 * Loads a session from the split format: metadata in `session.json`, messages and flags
 * in `messages.jsonl`.
 *
 * Self-healing:
 * - If either file is empty (e.g. 0 bytes from a crash), the corresponding `.bak` backup
 *   is read and rewritten back over the empty file.
 * - If `session.json` is missing or corrupt, orphaned `.*.tmp.*` files left behind by an
 *   interrupted atomic write are scanned to recover the metadata and the message log.
 *
 * Updates internal log tracking state so subsequent saves know how many messages have already been persisted.
 *
 * @param sessionPath - Path to the session directory or its metadata file.
 * @returns Fully hydrated `Session` object, or `null` if the session could not be loaded.
 */
export async function loadSession(
    sessionPath: string,
    options?: { trackLive?: boolean }
): Promise<Session | null> {
    try {
        const { dir, metaFile, messagesFile } = resolveSessionPaths(sessionPath);

        let metaContent: string | null = null;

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
            } catch {
                parsedMeta = null;
            }
        }

        if (parsedMeta && parsedMeta.id) {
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
            }

            const session: Session = {
                id: parsedMeta.id,
                ...(parsedMeta.title ? { title: parsedMeta.title } : {}),
                createdAt: parsedMeta.createdAt || new Date().toISOString(),
                updatedAt: parsedMeta.updatedAt || new Date().toISOString(),
                tokensIn: parsedMeta.tokensIn ?? 0,
                tokensOut: parsedMeta.tokensOut ?? 0,
                tokensCache: parsedMeta.tokensCache ?? 0,
                tokensCacheWrite: parsedMeta.tokensCacheWrite ?? 0,
                costUsd: parsedMeta.costUsd ?? 0,
                lastPromptTokens: parsedMeta.lastPromptTokens ?? 0,
                contextLength: parsedMeta.contextLength ?? 131_072,
                agentMode: parsedMeta.agentMode || "plan",
                rootPath: parsedMeta.rootPath || "",
                settings: parsedMeta.settings || {},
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

            if (options?.trackLive !== false) {
                trackLiveSession(session.id);
            }
            return session;
        }

        // Self-healing fallback: `session.json` is missing or unreadable, so rebuild it from
        // the temporary files an interrupted atomic write left behind.
        let messagesContent: string | null = null;
        try {
            const files = await fs.readdir(dir);
            const tmpFiles = files
                .filter(f => f.includes(".tmp.") && f.startsWith("."))
                .sort()
                .reverse();

            for (const tmpFile of tmpFiles) {
                try {
                    const tmpContent = await fs.readFile(path.join(dir, tmpFile), "utf-8");
                    if (!tmpContent || tmpContent.trim().length === 0) continue;

                    if (tmpFile.includes("messages.jsonl")) {
                        if (!messagesContent) {
                            messagesContent = tmpContent;
                            await writeAtomic(messagesFile, tmpContent).catch(() => {});
                        }
                    } else if (!parsedMeta) {
                        try {
                            const tmpMeta = JSON.parse(tmpContent);
                            if (tmpMeta && tmpMeta.id) {
                                parsedMeta = tmpMeta;
                                metaContent = tmpContent;
                                console.warn(`[lite-code] Successfully recovered session metadata from temporary file ${tmpFile}`);
                                await writeAtomic(metaFile, tmpContent).catch(() => {});
                            }
                        } catch {
                            // Not metadata — keep scanning.
                        }
                    }

                    if (parsedMeta && messagesContent) {
                        break;
                    }
                } catch {}
            }
        } catch {}

        if (!parsedMeta || !parsedMeta.id) return null;

        const recoveredLog = messagesContent
            ? parseMessagesFromJSONL(messagesContent)
            : { messages: [], flags: [] as SessionFlag[] };

        const session: Session = {
            id: parsedMeta.id,
            ...(parsedMeta.title ? { title: parsedMeta.title } : {}),
            createdAt: parsedMeta.createdAt || new Date().toISOString(),
            updatedAt: parsedMeta.updatedAt || new Date().toISOString(),
            tokensIn: parsedMeta.tokensIn ?? 0,
            tokensOut: parsedMeta.tokensOut ?? 0,
            tokensCache: parsedMeta.tokensCache ?? 0,
            tokensCacheWrite: parsedMeta.tokensCacheWrite ?? 0,
            costUsd: parsedMeta.costUsd ?? 0,
            lastPromptTokens: parsedMeta.lastPromptTokens ?? 0,
            contextLength: parsedMeta.contextLength ?? 131_072,
            agentMode: parsedMeta.agentMode || "plan",
            rootPath: parsedMeta.rootPath || "",
            settings: parsedMeta.settings || {},
            tasks: parsedMeta.tasks || [],
            messages: recoveredLog.messages,
            flags: recoveredLog.flags,
        };

        sessionLogStates.set(dir, {
            persistedMessageCount: session.messages.length,
            persistedFlagCount: session.flags.length,
            lastPersistedMessageSignature: session.messages.length > 0
                ? getMessageSignature(session.messages[session.messages.length - 1])
                : "",
            lastPersistedFlagsSignature: getFlagsSignature(session.flags),
        });

        if (options?.trackLive !== false) {
            trackLiveSession(session.id);
        }
        return session;
    } catch (error) {
        console.error("Error loading session:", error);
        return null;
    }
}

interface PendingSessionEntry {
    session: Session;
    timer: NodeJS.Timeout | null;
    inFlight: boolean;
    inFlightPromise: Promise<void> | null;
    hasQueuedWrite: boolean;
    cancelled: boolean;
}

const pendingSessions = new Map<string, PendingSessionEntry>();

/**
 * Ids of sessions this process made live — the ones it created or resumed.
 *
 * Exit cleanup is scoped to these rather than every directory under `sessions/`,
 * so a second running instance's fresh session is never deleted out from under it.
 */
const liveSessionIds = new Set<string>();

/**
 * Ids of ephemeral sessions (e.g. headless runs with `persistSession: false`)
 * whose files are written during execution and deleted on dispose or process exit.
 */
const ephemeralSessionIds = new Set<string>();

/** Cleanup runs at most once per process — both `beforeExit` and `exit` fire. */
let cleanupRan = false;

/** Registers a session id as live, making it eligible for exit-time cleanup. */
function trackLiveSession(sessionId: string): void {
    if (sessionId) liveSessionIds.add(sessionId);
}

/** Registers an ephemeral session id to be deleted on dispose or process exit. */
export function trackEphemeralSession(sessionId: string): void {
    if (sessionId) ephemeralSessionIds.add(sessionId);
}

/** Removes an ephemeral session id from exit-time deletion tracking. */
export function untrackEphemeralSession(sessionId: string): void {
    if (sessionId) ephemeralSessionIds.delete(sessionId);
}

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
    if (!entry || entry.cancelled) return;

    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }

    if (entry.inFlight) {
        entry.hasQueuedWrite = true;
        if (entry.inFlightPromise) {
            await entry.inFlightPromise;
        }
        return;
    }

    entry.inFlight = true;
    const runFlush = async () => {
        let nextFlush: Promise<void> | null = null;
        try {
            while (true) {
                if (entry.cancelled) break;
                entry.hasQueuedWrite = false;
                const currentSession = entry.session;
                const { dir, metaFile, messagesFile } = resolveSessionPaths(sessionFile);

                await fs.mkdir(dir, { recursive: true });
                if (entry.cancelled) break;

                // 1. Write metadata (session.json) - small ~1 KB atomic write
                const metaData = serializeSessionMetadata(currentSession);
                await writeAtomic(metaFile, metaData);
                if (entry.cancelled) break;

                // 1b. Keep the sessions catalog in sync (one JSONL line, atomic).
                await updateSessionIndexEntry(currentSession).catch(() => {});
                if (entry.cancelled) break;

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

                if (entry.cancelled || (!entry.hasQueuedWrite && entry.session === currentSession)) {
                    break;
                }
            }
        } catch (error) {
            console.error(`Failed to save session to ${sessionFile}:`, error);
        } finally {
            entry.inFlight = false;
            if (!entry.cancelled && entry.hasQueuedWrite) {
                entry.hasQueuedWrite = false;
                nextFlush = flushSessionEntry(sessionFile).catch(err => {
                    console.error("Error in queued session write:", err);
                });
            } else {
                entry.inFlightPromise = null;
                if (!entry.timer) {
                    pendingSessions.delete(sessionFile);
                }
            }
        }
        if (nextFlush) {
            await nextFlush;
        }
    };

    entry.inFlightPromise = runFlush();
    await entry.inFlightPromise;
}

/**
 * Synchronous counterpart of `updateSessionIndexEntry`, used on process exit.
 *
 * Reads the existing catalog, swaps this session's line in, and rewrites the file
 * atomically. Failures are swallowed — the index is a cache that self-heals, so it
 * must never block shutdown.
 */
function writeSessionIndexSync(session: Session): void {
    try {
        const out = getSessionsIndexFile();
        const raw = fsSync.existsSync(out) ? fsSync.readFileSync(out, "utf-8") : "";
        const summary = normalizeSummary({
            id: session.id,
            title: session.title,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            rootPath: session.rootPath,
            agentMode: session.agentMode,
            messageCount: (session.messages || []).length,
            taskCount: (session.tasks || []).length,
            tokensIn: session.tokensIn,
            tokensOut: session.tokensOut,
            tokensCache: session.tokensCache ?? 0,
            tokensCacheWrite: session.tokensCacheWrite ?? 0,
            costUsd: session.costUsd ?? 0,
            contextLength: session.contextLength,
        });

        const next = readIndexLinesSync(raw).filter(s => s.id !== summary.id);
        next.push(summary);
        writeIndexLinesSync(out, next);
    } catch {
        // Non-critical: the index self-heals on next list.
    }
}

/**
 * Synchronous counterpart of `removeSessionIndexEntry`, for shutdown paths.
 *
 * Drops one session's line from the catalog. No stamp file is written: removing
 * the session directory changes the `sessions/` mtime anyway, so `listSessions`
 * rebuilds the index from scratch on next open — which is also the only way to
 * notice that an externally deleted session's line is stale.
 *
 * @param id - Session id whose line should be removed.
 */
function removeSessionIndexEntrySync(id: string): void {
    try {
        const out = getSessionsIndexFile();
        const raw = fsSync.existsSync(out) ? fsSync.readFileSync(out, "utf-8") : "";
        const next = readIndexLinesSync(raw).filter(s => s.id !== id);
        writeIndexLinesSync(out, next);
    } catch {
        // Non-critical: the index self-heals on next list.
    }
}

/** Parses the raw catalog body into summaries, skipping blank and corrupt lines. */
function readIndexLinesSync(raw: string): SessionSummary[] {
    const out: SessionSummary[] = [];
    for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
            const entry = JSON.parse(line);
            if (entry && typeof entry.id === "string" && entry.id) {
                out.push(normalizeSummary(entry));
            }
        } catch {
            // Drop corrupt lines while we're rewriting anyway.
        }
    }
    return out;
}

/** Rewrites the catalog atomically, most recently updated first. */
function writeIndexLinesSync(indexFile: string, summaries: SessionSummary[]): void {
    const sorted = [...summaries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    writeAtomicSync(indexFile, sorted.length ? sorted.map(s => JSON.stringify(s)).join("\n") + "\n" : "");
}

/**
 * Synchronously removes a session directory and its catalog line.
 *
 * Exit handlers cannot await, so this is the `fsSync` counterpart of
 * `deleteSession`. Unlike that function it removes the whole directory, which
 * also clears the `plans/ intermediate_results/ search_results/ subagents/`
 * subdirectories and any `.bak` files left behind by an interrupted write.
 *
 * @param sessionPath - Path to the session directory or its `session.json`.
 */
function deleteSessionDirSync(sessionPath: string): void {
    const { dir } = resolveSessionPaths(sessionPath);

    const metaFile = path.join(dir, "session.json");
    const entry = pendingSessions.get(metaFile);
    if (entry?.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    pendingSessions.delete(metaFile);
    sessionLogStates.delete(dir);

    // Capture the id before the directory is unlinked, so the catalog line can
    // be removed even though we no longer have the file to read it from.
    let sessionId: string | undefined;
    try {
        sessionId = JSON.parse(fsSync.readFileSync(metaFile, "utf-8"))?.id || undefined;
    } catch {
        // Fall back to the directory name below.
    }

    fsSync.rmSync(dir, { recursive: true, force: true });

    const id = sessionId || path.basename(dir);
    if (id) {
        removeSessionIndexEntrySync(id);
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
            inFlightPromise: null,
            hasQueuedWrite: false,
            cancelled: false,
        };
        pendingSessions.set(sessionFile, entry);
    } else {
        entry.session = session;
        entry.cancelled = false;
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
        if (entry.cancelled || ephemeralSessionIds.has(entry.session.id)) {
            continue;
        }
        try {
            const { dir, metaFile, messagesFile } = resolveSessionPaths(sessionFile);
            fsSync.mkdirSync(dir, { recursive: true });

            // 1. Meta sync write
            const metaData = serializeSessionMetadata(entry.session);
            writeAtomicSync(metaFile, metaData);

            // 1b. Sync the sessions catalog line (debounced async writes can't be
            // relied on during process exit).
            writeSessionIndexSync(entry.session);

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

/**
 * Deletes sessions this process left empty, so quitting never litters the
 * sessions manager with untouched sessions.
 *
 * Emptiness is judged from disk rather than from pending state: a session created
 * and never used has already been flushed and dropped from `pendingSessions`, so
 * `flushAllSessionsSync` sees nothing to write and cannot tell it apart from a
 * real one. Running after the flush means messages still held in memory are on
 * disk before a session is judged empty.
 *
 * Only sessions tracked in `liveSessionIds` are considered, so a concurrent
 * instance's freshly created session is never removed. Failures are swallowed —
 * cleanup must never keep the process from exiting.
 */
export function cleanupEmptySessionsSync(): void {
    if (cleanupRan) return;
    cleanupRan = true;

    for (const id of liveSessionIds) {
        try {
            const dir = getSessionDir(id);
            if (!fsSync.existsSync(dir)) continue;
            if (isSessionDirEmpty(dir)) {
                deleteSessionDirSync(dir);
            }
        } catch (error) {
            console.error(`Failed to clean up empty session ${id}:`, error);
        }
    }
    liveSessionIds.clear();
}

/**
 * Synchronously deletes any tracked ephemeral sessions (e.g. headless runs with
 * `persistSession: false`) on process exit when `dispose()` was not reached.
 */
export function cleanupEphemeralSessionsSync(): void {
    for (const id of [...ephemeralSessionIds]) {
        try {
            const dir = getSessionDir(id);
            if (fsSync.existsSync(dir)) {
                deleteSessionDirSync(dir);
            } else {
                removeSessionIndexEntrySync(id);
            }
        } catch (error) {
            console.error(`Failed to clean up ephemeral session ${id}:`, error);
        } finally {
            ephemeralSessionIds.delete(id);
            liveSessionIds.delete(id);
        }
    }
}

if (typeof process !== "undefined" && process.on) {
    process.on("beforeExit", () => {
        flushAllSessionsSync();
        cleanupEmptySessionsSync();
        cleanupEphemeralSessionsSync();
    });
    process.on("exit", () => {
        flushAllSessionsSync();
        cleanupEmptySessionsSync();
        cleanupEphemeralSessionsSync();
    });
}

/**
 * Deletes an entire session directory, cancels any pending/in-flight writes for it,
 * and removes its entry from the sessions catalog.
 */
export async function deleteSessionDir(sessionPath: string): Promise<void> {
    const { dir, metaFile } = resolveSessionPaths(sessionPath);

    const candidateKeys = Array.from(new Set([metaFile, sessionPath, dir]));
    const inFlightPromises: Promise<void>[] = [];
    for (const key of candidateKeys) {
        const entry = pendingSessions.get(key);
        if (!entry) continue;
        entry.cancelled = true;
        entry.hasQueuedWrite = false;
        if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
        }
        if (entry.inFlightPromise) {
            inFlightPromises.push(entry.inFlightPromise);
        }
        pendingSessions.delete(key);
    }
    if (inFlightPromises.length > 0) {
        await Promise.allSettled(inFlightPromises);
    }

    sessionLogStates.delete(dir);

    let sessionId: string | undefined;
    try {
        const raw = await fs.readFile(metaFile, "utf-8");
        sessionId = JSON.parse(raw)?.id || undefined;
    } catch {
        // Fall back to the directory name below.
    }

    const dirId = path.basename(dir);
    if (sessionId) {
        liveSessionIds.delete(sessionId);
        ephemeralSessionIds.delete(sessionId);
    }
    if (dirId) {
        liveSessionIds.delete(dirId);
        ephemeralSessionIds.delete(dirId);
    }

    await fs.rm(dir, { recursive: true, force: true });

    const id = sessionId || dirId;
    if (id) {
        await removeSessionIndexEntry(id).catch(() => {});
    }
}

/**
 * Deletes a session and cancels any pending debounced writes or timers for it.
 *
 * Cleans up all files associated with the session:
 * `session.json`, `session.json.bak`, `messages.jsonl`, and `messages.jsonl.bak`.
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

    // Capture the id before the metadata file is unlinked, so the catalog line
    // can be removed even though we no longer have the file to read it from.
    let sessionId: string | undefined;
    try {
        const raw = await fs.readFile(path.join(dir, "session.json"), "utf-8");
        sessionId = JSON.parse(raw)?.id || undefined;
    } catch {
        // Fall back to the directory name below.
    }

    const filesToDelete = [
        path.join(dir, "session.json"),
        path.join(dir, "session.json.bak"),
        path.join(dir, "messages.jsonl"),
        path.join(dir, "messages.jsonl.bak"),
    ];

    for (const f of filesToDelete) {
        try {
            await fs.unlink(f);
        } catch {}
    }

    // Drop the catalog line so the session disappears from the sessions manager.
    const id = sessionId || path.basename(dir);
    if (id) {
        await removeSessionIndexEntry(id).catch(() => {});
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

/**
 * Lightweight description of a stored session, used to populate the sessions manager
 * without loading message history.
 */
export type SessionSummary = {
    id: string;
    title?: string | undefined;
    createdAt: string;
    updatedAt: string;
    rootPath: string;
    agentMode: "plan" | "build";
    messageCount: number;
    taskCount: number;
    tokensIn: number;
    tokensOut: number;
    tokensCache: number;
    tokensCacheWrite: number;
    costUsd: number;
    contextLength: number;
};

/**
 * Lists the sessions known to the app, most recently updated first.
 *
 * Reads the single `core/sessions.index.jsonl` catalog — one JSON object per line —
 * instead of opening every session directory. That turns listing hundreds of sessions
 * from hundreds of file reads into one.
 *
 * The index is a cache, not the source of truth. The `sessions/` directory's mtime is
 * recorded in a sidecar whenever the index is written; if the directory's mtime has moved
 * since then (a session was created or removed out from under us — first run, a session
 * created outside the app, an external delete) the index is rebuilt. This is one `stat`
 * instead of a scan, and it does not misfire on sessions whose metadata is empty or
 * corrupt, which never receive an index line by design.
 *
 * @param options.sessionsDir - Directory of session folders. Defaults to `~/.lite-code/sessions`.
 * @param options.indexFile - Index path. Defaults to `~/.lite-code/core/sessions.index.jsonl`.
 * @returns Summaries sorted by `updatedAt` descending.
 */
export async function listSessions(
    options?: { sessionsDir?: string; indexFile?: string }
): Promise<SessionSummary[]> {
    const sessionsDir = options?.sessionsDir ?? getSessionsDir();
    const indexFile = options?.indexFile ?? getSessionsIndexFile();
    const stampFile = indexFile + ".stamp";

    const indexed = await readSessionIndex(indexFile);

    // A missing or empty index always means "never built" — build it now.
    if (indexed.length === 0) {
        return buildSessionIndex(sessionsDir, indexFile);
    }

    // Self-heal only when the sessions directory has changed since the index was written.
    let dirMtime = 0;
    try {
        dirMtime = (await fs.stat(sessionsDir)).mtimeMs;
    } catch {
        // Directory unreadable — serve whatever the index has.
        return indexed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    let stamped = 0;
    try {
        stamped = Number((await fs.readFile(stampFile, "utf-8")).trim());
    } catch {
        stamped = 0;
    }

    if (!stamped || stamped !== dirMtime) {
        return buildSessionIndex(sessionsDir, indexFile);
    }

    return indexed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Reads the index file, returning `[]` when it is missing or unreadable. */
async function readSessionIndex(indexFile: string): Promise<SessionSummary[]> {
    let raw: string;
    try {
        raw = await fs.readFile(indexFile, "utf-8");
    } catch {
        return [];
    }
    if (!raw.trim()) return [];

    const out: SessionSummary[] = [];
    for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
            const entry = JSON.parse(line);
            if (entry && typeof entry.id === "string" && entry.id) out.push(normalizeSummary(entry));
        } catch {
            // Skip a corrupt line rather than losing the whole catalog.
        }
    }
    return out;
}

/** Fills in defaults so an older or hand-edited index line still yields a usable row. */
function normalizeSummary(entry: any): SessionSummary {
    return {
        id: String(entry.id),
        ...(entry.title ? { title: String(entry.title) } : {}),
        createdAt: entry.createdAt || "",
        updatedAt: entry.updatedAt || entry.createdAt || "",
        rootPath: entry.rootPath || "",
        agentMode: entry.agentMode === "build" ? "build" : "plan",
        messageCount: Number(entry.messageCount) || 0,
        taskCount: Number(entry.taskCount) || 0,
        tokensIn: Number(entry.tokensIn) || 0,
        tokensOut: Number(entry.tokensOut) || 0,
        tokensCache: Number(entry.tokensCache) || 0,
        tokensCacheWrite: Number(entry.tokensCacheWrite) || 0,
        costUsd: Number(entry.costUsd) || 0,
        contextLength: Number(entry.contextLength) || 131_072,
    };
}

/** Derives the catalog line for a single session directory. */
async function summarizeSessionDir(dir: string): Promise<SessionSummary | null> {
    const { metaFile, messagesFile } = resolveSessionPaths(dir);

    let meta: any = null;
    try {
        const raw = await fs.readFile(metaFile, "utf-8");
        if (raw.trim()) meta = JSON.parse(raw);
    } catch {
        // Missing or corrupt session.json — nothing to list.
    }

    if (!meta || !meta.id) return null;

    let messageCount = 0;
    try {
        const log = await fs.readFile(messagesFile, "utf-8");
        if (log.trim()) messageCount = parseMessagesFromJSONL(log).messages.length;
    } catch {
        messageCount = 0;
    }

    return normalizeSummary({
        ...meta,
        // Metadata carries `tasks` as an array; the index stores a count.
        taskCount: Array.isArray(meta.tasks) ? meta.tasks.length : (meta.taskCount ?? 0),
        messageCount,
    });
}

/**
 * Rebuilds the index by scanning every session directory, then writes it atomically.
 *
 * @returns The freshly built summaries, sorted by `updatedAt` descending.
 */
export async function buildSessionIndex(
    sessionsDir?: string,
    indexFile?: string
): Promise<SessionSummary[]> {
    const dir = sessionsDir ?? getSessionsDir();
    const out = indexFile ?? getSessionsIndexFile();

    let entries: Array<{ name: string; isDirectory: () => boolean }>;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }

    const summaries = await Promise.all(
        entries
            .filter(e => e.isDirectory())
            .map(e => summarizeSessionDir(path.join(dir, e.name)))
    );

    const list = summaries
        .filter((s): s is SessionSummary => s !== null)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    await writeSessionIndex(list, out);

    // Record the directory mtime this index reflects, so `listSessions` can detect
    // later additions/removals with a single stat instead of a full scan.
    try {
        await fs.writeFile(out + ".stamp", String((await fs.stat(dir)).mtimeMs), "utf-8");
    } catch {
        // Without a stamp the next list simply rebuilds — correct, just slower.
    }

    return list;
}

/** Writes the catalog atomically, one compact JSON object per line. */
async function writeSessionIndex(summaries: SessionSummary[], indexFile: string): Promise<void> {
    try {
        const body = summaries.map(s => JSON.stringify(s)).join("\n");
        await writeAtomic(indexFile, body ? body + "\n" : "");
    } catch (err) {
        console.error("Failed to write sessions index:", err);
    }
}

/**
 * Updates a single session's line in the index, preserving the order of other entries.
 *
 * Called from `saveSession` so the catalog tracks `updatedAt`, token totals and task
 * counts as work happens, without a rescan.
 */
export async function updateSessionIndexEntry(
    session: Session,
    indexFile?: string
): Promise<void> {
    const out = indexFile ?? getSessionsIndexFile();
    const summary = normalizeSummary({
        id: session.id,
        title: session.title,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        rootPath: session.rootPath,
        agentMode: session.agentMode,
        messageCount: (session.messages || []).length,
        taskCount: (session.tasks || []).length,
        tokensIn: session.tokensIn,
        tokensOut: session.tokensOut,
        tokensCache: session.tokensCache ?? 0,
        tokensCacheWrite: session.tokensCacheWrite ?? 0,
        costUsd: session.costUsd ?? 0,
        contextLength: session.contextLength,
    });

    const existing = await readSessionIndex(out);
    const next = existing.filter(s => s.id !== summary.id);
    next.push(summary);
    next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    await writeSessionIndex(next, out);
}

/** Removes a session's line from the index after it has been deleted. */
export async function removeSessionIndexEntry(id: string, indexFile?: string): Promise<void> {
    const out = indexFile ?? getSessionsIndexFile();
    const existing = await readSessionIndex(out);
    await writeSessionIndex(existing.filter(s => s.id !== id), out);
}

