import * as fs from "fs/promises";
import { StringDecoder } from "node:string_decoder";
import { defineTool, composeGuards, requireField } from "../define.js";
import { pathReadGuard, resolveSessionPath } from "../guards/path-safety.js";
import type { ToolSpec, ToolResult } from "../types.js";
import {
    MAX_IMAGE_FILE_SIZE,
    buildImageReadResult,
    detectImageMediaType,
    formatByteSize,
    getNormalizedExtension,
    isSupportedImageExtension,
    isUnsupportedImageExtension,
} from "./image.js";

const BINARY_PROBE_BYTES = 8192;
const STREAM_CHUNK_BYTES = 64 * 1024;
const MAX_LINE_COUNT_SCAN_BYTES = 20 * 1024 * 1024; // Exact line count up to 20 MB; larger files stop early
export const READ_FILE_MAX_CHARS = 60_000;

function formatFsError(error: any, filePath: string): ToolResult {
    if (error?.code === "ENOENT") return { content: `Error: File not found: ${filePath}`, status: "error" };
    if (error?.code === "EACCES") return { content: `Error: Permission denied: ${filePath}`, status: "error" };
    return { content: `Error reading file: ${error}`, status: "error" };
}

function tooLargeImageError(bytes: number, filePath: string): ToolResult {
    return {
        content: `Error: Image file is too large (${formatByteSize(bytes)}): ${filePath}. Maximum supported size is ${formatByteSize(MAX_IMAGE_FILE_SIZE)}.`,
        status: "error",
    };
}

function sliceSafe(text: string, maxLen: number): string {
    if (maxLen <= 0) return "";
    if (text.length <= maxLen) return text;
    const code = text.charCodeAt(maxLen - 1);
    return text.slice(0, code >= 0xd800 && code <= 0xdbff ? maxLen - 1 : maxLen);
}

function validateLineRange(
    startLine: number | undefined,
    endLine: number | undefined
): { start: number; endLine: number | undefined } | ToolResult {
    if (startLine !== undefined && !Number.isInteger(startLine)) {
        return { content: "Error: start line must be an integer", status: "error" };
    }
    if (endLine !== undefined && !Number.isInteger(endLine)) {
        return { content: "Error: end line must be an integer", status: "error" };
    }
    if (endLine !== undefined && endLine < 1) {
        return { content: `Error: end line ( ${endLine} ) must be at least 1`, status: "error" };
    }
    if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
        return { content: "Error: end line is smaller than start line", status: "error" };
    }
    return { start: Math.max(1, startLine ?? 1), endLine };
}

async function readUpTo(handle: fs.FileHandle, initial: Buffer, maxBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [initial];
    let total = initial.length;
    while (total < maxBytes) {
        const buf = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, maxBytes - total));
        const { bytesRead } = await handle.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        chunks.push(buf.subarray(0, bytesRead));
        total += bytesRead;
    }
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
}

interface TextRangeResult {
    lines: string[];
    totalLines: number;
    reachedEof: boolean;
    truncated: boolean;
    lineTruncated: boolean;
    bytesRead: number;
}

