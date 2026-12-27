import { defineTool, composeGuards, requireField } from "./define.js";
import { pathReadGuard, resolveSessionPath } from "./guards/path-safety.js";
import type { ToolSpec, ToolResult } from "./types.js";
import fs from 'node:fs/promises';
import { type Dirent } from 'node:fs';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { sessionStore } from '../state/sessionStore.js';

const EXCLUDED_DIRS = new Set([
    '.git',
    'node_modules',
    'dist',
    'build',
    'out',
    '.next',
    '.nuxt',
    '.output',
    '.turbo',
    'coverage',
    '.cache',
]);
const MAX_MATCHES = 100;
const MAX_MATCHES_PER_FILE = 20; // Per-file cap during directory walks so one noisy file doesn't starve others
const BINARY_PROBE_BYTES = 8192; // Check first 8KB for null bytes before reading full file
const STREAM_THRESHOLD_BYTES = 1024 * 1024; // 1MB – stream larger files line-by-line
const STREAM_CHUNK_BYTES = 64 * 1024;
const MAX_DIR_WALK_FILE_SIZE = 25 * 1024 * 1024; // 25MB – safety cap during directory walks only
const MAX_LINE_LENGTH = 500; // Cap per-match line length so minified lines don't exhaust output budget

interface GrepLineMatch {
    line: number;
    content: string;
}

interface GrepFileGroup {
    file: string;
    matches: GrepLineMatch[];
    hasMore: boolean;
}

interface SearchFileResult {
    matches: GrepLineMatch[];
    /** True when at least one match beyond `limit` exists in this file. */
    moreMatchesInFile: boolean;
    skippedReason?: 'binary' | 'too_large' | 'unreadable' | undefined;
    errorMessage?: string | undefined;
}

interface WalkState {
    groups: GrepFileGroup[];
    totalMatches: number;
    globalLimitReached: boolean;
    skippedTooLarge: number;
}

function getSearchRoot(): string {
    const session = sessionStore.getSnapshot();
    return session?.rootPath ?? process.cwd();
}

function formatMatchedLine(line: string, matchIndex: number, matchLength: number): string {
    const trimmed = line.trimEnd();
    if (trimmed.length <= MAX_LINE_LENGTH) return trimmed;

    const safeIndex = Math.min(matchIndex, trimmed.length);
    const safeEnd = Math.min(safeIndex + matchLength, trimmed.length);
    if (safeEnd <= MAX_LINE_LENGTH) {
        return `${trimmed.slice(0, MAX_LINE_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}...`;
    }

    const effectiveMatchLen = Math.min(safeEnd - safeIndex, MAX_LINE_LENGTH);
    const lead = Math.floor((MAX_LINE_LENGTH - effectiveMatchLen) / 2);
    const start = Math.max(0, Math.min(safeIndex - lead, trimmed.length - MAX_LINE_LENGTH));
    const end = Math.min(trimmed.length, start + MAX_LINE_LENGTH);
    let snippet = trimmed.slice(start, end);
    if (start > 0) snippet = snippet.replace(/^[\uDC00-\uDFFF]/, '');
    if (end < trimmed.length) snippet = snippet.replace(/[\uD800-\uDBFF]$/, '');
    const prefix = start > 0 ? '...' : '';
    const suffix = end < trimmed.length ? '...' : '';
    return `${prefix}${snippet}${suffix}`;
}

function matchLine(
    matches: GrepLineMatch[],
    lineNumber: number,
    rawLine: string,
    regex: RegExp,
    limit: number
): boolean {
    const line = rawLine.replace(/\r$/, '');
    const match = regex.exec(line);
    if (!match) return false;
    if (matches.length >= limit) return true;
    matches.push({
        line: lineNumber,
        content: formatMatchedLine(line, match.index, match[0].length),
    });
    return false;
}

