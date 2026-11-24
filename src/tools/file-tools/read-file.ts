import * as fs from "fs/promises";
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

async function readHeaderBytes(filePath: string, maxBytes: number): Promise<Buffer> {
    const handle = await fs.open(filePath, "r");
    try {
        const buffer = Buffer.allocUnsafe(maxBytes);
        const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

export async function readFile(filePath: string, startLine?: number, endLine?: number): Promise<ToolResult> {
    const normalizedPath = resolveSessionPath(filePath);

    let stat;
    try {
        stat = await fs.stat(normalizedPath);
    } catch (error: any) {
        if (error.code === "ENOENT") return { content: `Error: File not found: ${normalizedPath}`, status: "error" };
        if (error.code === "EACCES") return { content: `Error: Permission denied: ${normalizedPath}`, status: "error" };
        return { content: `Error reading file: ${error}`, status: "error" };
    }

    if (stat.isDirectory()) {
        return { content: `Error: Path is a directory, not a file: ${normalizedPath}`, status: "error" };
    }

    if (isUnsupportedImageExtension(normalizedPath)) {
        const ext = getNormalizedExtension(normalizedPath);
        return {
            content: `Error: Unsupported image format (${ext}) for ${normalizedPath}. Supported image formats are PNG (.png), JPEG (.jpg, .jpeg), GIF (.gif), and WebP (.webp).`,
            status: "error",
        };
    }

    if (isSupportedImageExtension(normalizedPath)) {
        if (stat.size === 0) {
            return { content: `Error: Image file is empty: ${normalizedPath}`, status: "error" };
        }
        if (stat.size > MAX_IMAGE_FILE_SIZE) {
            return {
                content: `Error: Image file is too large (${formatByteSize(stat.size)}): ${normalizedPath}. Maximum supported size is ${formatByteSize(MAX_IMAGE_FILE_SIZE)}.`,
                status: "error",
            };
        }

        let buffer: Buffer;
        try {
            buffer = await fs.readFile(normalizedPath);
        } catch (error: any) {
            if (error.code === "ENOENT") return { content: `Error: File not found: ${normalizedPath}`, status: "error" };
            if (error.code === "EACCES") return { content: `Error: Permission denied: ${normalizedPath}`, status: "error" };
            return { content: `Error reading file: ${error}`, status: "error" };
        }

        const mediaType = detectImageMediaType(buffer);
        if (!mediaType) {
            return {
                content: `Error: File does not contain valid PNG, JPEG, GIF, or WebP image data: ${normalizedPath}`,
                status: "error",
            };
        }

        return await buildImageReadResult(filePath, buffer, mediaType);
    }

    let content: string;
    try {
        if (stat.size <= MAX_IMAGE_FILE_SIZE) {
            const buffer = await fs.readFile(normalizedPath);
            const detectedImageType = detectImageMediaType(buffer, { strictGif: true });
            if (detectedImageType) {
                return await buildImageReadResult(filePath, buffer, detectedImageType);
            }
            content = buffer.toString("utf-8");
        } else {
            const header = await readHeaderBytes(normalizedPath, 512);
            const detectedImageType = detectImageMediaType(header, { strictGif: true });
            if (detectedImageType) {
                return {
                    content: `Error: Image file is too large (${formatByteSize(stat.size)}): ${normalizedPath}. Maximum supported size is ${formatByteSize(MAX_IMAGE_FILE_SIZE)}.`,
                    status: "error",
                };
            }
            content = await fs.readFile(normalizedPath, "utf-8");
        }
    } catch (error: any) {
        if (error.code === "ENOENT") return { content: `Error: File not found: ${normalizedPath}`, status: "error" };
        if (error.code === "EACCES") return { content: `Error: Permission denied: ${normalizedPath}`, status: "error" };
        return { content: `Error reading file: ${error}`, status: "error" };
    }

    const lines = content.split("\n");
    const start = Math.max(1, startLine ?? 1);
    const end = Math.min(lines.length, endLine ?? lines.length);

    if (end < start) return { content: `Error: end line is smaller than start line`, status: "error" };
    if (start > lines.length) return { content: `Error: start line ( ${start} ) is greater than file length ( ${lines.length} )`, status: "error" };
    if (end > lines.length) return { content: `Error: end line ( ${end} ) is greater than file length ( ${lines.length} )`, status: "error" };

    const header = `file: ${filePath} | lines: ${start}-${end} of ${lines.length}`;
    const resultText = startLine === undefined && endLine === undefined
        ? [header, ...lines].join("\n")
        : [header, ...lines.slice(start - 1, end)].join("\n");

    return {
        content: resultText,
        status: "success",
        metadata: {
            filesRead: [filePath],
        },
    };
}

export const readFileTool: ToolSpec = defineTool({
    name: "read_file",
    description: `Reads a file from the filesystem and returns its content with a header showing the file path and line range.

Supports both text files and image files (PNG, JPEG, GIF, WebP, up to 20 MB on disk; large PNG/JPEG/WebP images are automatically resized and compressed for model context). When reading an image file, the image is attached visually so you can inspect it directly; startLine and endLine are ignored for images.

ALWAYS use startLine and endLine when you only need part of a text file. Never read an entire file just to inspect a section — large files will flood the context.

ALWAYS read a file before editing it in this session. Never write to a file you have not read.

Use list_directory first if you are unsure whether the file exists or where it is located.

The response header format is: file: <path> | lines: <start>-<end> of <total> (for text files) or file: <path> | image (<mediaType> | <dimensions> | <size>) (for image files).
Use the total line count in the header to plan subsequent range reads.`,
    parameters: {
        type: "object",
        properties: {
            filePath: {
                type: "string",
                description: "Absolute path to the file. Always use absolute paths — relative paths are resolved from the process working directory, which may not be the project root.",
            },
            startLine: {
                type: "number",
                description: "First line to read, 1-based. Must be provided together with endLine. Omit both to read the entire file. Ignored for image files.",
            },
            endLine: {
                type: "number",
                description: "Last line to read, 1-based, inclusive. Must be provided together with startLine. Must be >= startLine and <= total lines in the file. Ignored for image files.",
            },
        },
        required: ["filePath"],
    },
    tags: ["file", "read"],
    guard: composeGuards(requireField("filePath"), pathReadGuard),
    output: {
        maxChars: 60_000,
        strategy: 'head',
        hint: 'File content truncated. Use startLine/endLine to read specific sections. Total lines shown in the header.',
    },
    handler: async (args) => {
        return readFile(args.filePath, args.startLine, args.endLine);
    }
});