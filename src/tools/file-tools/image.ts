import * as path from "path";
import type { ImageAttachment, ImageMediaType, ToolResult } from "../types.js";
import {
    MAX_IMAGE_DIMENSION,
    MAX_OUTPUT_IMAGE_BYTE_SIZE,
    PASSTHROUGH_IMAGE_BYTE_SIZE,
    TARGET_IMAGE_BYTE_SIZE,
    compressImage,
    isBunImageAvailable,
    pngHasAlpha,
} from "./image-compress.js";

export {
    MAX_IMAGE_DIMENSION,
    MAX_OUTPUT_IMAGE_BYTE_SIZE,
    PASSTHROUGH_IMAGE_BYTE_SIZE,
    TARGET_IMAGE_BYTE_SIZE,
    compressImage,
    isBunImageAvailable,
    pngHasAlpha,
};

/** Maximum raw input image file size accepted from disk before compression (20 MB). */
export const MAX_IMAGE_FILE_SIZE = 20 * 1024 * 1024;

/** File extensions for raster image formats natively supported by vision providers. */
export const SUPPORTED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
]);

/**
 * Binary raster/vector image extensions that are NOT supported as vision attachments.
 * Note: `.svg` and `.raw` are intentionally excluded because SVG is XML text and `.raw`
 * is commonly used for plain-text logs, HTTP dumps, and fixtures.
 */
export const UNSUPPORTED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
    ".bmp",
    ".ico",
    ".tiff",
    ".tif",
    ".avif",
    ".heic",
    ".heif",
    ".psd",
    ".cr2",
    ".nef",
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function getNormalizedExtension(filePath: string): string {
    return path.extname(filePath).toLowerCase();
}

export function isSupportedImageExtension(filePath: string): boolean {
    return SUPPORTED_IMAGE_EXTENSIONS.has(getNormalizedExtension(filePath));
}

export function isUnsupportedImageExtension(filePath: string): boolean {
    return UNSUPPORTED_IMAGE_EXTENSIONS.has(getNormalizedExtension(filePath));
}

/**
 * Detects the true image media type from file magic bytes rather than trusting the filename.
 *
 * When `strictGif` is true (used when sniffing files without a `.gif` extension), a `GIF87a` /
 * `GIF89a` header is only treated as a binary GIF if the buffer contains non-text/binary bytes,
 * preventing false positives on plain text files that happen to start with "GIF89a".
 */
export function detectImageMediaType(
    buffer: Buffer,
    options?: { strictGif?: boolean }
): ImageMediaType | undefined {
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return "image/png";
    }

    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return "image/jpeg";
    }

    if (
        buffer.length >= 16 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
        const chunkType = buffer.subarray(12, 16).toString("ascii");
        if (chunkType === "VP8 " || chunkType === "VP8L" || chunkType === "VP8X") {
            return "image/webp";
        }
    }

    if (buffer.length >= 6) {
        const header = buffer.subarray(0, 6).toString("ascii");
        if (header === "GIF87a" || header === "GIF89a") {
            if (!options?.strictGif) {
                return "image/gif";
            }
            // For extensionless/non-.gif files, require at least a 10-byte logical screen
            // descriptor and binary content (null byte or control byte outside tab/LF/CR).
            if (buffer.length >= 10) {
                const probeLen = Math.min(buffer.length, 512);
                for (let i = 6; i < probeLen; i++) {
                    const b = buffer[i]!;
                    if (b === 0x00 || (b < 0x09) || (b > 0x0d && b < 0x20)) {
                        return "image/gif";
                    }
                }
            }
        }
    }

    return undefined;
}

export interface ImageDimensions {
    width: number;
    height: number;
}

function parsePngDimensions(buffer: Buffer): ImageDimensions | undefined {
    // Signature (8) + length (4) + "IHDR" (4) + width (4) + height (4) = 24 bytes
    if (buffer.length < 24) return undefined;
    if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return undefined;
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
}

function parseGifDimensions(buffer: Buffer): ImageDimensions | undefined {
    if (buffer.length < 10) return undefined;
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    return width > 0 && height > 0 ? { width, height } : undefined;
}

function parseWebpDimensions(buffer: Buffer): ImageDimensions | undefined {
    if (buffer.length < 16) return undefined;
    const chunkType = buffer.subarray(12, 16).toString("ascii");

    if (chunkType === "VP8X") {
        // 12..15 "VP8X", 16..19 chunk size, 20..23 flags, 24..26 width-1 (24-bit LE), 27..29 height-1 (24-bit LE)
        if (buffer.length < 30) return undefined;
        const width = (buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16)) + 1;
        const height = (buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16)) + 1;
        return width > 0 && height > 0 ? { width, height } : undefined;
    }

    if (chunkType === "VP8L") {
        // 12..15 "VP8L", 16..19 chunk size, 20 signature (0x2f), 21..24 packed 14-bit width-1 / height-1
        if (buffer.length < 25 || buffer[20] !== 0x2f) return undefined;
        const bits = buffer.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : undefined;
    }

    if (chunkType === "VP8 ") {
        // 12..15 "VP8 ", 16..19 chunk size, 20..22 frame tag, 23..25 start code (9d 01 2a), 26..27 width, 28..29 height
        if (buffer.length < 30) return undefined;
        if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return undefined;
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : undefined;
    }

    return undefined;
}

