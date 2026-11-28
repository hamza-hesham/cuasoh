import * as fs from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';
import os from 'os';

export interface DirEntry {
    name: string;
    absolutePath: string;
    /** False for a regular file — files can still be allowed (their parent is). */
    isDirectory: boolean;
}

/** True for a path that exists and is a directory. */
export function isDirectory(path: string): boolean {
    try {
        return fsSync.statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/** The home directory, `~`. */
export function homeDir(): string {
    return os.homedir();
}

/** Formats `p` with a leading `~` when it equals or is inside `home`. */
export function formatPath(p: string, home = homeDir()): string {
    if (p === home) return '~';
    const prefix = home.endsWith(path.sep) ? home : `${home}${path.sep}`;
    return p.startsWith(prefix) ? `~${p.slice(home.length)}` : p;
}

/**
 * Lists the entries of `dirPath`, directories first, each group alphabetical and
 * case-insensitive. Hidden entries (dotfiles) are skipped by default so they don't
 * bury the directories the user usually wants; pass `true` to include them.
 *
 * Read and permission failures degrade to an empty list — the entry stays
 * navigable but shows nothing, matching how the shell treats an unreadable dir.
 */
export function listDirEntries(dirPath: string, includeHidden = false): DirEntry[] {
    let names: string[];
    try {
        names = fsSync.readdirSync(dirPath);
    } catch {
        return [];
    }

    const entries: DirEntry[] = [];
    for (const name of names) {
        if (!includeHidden && name.startsWith('.')) continue;
        const absolutePath = path.join(dirPath, name);
        let isDirectory: boolean;
        try {
            isDirectory = fsSync.statSync(absolutePath).isDirectory();
        } catch {
            // A symlink to a missing target, or a permission error: keep it listed
            // as a file so it is still selectable and its parent can be allowed.
            isDirectory = false;
        }
        entries.push({ name, absolutePath, isDirectory });
    }

    const byName = (a: DirEntry, b: DirEntry) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const directories = entries.filter(e => e.isDirectory).sort(byName);
    const files = entries.filter(e => !e.isDirectory).sort(byName);
    return [...directories, ...files];
}

/** Virtual and pseudo filesystems that must never be walked during a system search. */
const SYSTEM_SEARCH_SKIP_PREFIXES = ['/proc', '/sys', '/dev', '/run', '/snap'];

/** Directory names recorded but never descended into — huge trees that rarely matter. */
const SYSTEM_SEARCH_PRUNE_NAMES = new Set(['node_modules', '.git']);

export interface SystemDirSearchOptions {
    /** Where the walk starts. Defaults to the filesystem root (`/` on POSIX). */
    root?: string;
    /** Hard cap on visited entries so a huge disk cannot run forever. */
    maxVisited?: number;
    /** Wall-clock budget for the whole walk. */
    timeBudgetMs?: number;
    /** Yield to the event loop roughly every this many visited entries. */
    yieldEvery?: number;
    includeHidden?: boolean;
}

export interface SystemDirSearch {
    /** Stops the walk; safe to call more than once. */
    cancel: () => void;
    /** Resolves with every directory found once the walk finishes or is cancelled. */
    done: Promise<DirEntry[]>;
}

/**
 * Asynchronously walks the filesystem from `root` (default `/`) collecting
 * directories, streaming them to `onBatch` as they are found so the UI can show
 * progressive results instead of freezing on a multi-second walk.
 *
 * The walk yields to the event loop every `yieldEvery` visited entries and gives up
 * after `timeBudgetMs`, so a large disk cannot hang the terminal. Virtual
 * filesystems (`/proc`, `/sys`, …) are skipped, `node_modules`/`.git` are listed
 * but not descended into, and hidden entries are skipped unless `includeHidden`.
 *
 * Permission-denied directories are skipped silently — a system search must never
 * crash the page on an unreadable corner of the disk.
 */
export function startSystemDirSearch(
    onBatch: (dirs: DirEntry[]) => void,
    options?: SystemDirSearchOptions,
): SystemDirSearch {
    const root = options?.root ?? (path.parse(process.cwd()).root || '/');
    const maxVisited = options?.maxVisited ?? 200_000;
    const timeBudgetMs = options?.timeBudgetMs ?? 8_000;
    const yieldEvery = options?.yieldEvery ?? 200;
    const includeHidden = options?.includeHidden ?? false;

    const deadline = Date.now() + timeBudgetMs;
    let cancelled = false;

    const done = (async (): Promise<DirEntry[]> => {
        const found: DirEntry[] = [];
        let visited = 0;
        const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
        let pending: DirEntry[] = [];
        // Realpaths already walked — guards against symlink loops (a symlink to a
        // parent would otherwise be descended into until depth/visited caps hit).
        const walkedRealPaths = new Set<string>();

        while (stack.length > 0 && !cancelled) {
            const { dir, depth } = stack.pop()!;
            if (depth > 12 || Date.now() > deadline || visited >= maxVisited) continue;

            let names: string[];
            try {
                names = await fs.promises.readdir(dir);
            } catch {
                continue;
            }

            for (const name of names) {
                if (cancelled || visited >= maxVisited || Date.now() > deadline) break;
                if (!includeHidden && name.startsWith('.')) continue;
                const absolutePath = path.join(dir, name);
                if (SYSTEM_SEARCH_SKIP_PREFIXES.some(p => absolutePath === p || absolutePath.startsWith(p + '/'))) continue;
                visited++;

                let isDir = false;
                try {
                    isDir = (await fs.promises.stat(absolutePath)).isDirectory();
                } catch {
                    continue;
                }
                if (!isDir) continue;
                // Skip descending into a realpath already walked — break symlink cycles.
                let realPath = absolutePath;
                try {
                    realPath = await fs.promises.realpath(absolutePath);
                } catch {
                    // Unresolvable path — treat as fresh.
                }
                const alreadyWalked = walkedRealPaths.has(realPath);

                const entry: DirEntry = { name, absolutePath, isDirectory: true };
                found.push(entry);
                pending.push(entry);
                if (pending.length >= 50) {
                    onBatch(pending);
                    pending = [];
                }
                // Pruned trees are still selectable results, just not walked into.
                // Also skip re-walking a realpath we've already covered (symlink loops).
                if (!SYSTEM_SEARCH_PRUNE_NAMES.has(name) && !alreadyWalked) {
                    walkedRealPaths.add(realPath);
                    stack.push({ dir: absolutePath, depth: depth + 1 });
                }
            }

            if (visited % yieldEvery < names.length) {
                // Yield so keystrokes and re-renders stay responsive mid-walk.
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
        }

        if (pending.length > 0 && !cancelled) onBatch(pending);
        return found;
    })();

    return {
        cancel: () => { cancelled = true; },
        done,
    };
}