async function readTextRange(
    handle: fs.FileHandle,
    initialChunk: Buffer,
    fileSize: number,
    startLine: number,
    endLine: number | undefined,
    bodyBudget: number
): Promise<TextRangeResult> {
    const lines: string[] = [];
    const decoder = new StringDecoder("utf8");
    const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

    let rawChars = 0;
    let cur = "";
    let lineNum = 1;
    let bytesReadTotal = 0;
    let lastByteWasNewline = false;
    let truncated = false;
    let lineTruncated = false;

    const canScanToEof = () =>
        fileSize <= MAX_LINE_COUNT_SCAN_BYTES && bytesReadTotal <= MAX_LINE_COUNT_SCAN_BYTES;
    const isDone = () => truncated || (endLine !== undefined && lineNum > endLine);
    const avail = () => bodyBudget - ((lines.length + 1) * (String(lineNum).length + 3) - 1) - rawChars;
    const stopEarly = (): TextRangeResult => ({
        lines,
        totalLines: Math.max(startLine + lines.length - 1, lineNum - 1),
        reachedEof: false,
        truncated,
        lineTruncated,
        bytesRead: bytesReadTotal,
    });

    const commitLine = (text: string, finished: boolean) => {
        const limit = avail();
        if (limit < 0 || text.length > limit) {
            if (lines.length === 0 && limit > 0) {
                const kept = sliceSafe(text, limit);
                lines.push(kept);
                rawChars += kept.length;
                lineTruncated = true;
            }
            cur = "";
            if (!finished) decoder.end();
            truncated = true;
            return;
        }
        if (finished) {
            lines.push(text);
            rawChars += text.length;
            cur = "";
        } else {
            cur = text;
        }
    };

    let chunk: Buffer | null = initialChunk;
    while (chunk !== null) {
        bytesReadTotal += chunk.length;
        if (chunk.length > 0) lastByteWasNewline = chunk[chunk.length - 1] === 0x0a;

        let pos = 0;
        while (pos < chunk.length) {
            // Skip lines before startLine or count remaining newlines once done collecting (pure byte scan)
            if (lineNum < startLine || isDone()) {
                if (isDone() && !canScanToEof()) return stopEarly();
                const nl = chunk.indexOf(0x0a, pos);
                if (nl === -1) break;
                lineNum++;
                pos = nl + 1;
                continue;
            }

            if (avail() < 0) {
                truncated = true;
                continue;
            }

            const nl = chunk.indexOf(0x0a, pos);
            const slice = nl === -1 ? chunk.subarray(pos) : chunk.subarray(pos, nl);
            let text = cur + (slice.length > 0 ? decoder.write(slice) : "");
            if (nl !== -1) {
                text += decoder.end();
                if (text.endsWith("\r")) text = text.slice(0, -1);
                commitLine(text, true);
                lineNum++;
                pos = nl + 1;
            } else {
                commitLine(text, false);
                break;
            }
        }

        if (isDone() && !canScanToEof() && bytesReadTotal < fileSize) return stopEarly();

        const { bytesRead } = await handle.read(readBuf, 0, STREAM_CHUNK_BYTES, null);
        chunk = bytesRead === 0 ? null : readBuf.subarray(0, bytesRead);
    }

    if (!lastByteWasNewline && lineNum >= startLine && !isDone()) {
        commitLine(cur + decoder.end(), true);
    }

    return {
        lines,
        totalLines: lastByteWasNewline ? lineNum - 1 : lineNum,
        reachedEof: true,
        truncated,
        lineTruncated,
        bytesRead: bytesReadTotal,
    };
}

export async function readFile(
    filePath: string,
    startLine?: number | null,
    endLine?: number | null,
    maxChars: number = READ_FILE_MAX_CHARS
): Promise<ToolResult> {
    if (!filePath || typeof filePath !== "string" || !filePath.trim()) {
        return { content: "Error: filePath is required and must be a non-empty string.", status: "error" };
    }

    const normalizedPath = resolveSessionPath(filePath);

    let stat;
    try {
        stat = await fs.stat(normalizedPath);
    } catch (error) {
        return formatFsError(error, normalizedPath);
    }

    if (stat.isDirectory()) {
        return { content: `Error: Path is a directory, not a file: ${normalizedPath}`, status: "error" };
    }
    if (!stat.isFile()) {
        return { content: `Error: Path is not a regular file: ${normalizedPath}`, status: "error" };
    }

    if (isUnsupportedImageExtension(normalizedPath)) {
        const ext = getNormalizedExtension(normalizedPath);
        return {
            content: `Error: Unsupported image format (${ext}) for ${normalizedPath}. Supported image formats are PNG (.png), JPEG (.jpg, .jpeg), GIF (.gif), and WebP (.webp).`,
            status: "error",
        };
    }

    const hasImageExt = isSupportedImageExtension(normalizedPath);
    if (hasImageExt && stat.size > MAX_IMAGE_FILE_SIZE) {
        return tooLargeImageError(stat.size, normalizedPath);
    }

    let handle: fs.FileHandle | undefined;
    try {
        handle = await fs.open(normalizedPath, "r");
        const probeBuf = Buffer.allocUnsafe(BINARY_PROBE_BYTES);
        const { bytesRead } = await handle.read(probeBuf, 0, BINARY_PROBE_BYTES, null);
        const header = probeBuf.subarray(0, bytesRead);

        if (hasImageExt && bytesRead === 0) {
            return { content: `Error: Image file is empty: ${normalizedPath}`, status: "error" };
        }

        const mediaType = bytesRead > 0
            ? detectImageMediaType(header, { strictGif: !hasImageExt })
            : undefined;

        if (hasImageExt && !mediaType) {
            return {
                content: `Error: File does not contain valid PNG, JPEG, GIF, or WebP image data: ${normalizedPath}`,
                status: "error",
            };
        }

        if (mediaType) {
            if (stat.size > MAX_IMAGE_FILE_SIZE) return tooLargeImageError(stat.size, normalizedPath);
            const full = await readUpTo(handle, header, MAX_IMAGE_FILE_SIZE + 1);
            if (full.byteLength > MAX_IMAGE_FILE_SIZE) return tooLargeImageError(full.byteLength, normalizedPath);
            return await buildImageReadResult(normalizedPath, full, mediaType);
        }

        if (bytesRead > 0 && header.includes(0)) {
            return {
                content: `Error: Binary file cannot be read as text (${formatByteSize(stat.size)}): ${normalizedPath}`,
                status: "error",
            };
        }

        // Validate line bounds after image detection (images ignore startLine/endLine)
        const range = validateLineRange(startLine ?? undefined, endLine ?? undefined);
        if ("status" in range) return range;
        const { start, endLine: validatedEndLine } = range;

        if (bytesRead === 0) {
            if (start > 1) {
                return { content: `Error: start line ( ${start} ) is greater than file length ( 0 )`, status: "error" };
            }
            return {
                content: `file: ${normalizedPath} | lines: 0-0 of 0`,
                status: "success",
                metadata: { filesRead: [normalizedPath] },
            };
        }

        const bodyBudget = Math.max(100, maxChars - normalizedPath.length - 220);
        const result = await readTextRange(handle, header, stat.size, start, validatedEndLine, bodyBudget);
        if (result.lines.length === 0) {
            return {
                content: `Error: start line ( ${start} ) is greater than file length ( ${result.totalLines} )`,
                status: "error",
            };
        }

        const actualEnd = start + result.lines.length - 1;
        const knownSize = Math.max(stat.size, result.bytesRead);
        const totalLabel = result.reachedEof
            ? String(result.totalLines)
            : `${result.totalLines}+ (${formatByteSize(knownSize)})`;
        const width = String(actualEnd).length;

        const outputLines = [`file: ${normalizedPath} | lines: ${start}-${actualEnd} of ${totalLabel}`];
        for (let i = 0; i < result.lines.length; i++) {
            outputLines.push(`${String(start + i).padStart(width, " ")}: ${result.lines[i]}`);
        }

        let content = outputLines.join("\n");
        if (result.truncated) {
            const note = result.lineTruncated
                ? result.reachedEof && actualEnd >= result.totalLines
                    ? `[… line ${actualEnd} truncated to fit output limit (${formatByteSize(knownSize)}).]`
                    : `[… line ${actualEnd} truncated to fit output limit. Use startLine: ${actualEnd + 1} to read subsequent lines.]`
                : `[… truncated at line ${actualEnd} of ${totalLabel}. Use startLine: ${actualEnd + 1} to continue.]`;
            content += `\n\n${note}`;
        }

        return {
            content,
            status: "success",
            metadata: {
                filesRead: [normalizedPath],
                ...(result.truncated ? { truncated: true } : {}),
            },
        };
    } catch (error) {
        return formatFsError(error, normalizedPath);
    } finally {
        await handle?.close().catch(() => {});
    }
}