function scanText(
    text: string,
    regex: RegExp,
    limit: number
): { matches: GrepLineMatch[]; moreMatchesInFile: boolean } {
    const matches: GrepLineMatch[] = [];
    if (text.length === 0) return { matches, moreMatchesInFile: false };
    const lines = text.split('\n');
    const lineCount = text.endsWith('\n') ? lines.length - 1 : lines.length;
    for (let i = 0; i < lineCount; i++) {
        if (matchLine(matches, i + 1, lines[i]!, regex, limit)) {
            return { matches, moreMatchesInFile: true };
        }
    }
    return { matches, moreMatchesInFile: false };
}

async function searchFileStream(
    handle: fs.FileHandle,
    initialChunk: Buffer,
    regex: RegExp,
    limit: number
): Promise<SearchFileResult> {
    const matches: GrepLineMatch[] = [];
    const decoder = new StringDecoder('utf8');
    const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    let lineNumber = 0;
    let pending = '';
    let hasTrailingData = false;

    let chunk: Buffer | null = initialChunk;
    while (chunk !== null) {
        let pos = 0;
        while (pos < chunk.length) {
            const nl = chunk.indexOf(0x0a, pos);
            if (nl === -1) {
                pending += decoder.write(chunk.subarray(pos));
                hasTrailingData = true;
                break;
            }
            const segment = chunk.subarray(pos, nl);
            const rawLine =
                pending +
                (segment.length > 0 ? decoder.write(segment) : '') +
                decoder.end();
            pending = '';
            hasTrailingData = false;
            if (matchLine(matches, ++lineNumber, rawLine, regex, limit)) {
                return { matches, moreMatchesInFile: true };
            }
            pos = nl + 1;
        }

        const { bytesRead } = await handle.read(readBuf, 0, STREAM_CHUNK_BYTES, null);
        chunk = bytesRead === 0 ? null : readBuf.subarray(0, bytesRead);
    }

    const tail = pending + decoder.end();
    if (hasTrailingData || tail.length > 0) {
        if (matchLine(matches, ++lineNumber, tail, regex, limit)) {
            return { matches, moreMatchesInFile: true };
        }
    }

    return { matches, moreMatchesInFile: false };
}

/**
 * Search a single file for lines matching the given regex.
 * Probes the first 8KB for null bytes before reading or streaming the rest of the file.
 */
async function searchFile(
    filePath: string,
    regex: RegExp,
    limit: number,
    maxFileSize?: number
): Promise<SearchFileResult> {
    let handle: fs.FileHandle | undefined;
    try {
        const stat = await fs.stat(filePath);
        if (maxFileSize !== undefined && stat.size > maxFileSize) {
            return { matches: [], moreMatchesInFile: false, skippedReason: 'too_large' };
        }

        handle = await fs.open(filePath, 'r');
        const probeSize = stat.size > 0 ? Math.min(stat.size, BINARY_PROBE_BYTES) : BINARY_PROBE_BYTES;
        const probeBuf = Buffer.allocUnsafe(probeSize);
        const { bytesRead } = await handle.read(probeBuf, 0, probeSize, null);
        if (bytesRead === 0) {
            return { matches: [], moreMatchesInFile: false };
        }

        const header = probeBuf.subarray(0, bytesRead);
        // Quick binary check: null bytes in the first 8KB → skip without reading the rest of the file
        if (header.includes(0)) {
            return { matches: [], moreMatchesInFile: false, skippedReason: 'binary' };
        }

        if (stat.size > 0 && stat.size <= STREAM_THRESHOLD_BYTES) {
            // Fast path when the entire file fit in the 8KB probe; otherwise read the rest from the open handle
            let full = header;
            if (stat.size > BINARY_PROBE_BYTES || bytesRead < stat.size) {
                const rest = await handle.readFile();
                if (rest.length > 0) full = Buffer.concat([header, rest]);
            }
            return scanText(full.toString('utf8'), regex, limit);
        }

        // Large files (>1MB) and pseudo-files reporting stat.size === 0: stream line-by-line from the open handle
        return await searchFileStream(handle, header, regex, limit);
    } catch (e: any) {
        return {
            matches: [],
            moreMatchesInFile: false,
            skippedReason: 'unreadable',
            errorMessage: e?.message ?? String(e),
        };
    } finally {
        await handle?.close().catch(() => {});
    }
}

