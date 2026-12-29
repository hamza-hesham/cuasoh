import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as os from "os";

/**
 * Single source of truth for every on-disk location the app uses.
 *
 * Layout:
 *   ~/.lite-code/
 *     core/                     app-owned data, not session data
 *       config.json
 *       sessions.index.jsonl    catalog of sessions (one JSON object per line)
 *       cache/
 *       skills/
 *       projects/
 *       usage/                    append-only monthly usage & tool ledgers
 *     sessions/
 *       <id>/                   one directory per session
 *         session.json
 *         messages.jsonl
 *         plans/ intermediate_results/ search_results/ subagents/
 *
 * Everything that needs a session path must call `getSessionDir()` rather than
 * joining paths itself, so the layout can change in exactly one place.
 */

export function getBaseDir(): string {
    return path.join(os.homedir(), ".lite-code");
}

export function getCoreDir(): string {
    return path.join(getBaseDir(), "core");
}

export function getSessionsDir(): string {
    return path.join(getBaseDir(), "sessions");
}

export function getConfigFile(): string {
    return path.join(getCoreDir(), "config.json");
}

export function getSessionsIndexFile(): string {
    return path.join(getCoreDir(), "sessions.index.jsonl");
}

export function getCacheDir(): string {
    return path.join(getCoreDir(), "cache");
}

export function getUserSkillsDir(): string {
    return path.join(getCoreDir(), "skills");
}

export function getProjectsDir(): string {
    return path.join(getCoreDir(), "projects");
}

export function getUsageDir(): string {
    return path.join(getCoreDir(), "usage");
}

/**
 * Resolves a session's directory, preferring the new `sessions/<id>` location and
 * falling back to the pre-migration flat `~/.lite-code/<id>` path.
 *
 * The fallback keeps a partially-migrated install working: if a move fails or the
 * app is interrupted mid-migration, existing sessions still resolve to their files.
 */
export function getSessionDir(sessionId: string): string {
    const current = path.join(getSessionsDir(), sessionId);
    if (fsSync.existsSync(current)) return current;

    const legacy = path.join(getBaseDir(), sessionId);
    if (fsSync.existsSync(legacy)) return legacy;

    return current;
}

/** True when a session still lives at the pre-migration flat path. */
export function isLegacySessionDir(sessionId: string): boolean {
    return !fsSync.existsSync(path.join(getSessionsDir(), sessionId))
        && fsSync.existsSync(path.join(getBaseDir(), sessionId));
}

const MIGRATABLE_CORE_ENTRIES = ["config.json", "cache", "skills", "projects"] as const;

/**
 * One-time migration of the pre-`core`/`sessions` layout.
 *
 * Moves `config.json`, `cache/`, `skills/` and `projects/` under `core/`, then moves
 * every session directory (one holding a `session.json`) into `sessions/`. Runs at
 * startup and is idempotent: entries already in their new home are skipped, and a
 * destination that already exists is left alone rather than overwritten.
 *
 * @returns Names of the entries that were moved.
 */
export async function migrateLayout(): Promise<string[]> {
    const moved: string[] = [];
    const base = getBaseDir();
    const core = getCoreDir();
    const sessionsDir = getSessionsDir();

    let entries: string[];
    try {
        entries = await fs.readdir(base);
    } catch {
        return moved;
    }

    await fs.mkdir(core, { recursive: true, mode: 0o700 });
    await fs.mkdir(sessionsDir, { recursive: true });

    for (const name of entries) {
        if (name === "core" || name === "sessions") continue;

        const source = path.join(base, name);
        const isCoreEntry = (MIGRATABLE_CORE_ENTRIES as readonly string[]).includes(name);
        const destination = isCoreEntry ? path.join(core, name) : path.join(sessionsDir, name);

        // Only treat plain directories as sessions; anything else at the top level
        // that isn't a known core entry is left untouched.
        if (!isCoreEntry) {
            let stat: fsSync.Stats;
            try {
                stat = await fs.stat(source);
            } catch {
                continue;
            }
            if (!stat.isDirectory()) continue;

            // A session directory holds the split layout: session.json alongside
            // messages.jsonl.
            let isSession = false;
            for (const marker of ["session.json", "messages.jsonl"]) {
                try {
                    await fs.access(path.join(source, marker));
                    isSession = true;
                    break;
                } catch {
                    // Try the next marker.
                }
            }
            if (!isSession) continue;
        }

        // Never clobber an existing destination.
        try {
            await fs.access(destination);
            continue;
        } catch {
            // Destination free — proceed.
        }

        try {
            await fs.rename(source, destination);
            moved.push(name);
        } catch {
            // Cross-device or permission failure — leave the original in place.
            // `getSessionDir()` falls back to the flat path, so this degrades safely.
        }
    }

    return moved;
}