export const readFileTool: ToolSpec = defineTool({
    name: "read_file",
    description: `Reads a file from the filesystem and returns its content with a header showing the file path and line range, with 1-based line numbers prefixed to each line for text files.

Supports both text files and image files (PNG, JPEG, GIF, WebP, up to 20 MB on disk; large PNG/JPEG/WebP images are automatically resized and compressed for model context). When reading an image file, the image is attached visually so you can inspect it directly; startLine and endLine are ignored for images.

ALWAYS use startLine and endLine when you only need part of a text file. Never read an entire file just to inspect a section — large files will flood the context.

ALWAYS read a file before editing it in this session. Never write to a file you have not read.

Use list_directory first if you are unsure whether the file exists or where it is located.

The response header format is: file: <path> | lines: <start>-<end> of <total> (for text files) or file: <path> | image (<mediaType> | <dimensions> | <size>) (for image files).
Each text line is prefixed with its 1-based line number (<line>: <content>). These prefixes are for reference only — omit them from oldContent/newContent when calling edit_file.
Use the total line count in the header to plan subsequent range reads.`,
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "Path to the file (absolute, or relative to the active project root).",
            },
            startLine: {
                type: "number",
                description: "First line to read, 1-based (inclusive). Optional; defaults to 1. Ignored for image files.",
            },
            endLine: {
                type: "number",
                description: "Last line to read, 1-based (inclusive). Optional; defaults to end of file (clamped to total lines if larger). Must be >= 1 and >= startLine when both are provided. Ignored for image files.",
            },
        },
        required: ["filePath"],
    },
    tags: ["file", "read"],
    guard: composeGuards(requireField("filePath"), pathReadGuard),
    output: {
        maxChars: READ_FILE_MAX_CHARS,
        strategy: 'head',
        hint: 'File content truncated. Use startLine/endLine to read specific sections. Total lines shown in the header.',
        sanitize: false,
        spill: false,
    },
    handler: async (args) => {
        return readFile(args.filePath, args.startLine, args.endLine);
    }
});
