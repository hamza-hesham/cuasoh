import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import * as fsSync from 'fs';
import * as path from 'path';
import { sessionStore } from '../state/SessionProvider.js';
import { getSessionDir } from '../state/paths.js';
import {
    addAllowedDir,
    clearAllowedDirs,
    expandTilde,
    getUserAllowedDirs,
    normalizeAllowedDirInput,
    removeAllowedDir,
} from '../tools/guards/path-safety.js';

export interface AllowedDirEntry {
    /** Absolute, symlink-resolved directory path. */
    path: string;
    /** False when the path no longer exists on disk. */
    exists: boolean;
}

export interface AddDirResult {
    ok: boolean;
    /** Message shown under the list after an add attempt. */
    message: string;
    /** True when the input pointed at a file and its parent was allowed instead. */
    substitutedParent?: boolean;
}

interface UseDirsManagerReturn {
    /** The workspace the session was started in — always allowed. */
    projectRoot: string;
    /** The session's own data directory — always allowed. */
    sessionDir: string | undefined;
    /** User-added directories, in the order they were added. */
    dirs: AllowedDirEntry[];
    selectedIndex: number;
    setSelectedIndex: (index: number) => void;
    addDir: (rawPath: string) => AddDirResult;
    removeDir: (dirPath: string) => { removed: boolean; path?: string };
    clearDirs: () => void;
    /** Transient line shown under the list (errors and confirmations). */
    status: string | undefined;
    setStatus: (status: string | undefined) => void;
}

/**
 * State for the allowed-directories page.
 *
 * The list is derived from the live session rather than from local state, so the page
 * always shows exactly what the path guards will enforce — including changes made
 * elsewhere (e.g. "Allow directory" in the approval modal).
 */
export function useDirsManager(): UseDirsManagerReturn {
    const session = useSyncExternalStore(
        sessionStore.subscribe,
        sessionStore.getSnapshot,
        sessionStore.getSnapshot,
    );
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [status, setStatus] = useState<string | undefined>(undefined);

    const projectRoot = session?.rootPath || process.cwd();
    const sessionDir = session?.id ? getSessionDir(session.id) : undefined;

    // Re-derive the list whenever the session changes so add/remove updates show up
    // immediately, and whenever the selected row is removed.
    const dirs = useMemo<AllowedDirEntry[]>(
        () => getUserAllowedDirs().map(dir => ({ path: dir, exists: dirExists(dir) })),
        // `session` changes identity on every session mutation, which is exactly when
        // the allowed-dirs list can have changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [session],
    );

    useEffect(() => {
        setSelectedIndex(prev => Math.min(prev, Math.max(0, dirs.length - 1)));
    }, [dirs.length]);

    const addDir = useCallback((rawPath: string): AddDirResult => {
        const cleaned = rawPath.trim().replace(/^["']|["']$/g, '').trim();
        if (!cleaned) {
            return { ok: false, message: 'Enter a directory path.' };
        }

        const normalized = normalizeAllowedDirInput(cleaned);
        if (getUserAllowedDirs().includes(normalized)) {
            return { ok: false, message: `Already allowed: ${normalized}` };
        }

        // A path that points at a file is allowed as its parent directory, matching
        // what the slash command does. `normalizeAllowedDirInput` already performed
        // that substitution, so compare against the raw resolution to spot it.
        let substitutedParent = false;
        try {
            const raw = path.resolve(projectRoot, expandTilde(cleaned));
            substitutedParent = raw !== normalized && fsSync.statSync(raw).isFile();
        } catch {
            // Path does not exist — it is added as a directory as typed.
        }

        const added = addAllowedDir(cleaned);
        return {
            ok: true,
            message: substitutedParent
                ? `Allowed parent directory of ${cleaned}: ${added}`
                : `Added allowed directory: ${added}`,
            substitutedParent,
        };
    }, [projectRoot]);

    const removeDir = useCallback((dirPath: string) => {
        if (!dirPath) return { removed: false };
        return removeAllowedDir(dirPath);
    }, []);

    const clearDirs = useCallback(() => {
        clearAllowedDirs();
    }, []);

    return {
        projectRoot,
        sessionDir,
        dirs,
        selectedIndex,
        setSelectedIndex,
        addDir,
        removeDir,
        clearDirs,
        status,
        setStatus,
    };
}

/** True when the path exists on disk. Missing paths are still allowed entries. */
function dirExists(dirPath: string): boolean {
    try {
        return fsSync.existsSync(dirPath);
    } catch {
        return false;
    }
}