async function walkEntries(
    dir: string,
    entries: Dirent<string>[],
    regex: RegExp,
    recursive: boolean,
    state: WalkState
): Promise<boolean> {
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of sorted) {
        const isDir = entry.isDirectory() && recursive && !EXCLUDED_DIRS.has(entry.name);
        if (!isDir && !entry.isFile()) continue;
        if (state.totalMatches >= MAX_MATCHES) {
            state.globalLimitReached = true;
            return true;
        }

        const fullPath = path.join(dir, entry.name);
        if (isDir) {
            let subEntries: Dirent<string>[];
            try {
                subEntries = await fs.readdir(fullPath, { withFileTypes: true });
            } catch {
                continue;
            }
            if (await walkEntries(fullPath, subEntries, regex, true, state)) {
                return true;
            }
        } else {
            const fileLimit = Math.min(MAX_MATCHES_PER_FILE, MAX_MATCHES - state.totalMatches);
            const res = await searchFile(fullPath, regex, fileLimit, MAX_DIR_WALK_FILE_SIZE);
            if (res.skippedReason === 'too_large') {
                state.skippedTooLarge++;
            }
            if (res.matches.length > 0) {
                state.totalMatches += res.matches.length;
                const hitGlobalCap = state.totalMatches >= MAX_MATCHES && res.moreMatchesInFile;
                state.groups.push({
                    file: fullPath,
                    matches: res.matches,
                    hasMore: res.moreMatchesInFile && !hitGlobalCap,
                });
                if (hitGlobalCap) {
                    state.globalLimitReached = true;
                    return true;
                }
            }
        }
    }
    return false;
}

function formatGrepOutput(
    state: WalkState,
    isDirectoryTarget: boolean,
    skippedNote: string
): string {
    const matchWord = state.totalMatches === 1 ? 'match' : 'matches';
    const fileCount = state.groups.length;
    const filePart = fileCount === 1 ? 'in 1 file' : `across ${fileCount} files`;
    const header = `Found ${state.totalMatches} ${matchWord} ${filePart}${skippedNote}:`;

    const blocks = state.groups.map(group => {
        const lines = [
            group.file,
            ...group.matches.map(m => `  ${m.line}: ${m.content}`),
        ];
        if (group.hasMore) {
            lines.push('  ... (more matches in this file; grep this file directly to see more)');
        }
        return lines.join('\n');
    });

    const body = `${header}\n\n${blocks.join('\n\n')}`;
    if (!state.globalLimitReached) {
        return body;
    }

    const hint = isDirectoryTarget ? '; narrow the pattern or target a subdirectory' : '';
    return `${body}\n\n... (truncated – showing first ${MAX_MATCHES} matches${hint})`;
}

/**
 * Grep for a pattern in a file or directory.
 *
 * @param pattern         - A JavaScript-compatible regex pattern.
 * @param directory       - Absolute or relative path to a file or directory to search.
 *                          Relative paths are resolved against the active session root.
 * @param recursive       - Whether to recurse into subdirectories (default: true).
 *                          Ignored when `directory` points to a file.
 * @param caseInsensitive - Whether the search should be case-insensitive (default: false).
 */
