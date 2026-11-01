import * as fsSync from "fs";
import os from "os";
import path from "path";
import { sessionStore } from "../../state/SessionProvider.js";
import { getBaseDir, getSessionDir, getUserSkillsDir } from "../../state/paths.js";
import type { GuardVerdict, ToolContext } from "../types.js";

/**
 * Expands a leading `~` or `~/...` to the current user's home directory.
 */
export function expandTilde(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (trimmed === "~") {
        return os.homedir();
    }
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
        return path.join(os.homedir(), trimmed.slice(2));
    }
    return trimmed;
}

/**
 * Resolves a raw path (supporting `~` and relative paths) against `baseDir`
 * or the active session's `rootPath` (falling back to `process.cwd()`).
 */
export function resolveSessionPath(rawPath: string, baseDir?: string): string {
    const expanded = expandTilde(rawPath);
    const session = sessionStore.getSnapshot();
    const effectiveBase = baseDir ? expandTilde(baseDir) : (session?.rootPath ?? process.cwd());
    return path.resolve(effectiveBase, expanded);
}

function resolveRealPathOrAncestors(rawPath: string): string {
    const abs = path.resolve(expandTilde(rawPath));
    const tail: string[] = [];
    let current = abs;
    while (true) {
        try {
            const real = fsSync.realpathSync(current);
            return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
        } catch {
            const parent = path.dirname(current);
            if (parent === current) {
                return abs;
            }
            tail.push(path.basename(current));
            current = parent;
        }
    }
}

/**
 * Checks whether `targetPath` is equal to `dirPath` or located inside `dirPath`
 * with proper path-segment boundary and symlink resolution (preventing `/foo/bar-other`
 * or symlinks escaping `/foo/bar`).
 */
