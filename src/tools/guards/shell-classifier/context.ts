import * as fs from "fs/promises";
import { constants } from "fs";
import os from "os";
import path from "path";

import type { ChatMessage } from "../../../providers/types.js";
import { expandTilde, getAllowedPaths, isInside, resolvePhysicalPath } from "../path-safety.js";
import { parseShellCommand, stripShellComments } from "./ast.js";
import { getReferencedFiles } from "./approval-rules.js";
import type { ExtractedSessionHistory, ParsedShellAnalysis } from "./types.js";

function truncateUserRequest(text: string): string {
    return text.length <= 1200
        ? text
        : `${text.slice(0, 600)}\n...[truncated]...\n${text.slice(-600)}`;
}

/** Only user intent and verified tool results contribute authority, never assistant prose/reasoning. */
export function extractSessionClassifierContext(
    messages?: ChatMessage[],
    projectRoot: string = process.cwd()
): ExtractedSessionHistory {
    const recentUserRequests: string[] = [];
    const created = new Set<string>();
    const modified = new Set<string>();
    const recentToolCalls: string[] = [];
    const root = path.resolve(projectRoot);
    const pending = new Map<string, { name: string; targetPath?: string }>();

    for (const msg of messages ?? []) {
        if (msg.role === "user" && msg.content?.trim()) {
            const cleaned = msg.content.replace(/<agent_mode>[\s\S]*$/, "").trim();
            if (cleaned) {
                recentUserRequests.push(truncateUserRequest(cleaned));
            }
        } else if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
            for (const call of msg.tool_calls) {
                const name = call.function?.name;
                if (!name) continue;

                let args: Record<string, unknown> = {};
                try {
                    const raw = call.function?.arguments;
                    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
                    if (parsed && typeof parsed === "object") {
                        args = parsed;
                    }
                } catch {
                    // Malformed calls confer no authority.
                }

                const rawPath = name === "create_directory" ? args.dirPath : args.filePath;

                if (["write_file", "create_directory", "edit_file", "delete_file"].includes(name) && typeof rawPath === "string") {
                    const targetPath = path.resolve(root, expandTilde(rawPath));
                    if (call.id && name !== "delete_file") {
                        pending.set(call.id, { name, targetPath });
                    }
                    recentToolCalls.push(`${name}(${path.relative(root, targetPath) || rawPath})`);
                } else if (name === "run_shell" && typeof args.command === "string") {
                    recentToolCalls.push(`run_shell(${stripShellComments(args.command).slice(0, 80)})`);
                }
            }
        } else if (msg.role === "tool") {
            const metadata = msg.metadata?.tool as Record<string, unknown> | undefined;
            const callId = (msg as ChatMessage & { tool_call_id?: string }).tool_call_id;
            const call = callId ? pending.get(callId) : undefined;
            if (callId) {
                pending.delete(callId);
            }

            if (metadata?.status !== "success") continue;

            const name = metadata.name ?? call?.name;
            const candidates = Array.isArray(metadata.filesModified)
                ? metadata.filesModified
                      .filter((file): file is string => typeof file === "string")
                      .map(file => path.resolve(root, expandTilde(file)))
                : [];

            if (!candidates.length && call?.targetPath) {
                candidates.push(call.targetPath);
            }

            for (const file of candidates) {
                modified.add(file);
                if ((name === "write_file" || name === "create_directory") && metadata.created !== false) {
                    created.add(file);
                }
            }
        }
    }

    return {
        recentUserRequests: recentUserRequests.slice(-5),
        sessionCreatedFiles: [...created],
        sessionModifiedFiles: [...modified],
        recentToolCalls: recentToolCalls.slice(-10),
    };
}

const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_PREVIEWS = 32;
const MAX_TOTAL_CHARS = 48_000;

function formatPreview(content: string): string {
    return content.length <= 5000
        ? content
        : `${content.slice(0, 3000)}\n/* ... [TRUNCATED: ${content.length - 5000} characters omitted from middle] ... */\n${content.slice(-2000)}`;
}

/** Head/tail reads are bounded even for large files; devices, FIFOs and binaries are never previewed. */
async function readPreview(file: string): Promise<string | undefined> {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);

    try {
        const stat = await handle.stat();
        if (!stat.isFile()) return undefined;

        const size = Math.min(stat.size, MAX_PREVIEW_BYTES);
        const head = Buffer.alloc(Math.min(size, MAX_PREVIEW_BYTES / 2));
        const first = await handle.read(head, 0, head.length, 0);

        if (head.subarray(0, first.bytesRead).includes(0)) return undefined;
        if (stat.size <= head.length) {
            return head.subarray(0, first.bytesRead).toString("utf8");
        }

        const tail = Buffer.alloc(Math.min(stat.size - head.length, MAX_PREVIEW_BYTES / 2));
        const last = await handle.read(tail, 0, tail.length, stat.size - tail.length);
        const omitted = stat.size - first.bytesRead - last.bytesRead;

        return (
            head.subarray(0, first.bytesRead).toString("utf8") +
            (omitted ? `\n/* ... [TRUNCATED: ${omitted} bytes omitted] ... */\n` : "") +
            tail.subarray(0, last.bytesRead).toString("utf8")
        );
    } finally {
        await handle.close();
    }
}

/** Uses the caller's parsed analysis; only package-script bodies need additional parsing. */
export async function extractReferencedScriptPreviews(
    command: string,
    cwd: string,
    projectRoot: string,
    allowedDirs?: string[],
    analysis?: ParsedShellAnalysis
): Promise<Record<string, string>> {
    const previews: Record<string, string> = {};
    if (!command.trim()) return previews;

    const root = resolvePhysicalPath(projectRoot);
    const allowed = [...getAllowedPaths(allowedDirs, root), os.tmpdir()];

    const canRead = (file: string): boolean => {
        try {
            const physical = resolvePhysicalPath(file);
            return allowed.some(dir => isInside(physical, dir));
        } catch {
            return false;
        }
    };

    let files: string[];
    try {
        files = getReferencedFiles(analysis ?? parseShellCommand(command, cwd), canRead);
    } catch {
        return previews;
    }

    let total = 0;
    const add = (key: string, content: string) => {
        if (Object.keys(previews).length >= MAX_PREVIEWS || total >= MAX_TOTAL_CHARS) return;

        const preview = formatPreview(content).slice(0, MAX_TOTAL_CHARS - total);
        previews[key] = preview;
        total += preview.length;
    };

    for (const file of files) {
        if (Object.keys(previews).length >= MAX_PREVIEWS || total >= MAX_TOTAL_CHARS) break;
        if (!canRead(file)) continue;

        try {
            const physical = resolvePhysicalPath(file);
            // Check the physical destination before opening; never fall back to the lexical path.
            if (!canRead(physical)) continue;

            const content = await readPreview(physical);
            if (content === undefined) continue;

            const relative = path.relative(root, file);
            const display =
                relative &&
                relative !== ".." &&
                !relative.startsWith(`..${path.sep}`) &&
                !path.isAbsolute(relative)
                    ? relative
                    : physical;

            if (path.basename(file) === "package.json") {
                try {
                    const scripts = JSON.parse(content).scripts;
                    for (const [name, body] of Object.entries(scripts ?? {})) {
                        if (typeof body === "string") {
                            add(`${display}#scripts.${name}`, body);
                        }
                    }
                } catch {
                    // Still show a bounded manifest if it is invalid or truncated.
                }
            }

            add(display, content);
        } catch {
            // Missing, unreadable or unsafe references do not become preview content.
        }
    }

    return previews;
}