export async function grep(
    pattern: string,
    directory: string = '.',
    recursive: boolean = true,
    caseInsensitive: boolean = false
): Promise<ToolResult> {
    if (!pattern || typeof pattern !== 'string') {
        return { content: '[grep] Pattern is required', status: 'error' };
    }

    const searchRoot = getSearchRoot();
    const target = resolveSessionPath(directory || '.', searchRoot);

    // Build regex – guard against malformed patterns
    let regex: RegExp;
    try {
        regex = new RegExp(pattern, caseInsensitive ? 'i' : '');
    } catch (e: any) {
        return { content: `[grep] Invalid regex pattern: ${e.message}`, status: 'error' };
    }

    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(target);
    } catch {
        return { content: `[grep] Path not found: ${target}`, status: 'error' };
    }

    const state: WalkState = {
        groups: [],
        totalMatches: 0,
        globalLimitReached: false,
        skippedTooLarge: 0,
    };

    if (stat.isFile()) {
        // Explicit single-file targets have no size cap or per-file cap, and stream when >1MB
        const res = await searchFile(target, regex, MAX_MATCHES);
        if (res.skippedReason === 'binary') {
            return {
                content: `Skipped binary file: ${target}`,
                status: 'success',
                metadata: {
                    matchCount: 0,
                    filesMatched: 0,
                    matchesTruncated: false,
                    skippedBinary: true,
                },
            };
        }
        if (res.skippedReason === 'unreadable') {
            return {
                content: `[grep] Cannot read file: ${res.errorMessage ?? target}`,
                status: 'error',
            };
        }
        if (res.matches.length > 0) {
            state.totalMatches = res.matches.length;
            state.globalLimitReached = res.moreMatchesInFile;
            state.groups.push({
                file: target,
                matches: res.matches,
                hasMore: false,
            });
        }
    } else if (stat.isDirectory()) {
        let entries: Dirent<string>[];
        try {
            entries = await fs.readdir(target, { withFileTypes: true });
        } catch (e: any) {
            return { content: `[grep] Cannot read directory: ${e.message}`, status: 'error' };
        }

        await walkEntries(target, entries, regex, recursive, state);
    } else {
        return { content: `[grep] Path is not a file or directory: ${target}`, status: 'error' };
    }

    const skippedNote =
        state.skippedTooLarge > 0
            ? ` (${state.skippedTooLarge} ${state.skippedTooLarge === 1 ? 'file' : 'files'} > 25MB skipped)`
            : '';
    const metadata = {
        matchCount: state.totalMatches,
        filesMatched: state.groups.length,
        matchesTruncated: state.globalLimitReached || state.groups.some(g => g.hasMore),
        ...(state.skippedTooLarge > 0 ? { skippedTooLarge: state.skippedTooLarge } : {}),
    };

    if (state.totalMatches === 0) {
        const scopeParts: string[] = [];
        if (stat.isDirectory()) {
            scopeParts.push(recursive ? 'recursive' : 'non-recursive');
        }
        if (caseInsensitive) {
            scopeParts.push('case-insensitive');
        }
        const scope = scopeParts.length > 0 ? ` (${scopeParts.join(', ')})` : '';
        return {
            content: `No matches found for pattern "${pattern}" in ${target}${scope}${skippedNote}`,
            status: 'success',
            metadata,
        };
    }

    return {
        content: formatGrepOutput(state, stat.isDirectory(), skippedNote),
        status: 'success',
        metadata,
    };
}

export const grepTool: ToolSpec = defineTool({
    name: "grep",
    description: "Searches for a regex pattern in files using JavaScript RegExp syntax. Returns matches grouped by file (up to 100 total, capped at 20 per file in directory searches).\n\nAutomatically excludes node_modules, .git, dist, and other common build/cache directories.",
    parameters: {
        type: "object",
        properties: {
            pattern: { type: 'string', description: 'A JavaScript-compatible regular expression pattern to search for' },
            directory: { type: 'string', description: 'The file or directory path to search in. Relative paths are resolved from the project root.' },
            recursive: { type: 'boolean', description: 'Whether to search recursively into subdirectories (default: true)' },
            caseInsensitive: { type: 'boolean', description: 'Whether to perform a case-insensitive search (default: false)' }
        },
        required: ['pattern']
    },
    tags: ["search", "read"],
    guard: composeGuards(requireField("pattern"), pathReadGuard),
    output: {
        maxChars: 30_000,
        strategy: 'head',
        hint: 'Results truncated. Narrow the search with a more specific pattern or target a specific directory/file.',
        sanitize: false,
        spill: false,
    },
    handler: async ({ pattern, directory, recursive, caseInsensitive }): Promise<ToolResult> => {
        const isRecursive = recursive !== false;
        const isCaseInsensitive = caseInsensitive === true;
        return grep(pattern as string, directory as string, isRecursive, isCaseInsensitive);
    }
});