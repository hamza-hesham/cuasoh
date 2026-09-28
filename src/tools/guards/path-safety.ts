import path from "path";
import * as os from "os";
import { sessionStore } from "../../state/SessionProvider.js";
import type { GuardVerdict, ToolContext } from "../types.js";

// TODO: Consider adding a configuration option to allow users to specify additional allowed write paths, if needed.

/**
 * Returns the list of allowed write paths for the current session.
 */
function getAllowedPaths(): string[] {
    const session = sessionStore.getSnapshot();
    const paths: string[] = [];
    if (session?.rootPath) paths.push(session.rootPath);
    if (session?.id) paths.push(path.join(os.homedir(), ".lite-code", session.id));
    return paths;
}

/**
 * Checks if a normalized path is within the allowed write paths.
 */
function isWithinAllowedPaths(normalizedPath: string): boolean {
    return getAllowedPaths().some(allowed => normalizedPath.startsWith(allowed));
}

/**
 * Checks if a normalized path is within the session directory.
 */
function isSessionPath(normalizedPath: string): boolean {
    const session = sessionStore.getSnapshot();
    if (!session?.id) return false;
    return normalizedPath.startsWith(path.join(os.homedir(), ".lite-code", session.id));
}

/**
 * Shared guard for any tool that writes to the filesystem.
 * Denies writes outside the project root, and blocks non-session writes in plan mode.
 *
 * Expects `args` to have a `filePath` or `dirPath` property.
 */
export function pathSafetyGuard(
    args: Record<string, any>,
    _ctx: ToolContext
): GuardVerdict {
    const rawPath = args.filePath ?? args.dirPath;
    if (!rawPath) {
        return { action: "deny", reason: "A file or directory path is required" };
    }

    const normalizedPath = path.resolve(rawPath);
    const session = sessionStore.getSnapshot();

    // In plan mode, only allow writes to the session directory
    if (session?.agentMode === "plan" && !isSessionPath(normalizedPath)) {
        return { action: "deny", reason: "Writes are not allowed in plan mode" };
    }

    // Block writes outside the project root and session directory
    if (!isWithinAllowedPaths(normalizedPath)) {
        return {
            action: "deny",
            reason: `Write refused. Path must be within the project root (${session?.rootPath}) or the session directory.`
        };
    }

    return { action: "allow" };
}