export function isInside(targetPath: string, dirPath: string): boolean {
    const resolvedTarget = resolveRealPathOrAncestors(targetPath);
    const resolvedDir = resolveRealPathOrAncestors(dirPath);
    if (resolvedTarget === resolvedDir) return true;
    const rel = path.relative(resolvedDir, resolvedTarget);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Checks whether `targetPath` is equal to `dirPath` or located inside `dirPath`
 * with proper path-segment boundary enforcement (preventing `/foo/bar-other` from matching `/foo/bar`).
 */
export function isPathWithinDir(targetPath: string, dirPath: string): boolean {
    return isInside(targetPath, dirPath);
}

/**
 * Returns the list of allowed paths for the current session:
 * - The session's `rootPath`
 * - The session's data directory (`~/.lite-code/sessions/<id>`)
 * - The user skills directory (`~/.lite-code/core/skills`, `~/.lite-code/skills`, `/.lite-code/skills`)
 * - Any user-configured `allowedDirs` stored in `session.settings.allowedDirs`
 */
export function getAllowedPaths(
    customAllowedDirs?: string[],
    customRootPath?: string,
    customSessionId?: string
): string[] {
    const session = sessionStore.getSnapshot();
    const rootPath = customRootPath ?? session?.rootPath;
    const sessionId = customSessionId ?? session?.id;
    const userDirs = customAllowedDirs ?? session?.settings?.allowedDirs ?? [];

    const paths: string[] = [];
    if (rootPath) {
        paths.push(path.resolve(expandTilde(rootPath)));
    }
    if (sessionId) {
        if (path.isAbsolute(sessionId)) {
            paths.push(path.resolve(sessionId));
        } else {
            paths.push(path.resolve(getSessionDir(sessionId)));
        }
    }

    // Always allow user skills directories in ~/.lite-code and /.lite-code
    const baseDir = getBaseDir();
    paths.push(path.resolve(getUserSkillsDir()));
    paths.push(path.resolve(path.join(baseDir, "skills")));
    if (process.env.LITE_CODE_USER_SKILLS_DIR) {
        paths.push(path.resolve(expandTilde(process.env.LITE_CODE_USER_SKILLS_DIR)));
    }
    paths.push(path.resolve("/.lite-code/skills"));

    for (const dir of userDirs) {
        if (dir && typeof dir === "string" && dir.trim()) {
            paths.push(resolveSessionPath(dir, rootPath));
        }
    }
    return [...new Set(paths)];
}

/**
 * Returns only the user-added allowed directories for the current session (normalized).
 */
export function getUserAllowedDirs(): string[] {
    const session = sessionStore.getSnapshot();
    if (!session) return [];
    const rootPath = session.rootPath || process.cwd();
    const raw = session.settings?.allowedDirs ?? [];
    return [...new Set(raw.filter(Boolean).map(d => resolveSessionPath(d, rootPath)))];
}

/**
 * Resolves a target directory for adding to `allowedDirs`.
 * If `rawPath` points to an existing file on disk, resolves to its parent directory.
 */
export function normalizeAllowedDirInput(rawPath: string, baseDir?: string): string {
    const resolved = resolveSessionPath(rawPath, baseDir);
    try {
        const stat = fsSync.statSync(resolved);
        if (stat.isFile()) {
            return path.dirname(resolved);
        }
    } catch {
        // Path may not exist yet; keep resolved path as directory
    }
    return resolved;
}

/**
 * Adds a directory to the current session's `allowedDirs` setting and persists the session.
 * Returns the normalized absolute directory path.
 */
export function addAllowedDir(dirPath: string): string {
    const normalized = normalizeAllowedDirInput(dirPath);
    sessionStore.updateSession(prev => {
        if (!prev) return prev!;
        const rootPath = prev.rootPath || process.cwd();
        const existing = (prev.settings?.allowedDirs ?? [])
            .filter(Boolean)
            .map(d => resolveSessionPath(d, rootPath));
        if (existing.includes(normalized)) {
            return prev;
        }
        return {
            ...prev,
            settings: {
                ...prev.settings,
                allowedDirs: [...existing, normalized],
            },
            updatedAt: new Date().toISOString(),
        };
    });
    return normalized;
}

/**
 * Removes a directory from the current session's `allowedDirs` by path or 1-based index.
 */
export function removeAllowedDir(dirOrIndex: string): { removed: boolean; path?: string } {
    const session = sessionStore.getSnapshot();
    if (!session) return { removed: false };

    const rootPath = session.rootPath || process.cwd();
    const existing = (session.settings?.allowedDirs ?? [])
        .filter(Boolean)
        .map(d => resolveSessionPath(d, rootPath));

    if (existing.length === 0) {
        return { removed: false };
    }

    let targetToRemove: string | undefined;
    const trimmed = dirOrIndex.trim();
    const asNumber = Number(trimmed);
    if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= existing.length) {
        targetToRemove = existing[asNumber - 1];
    } else {
        const resolved = resolveSessionPath(trimmed, rootPath);
        if (existing.includes(resolved)) {
            targetToRemove = resolved;
        }
    }

    if (!targetToRemove) {
        return { removed: false };
    }

    sessionStore.updateSession(prev => {
        if (!prev) return prev!;
        const prevRoot = prev.rootPath || process.cwd();
        const filtered = (prev.settings?.allowedDirs ?? [])
            .filter(Boolean)
            .map(d => resolveSessionPath(d, prevRoot))
            .filter(d => d !== targetToRemove);
        return {
            ...prev,
            settings: {
                ...prev.settings,
                allowedDirs: filtered,
            },
            updatedAt: new Date().toISOString(),
        };
    });

    return { removed: true, path: targetToRemove };
}

/**
 * Clears all user-added allowed directories from the current session.
 */
export function clearAllowedDirs(): void {
    sessionStore.updateSession(prev => {
        if (!prev) return prev!;
        return {
            ...prev,
            settings: {
                ...prev.settings,
                allowedDirs: [],
            },
            updatedAt: new Date().toISOString(),
        };
    });
}

/**
 * Checks if a normalized path is within the allowed paths for the session.
 */
export function isWithinAllowedPaths(normalizedPath: string, allowedPaths?: string[]): boolean {
    const allowed = allowedPaths ?? getAllowedPaths();
    return allowed.some(dir => isPathWithinDir(normalizedPath, dir));
}

/**
 * Checks if a normalized path is within the session directory.
 */
export function isSessionPath(normalizedPath: string): boolean {
    const session = sessionStore.getSnapshot();
    if (!session?.id) return false;
    return isPathWithinDir(normalizedPath, getSessionDir(session.id));
}