const JPEG_SOF_MARKERS = new Set([
    0xc0, 0xc1, 0xc2, 0xc3,
    0xc5, 0xc6, 0xc7,
    0xc9, 0xca, 0xcb,
    0xcd, 0xce, 0xcf,
]);

function parseJpegDimensions(buffer: Buffer): ImageDimensions | undefined {
    let offset = 2; // Skip 0xFF 0xD8 SOI
    while (offset < buffer.length) {
        if (buffer[offset] !== 0xff) {
            offset++;
            continue;
        }
        // Skip any fill 0xFF bytes
        while (offset < buffer.length && buffer[offset] === 0xff) {
            offset++;
        }
        if (offset >= buffer.length) break;

        const marker = buffer[offset]!;
        offset++;

        // EOI (0xD9) or SOS (0xDA) — image data starts, no more frame headers
        if (marker === 0xd9 || marker === 0xda) break;

        // Standalone markers without a length field (RST0..RST7, SOI, TEM)
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
            continue;
        }

        if (offset + 2 > buffer.length) break;
        const segmentLength = buffer.readUInt16BE(offset);
        if (segmentLength < 2) break;

        if (JPEG_SOF_MARKERS.has(marker)) {
            if (offset + 7 > buffer.length) return undefined;
            const height = buffer.readUInt16BE(offset + 3);
            const width = buffer.readUInt16BE(offset + 5);
            return width > 0 && height > 0 ? { width, height } : undefined;
        }

        offset += segmentLength;
    }

    return undefined;
}

/**
 * Extracts image pixel dimensions from binary headers without external dependencies.
 * Returns undefined if headers are truncated or unrecognized.
 */
export function getImageDimensions(
    buffer: Buffer,
    mediaType: ImageMediaType
): ImageDimensions | undefined {
    try {
        switch (mediaType) {
            case "image/png":
                return parsePngDimensions(buffer);
            case "image/gif":
                return parseGifDimensions(buffer);
            case "image/webp":
                return parseWebpDimensions(buffer);
            case "image/jpeg":
                return parseJpegDimensions(buffer);
        }
    } catch {
        return undefined;
    }
}

export function formatByteSize(bytes: number): string {
    if (bytes >= 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (bytes >= 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${bytes} B`;
}

export async function buildImageReadResult(
    filePath: string,
    buffer: Buffer,
    mediaType: ImageMediaType
): Promise<ToolResult> {
    const initialDimensions = getImageDimensions(buffer, mediaType);
    const result = await compressImage(buffer, mediaType, initialDimensions);

    if (result.buffer.byteLength > MAX_OUTPUT_IMAGE_BYTE_SIZE) {
        return {
            content: `Error: Image file is too large (${formatByteSize(result.buffer.byteLength)}): ${filePath}. Maximum supported size is ${formatByteSize(MAX_OUTPUT_IMAGE_BYTE_SIZE)}.`,
            status: "error",
        };
    }

    const finalDimensions =
        result.width && result.height
            ? { width: result.width, height: result.height }
            : getImageDimensions(result.buffer, result.mediaType) ?? initialDimensions;

    const attachment: ImageAttachment = {
        mediaType: result.mediaType,
        data: result.buffer.toString("base64"),
        filePath,
        byteLength: result.buffer.byteLength,
        ...(finalDimensions ? { width: finalDimensions.width, height: finalDimensions.height } : {}),
    };

    const sizeLabel = result.compressed
        ? `${formatByteSize(result.buffer.byteLength)} (compressed from ${formatByteSize(result.originalByteLength)})`
        : formatByteSize(result.buffer.byteLength);

    const details = [
        result.mediaType,
        ...(finalDimensions ? [`${finalDimensions.width}x${finalDimensions.height}`] : []),
        sizeLabel,
    ].join(" | ");

    return {
        content: `file: ${filePath} | image (${details})`,
        images: [attachment],
        status: "success",
        metadata: {
            filesRead: [filePath],
            bytesRead: result.buffer.byteLength,
            isImage: true,
            imageMediaType: result.mediaType,
            ...(finalDimensions ? { imageWidth: finalDimensions.width, imageHeight: finalDimensions.height } : {}),
        },
    };
}
