import { defineTool, composeGuards, requireField } from "./define.js";
import { pathReadGuard, resolveSessionPath } from "./guards/path-safety.js";
import type { ToolSpec, ToolResult } from "./types.js";
import fs from 'node:fs/promises';
import { type Dirent } from 'node:fs';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import { sessionStore } from '../state/SessionProvider.js';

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
const MAX_FILE_SIZE = 1024 * 1024; // 1MB – skip large binary-like files

interface GrepMatch {
    file: string;
    line: number;
    content: string;
}

function getSearchRoot(): string {
    const session = sessionStore.getSnapshot();
    return session?.rootPath ?? process.cwd();
}

/**
 * Search a single file for lines matching the given regex.
 * Returns true when the match limit has been reached.
 */
async function searchFile(
    filePath: string,
    regex: RegExp,
    matches: GrepMatch[],
    limit: number
): Promise<boolean> {
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(filePath);
    } catch {
        return false;
    }
    if (stat.size > MAX_FILE_SIZE) return false;

    let buffer: Buffer;
    try {
        buffer = await fs.readFile(filePath);
    } catch {
        return false; // unreadable / binary
    }

    // Quick binary check: null bytes in the first 8KB → skip
    if (buffer.subarray(0, 8192).includes(0)) return false;

    const text = buffer.toString('utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.replace(/\r$/, '');
        if (regex.test(line)) {
            matches.push({ file: filePath, line: i + 1, content: line.trimEnd() });
            if (matches.length >= limit) return true; // limit hit
        }
    }
    return false;
}

/**
 * Recursively walk a directory, searching each file for the pattern.
 * Skips EXCLUDED_DIRS without descending into them.
 */
async function walkDir(
    dir: string,
    regex: RegExp,
    matches: GrepMatch[],
    limit: number
): Promise<boolean> {
    let entries: Dirent<string>[];
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return false;
    }

    for (const entry of entries) {
        if (matches.length >= limit) return true;

        if (entry.isDirectory()) {
            if (EXCLUDED_DIRS.has(entry.name)) continue;
            const limited = await walkDir(path.join(dir, entry.name), regex, matches, limit);
            if (limited) return true;
        } else if (entry.isFile()) {
            const limited = await searchFile(path.join(dir, entry.name), regex, matches, limit);
            if (limited) return true;
        }
    }
    return false;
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
): Promise<string> {
    if (!pattern || typeof pattern !== 'string') {
        return '[grep] Pattern is required';
    }

    const searchRoot = getSearchRoot();
    const target = resolveSessionPath(directory || '.', searchRoot);

    // Build regex – guard against malformed patterns
    let regex: RegExp;
    try {
        regex = new RegExp(pattern, caseInsensitive ? 'i' : '');
    } catch (e: any) {
        return `[grep] Invalid regex pattern: ${e.message}`;
    }

    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
        stat = await fs.stat(target);
    } catch {
        return `[grep] Path not found: ${target}`;
    }

    const matches: GrepMatch[] = [];
    let truncated = false;

    if (stat.isFile()) {
        truncated = await searchFile(target, regex, matches, MAX_MATCHES);
    } else if (stat.isDirectory()) {
        if (recursive) {
            truncated = await walkDir(target, regex, matches, MAX_MATCHES);
        } else {
            // Non-recursive: only search files directly in the given directory
            let entries: Dirent<string>[];
            try {
                entries = await fs.readdir(target, { withFileTypes: true });
            } catch (e: any) {
                return `[grep] Cannot read directory: ${e.message}`;
            }
            for (const entry of entries) {
                if (matches.length >= MAX_MATCHES) { truncated = true; break; }
                if (entry.isFile()) {
                    const hit = await searchFile(path.join(target, entry.name), regex, matches, MAX_MATCHES);
                    if (hit) { truncated = true; break; }
                }
            }
        }
    } else {
        return `[grep] Path is not a file or directory: ${target}`;
    }

    if (matches.length === 0) return '';

    const output = matches.map(m => `${m.file}:${m.line}:${m.content}`).join('\n');

    if (truncated) {
        return output + `\n\n... (truncated – showing first ${MAX_MATCHES} matches)`;
    }
    return output;
}

export const grepTool: ToolSpec = defineTool({
    name: "grep",
    description: "Searches for a regex pattern in files using JavaScript RegExp syntax. Returns the first 100 matches.\n\nAutomatically excludes node_modules, .git, dist, and other common build/cache directories.",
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
    },
    handler: async ({ pattern, directory, recursive, caseInsensitive }): Promise<ToolResult> => {
        const isRecursive = recursive !== false;
        const isCaseInsensitive = caseInsensitive === true;
        const res = await grep(pattern as string, directory as string, isRecursive, isCaseInsensitive);
        const isError = res.startsWith('[grep] Pattern is required') ||
            res.startsWith('[grep] Invalid regex pattern:') ||
            res.startsWith('[grep] Path not found:') ||
            res.startsWith('[grep] Cannot read directory:') ||
            res.startsWith('[grep] Path is not a file or directory:');
        return {
            content: res,
            status: isError ? "error" : "success",
        };
    }
});