/**
 * Determines the directory path that should be offered for "Approve & Allow Directory"
 * when an operation targets a path outside allowed directories.
 */
export function resolveTargetDirForApproval(
    normalizedPath: string,
    isDirectoryTarget: boolean = false
): string {
    try {
        const stat = fsSync.statSync(normalizedPath);
        if (stat.isDirectory()) return normalizedPath;
        if (stat.isFile()) return path.dirname(normalizedPath);
    } catch {
        // Path does not exist yet
    }
    return isDirectoryTarget ? normalizedPath : path.dirname(normalizedPath);
}

/**
 * Shared guard for any tool that writes to the filesystem (`write_file`, `edit_file`, `delete_file`, `create_directory`).
 * - Blocks non-session writes in Plan mode.
 * - Requires explicit user confirmation (`forceConfirm: true`) for writes outside allowed directories,
 *   offering to add the target directory to `allowedDirs`.
 */
export function pathSafetyGuard(
    args: Record<string, any>,
    _ctx: ToolContext
): GuardVerdict {
    const rawPath = args.filePath ?? args.dirPath;
    if (!rawPath || typeof rawPath !== "string" || !rawPath.trim()) {
        return { action: "deny", reason: "A file or directory path is required" };
    }

    const normalizedPath = resolveSessionPath(rawPath);
    const session = sessionStore.getSnapshot();

    // In plan mode, only allow writes to the session directory
    if (session?.agentMode === "plan" && !isSessionPath(normalizedPath)) {
        return { action: "deny", reason: "Writes are not allowed in plan mode" };
    }

    // Block direct writes/edits inside .git/ (prevents core.fsmonitor / core.pager / hook execution in Auto Mode)
    const relToRoot = session?.rootPath ? path.relative(path.resolve(session.rootPath), normalizedPath) : "";
    const pathSegments = normalizedPath.split(path.sep);
    if (pathSegments.includes(".git") || relToRoot === ".git" || relToRoot.startsWith(`.git${path.sep}`)) {
        return {
            action: "confirm",
            reason: `Modifying repository metadata inside .git (${normalizedPath}) requires explicit user confirmation.`,
            forceConfirm: true,
        };
    }

    // Prompt for user approval when writing outside allowed directories
    if (!isWithinAllowedPaths(normalizedPath)) {
        const isDir = args.dirPath !== undefined && args.filePath === undefined;
        const targetDir = resolveTargetDirForApproval(normalizedPath, isDir);
        return {
            action: "confirm",
            reason: `Write refused outside allowed directories (${normalizedPath}). Path must be within the project root (${session?.rootPath ?? process.cwd()}), the session directory, or an allowed directory. User approval is required.`,
            forceConfirm: true,
            targetDir,
        };
    }

    return { action: "allow" };
}

/**
 * Shared guard for any tool that reads or searches the filesystem (`read_file`, `list_directory`, `grep`).
 * - Allows reads within the project root, session directory, or user-configured `allowedDirs`.
 * - Requires explicit user confirmation (`forceConfirm: true`) when reading/searching outside allowed directories,
 *   offering to add the target directory to `allowedDirs`.
 */
export function pathReadGuard(
    args: Record<string, any>,
    _ctx: ToolContext
): GuardVerdict {
    const rawPath = args.filePath ?? args.dirPath ?? args.directory ?? ".";
    if (typeof rawPath !== "string" || !rawPath.trim()) {
        return { action: "deny", reason: "A file or directory path is required" };
    }

    const normalizedPath = resolveSessionPath(rawPath);
    const session = sessionStore.getSnapshot();

    if (!isWithinAllowedPaths(normalizedPath)) {
        const isDir = args.filePath === undefined;
        const targetDir = resolveTargetDirForApproval(normalizedPath, isDir);
        return {
            action: "confirm",
            reason: `Access outside allowed directories (${normalizedPath}). Path must be within the project root (${session?.rootPath ?? process.cwd()}), the session directory, or an allowed directory. User approval is required.`,
            forceConfirm: true,
            targetDir,
        };
    }

    return { action: "allow" };
}
