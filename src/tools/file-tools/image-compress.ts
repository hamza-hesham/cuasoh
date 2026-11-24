import type { ImageMediaType } from "../types.js";

/** Maximum long-edge dimension (px) for images sent to vision models. */
export const MAX_IMAGE_DIMENSION = 1568;

/** Target raw byte ceiling after compression (~384 KB raw ≈ 512 KB base64). */
export const TARGET_IMAGE_BYTE_SIZE = 384 * 1024;

/** Images at or below this raw byte size and within MAX_IMAGE_DIMENSION pass through untouched. */
export const PASSTHROUGH_IMAGE_BYTE_SIZE = TARGET_IMAGE_BYTE_SIZE;

/** Hard maximum raw byte size sent to providers (~3.75 MiB raw ≈ 5 MiB base64). */
export const MAX_OUTPUT_IMAGE_BYTE_SIZE = Math.floor((5 * 1024 * 1024 * 3) / 4);

export interface CompressImageOptions {
    maxDimension?: number | undefined;
    targetByteSize?: number | undefined;
    passthroughByteSize?: number | undefined;
}

export interface CompressedImageResult {
    buffer: Buffer;
    mediaType: ImageMediaType;
    width?: number | undefined;
    height?: number | undefined;
    originalByteLength: number;
    compressed: boolean;
}

interface BunImageMetadata {
    width: number;
    height: number;
    format?: string | undefined;
}

interface BunImageInstance {
    metadata(): Promise<BunImageMetadata>;
    resize(
        width: number,
        height?: number,
        options?: { fit?: "inside" | "cover" | "contain" | "fill"; withoutEnlargement?: boolean }
    ): BunImageInstance;
    png(options?: { compressionLevel?: number }): BunImageInstance;
    jpeg(options?: { quality?: number }): BunImageInstance;
    webp(options?: { quality?: number }): BunImageInstance;
    toBuffer(): Promise<Buffer>;
}

interface BunImageConstructor {
    new (input: Uint8Array | Buffer): BunImageInstance;
}

type LossyMediaType = "image/jpeg" | "image/webp";

interface LossyStrategy {
    outputType: LossyMediaType;
    primaryQualities: readonly number[];
    scaledQualities: readonly number[];
}

const LOSSY_STRATEGIES: Record<LossyMediaType, LossyStrategy> = {
    "image/jpeg": {
        outputType: "image/jpeg",
        primaryQualities: [82, 72, 60, 48],
        scaledQualities: [65, 48, 35],
    },
    "image/webp": {
        outputType: "image/webp",
        primaryQualities: [82, 70, 55],
        scaledQualities: [65, 50, 35],
    },
};

const SECONDARY_SCALES = [0.75, 0.5] as const;

function getBunImageConstructor(): BunImageConstructor | undefined {
    return (globalThis as { Bun?: { Image?: BunImageConstructor } }).Bun?.Image;
}

/** Returns true when running under a Bun runtime that provides `Bun.Image`. */
export function isBunImageAvailable(): boolean {
    return typeof getBunImageConstructor() === "function";
}

/**
 * Returns true when a PNG buffer contains an alpha channel (IHDR color type 4 or 6)
 * or a transparency chunk (`tRNS`).
 */
export function pngHasAlpha(buffer: Buffer): boolean {
    if (buffer.length < 26) return false;
    if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return false;
    const colorType = buffer[25]!;
    if (colorType === 4 || colorType === 6) return true;

    let offset = 8;
    while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const chunkType = buffer.subarray(offset + 4, offset + 8).toString("ascii");
        if (chunkType === "tRNS") return true;
        if (chunkType === "IDAT" || chunkType === "IEND") return false;
        const nextOffset = offset + 12 + length;
        if (nextOffset <= offset || nextOffset > buffer.length) return false;
        offset = nextOffset;
    }
    return false;
}

function fitDimensions(
    width: number,
    height: number,
    maxDim: number
): { width: number; height: number } {
    if (width <= maxDim && height <= maxDim) {
        return { width, height };
    }
    const scale = maxDim / Math.max(width, height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

async function encodeLossyCandidate(
    instance: BunImageInstance,
    outputType: LossyMediaType,
    quality: number
): Promise<Buffer> {
    const encoded =
        outputType === "image/webp"
            ? await instance.webp({ quality }).toBuffer()
            : await instance.jpeg({ quality }).toBuffer();
    return Buffer.isBuffer(encoded) ? encoded : Buffer.from(encoded);
}

/**
 * Resizes and compresses PNG, JPEG, and WebP images using Bun's built-in `Bun.Image`.
 *
 * - Small images (<= passthroughByteSize and <= maxDimension) pass through untouched.
 * - GIFs and runs outside Bun (no `Bun.Image`) fall back cleanly to the original buffer.
 * - Oversized PNG/JPEG/WebP images are downscaled to fit maxDimension and re-encoded
 *   to stay within targetByteSize without returning a larger payload unless resizing was required.
 */
export async function compressImage(
    buffer: Buffer,
    mediaType: ImageMediaType,
    knownDimensions?: { width: number; height: number } | undefined,
    options?: CompressImageOptions
): Promise<CompressedImageResult> {
    const maxDim = options?.maxDimension ?? MAX_IMAGE_DIMENSION;
    const targetBytes = options?.targetByteSize ?? TARGET_IMAGE_BYTE_SIZE;
    const passthroughBytes = options?.passthroughByteSize ?? PASSTHROUGH_IMAGE_BYTE_SIZE;

    const withinDims =
        knownDimensions !== undefined &&
        knownDimensions.width <= maxDim &&
        knownDimensions.height <= maxDim;

    if (buffer.byteLength <= passthroughBytes && withinDims) {
        return {
            buffer,
            mediaType,
            width: knownDimensions.width,
            height: knownDimensions.height,
            originalByteLength: buffer.byteLength,
            compressed: false,
        };
    }

    const untouched = (dims?: { width: number; height: number }): CompressedImageResult => ({
        buffer,
        mediaType,
        ...(dims ? { width: dims.width, height: dims.height } : {}),
        originalByteLength: buffer.byteLength,
        compressed: false,
    });

    if (mediaType === "image/gif") {
        return untouched(knownDimensions);
    }

    const BunImage = getBunImageConstructor();
    if (!BunImage) {
        return untouched(knownDimensions);
    }

    let meta: BunImageMetadata | undefined;
    try {
        meta = await new BunImage(buffer).metadata();
    } catch {
        return untouched(knownDimensions);
    }

    if (!meta || meta.width <= 0 || meta.height <= 0) {
        return untouched(knownDimensions);
    }

    const sourceDims = { width: meta.width, height: meta.height };
    const needsResize = meta.width > maxDim || meta.height > maxDim;
    if (!needsResize && buffer.byteLength <= passthroughBytes) {
        return untouched(sourceDims);
    }

    const fitted = fitDimensions(meta.width, meta.height, maxDim);

    const createSource = (w: number, h: number, shouldResize: boolean): BunImageInstance => {
        const instance = new BunImage(buffer);
        return shouldResize
            ? instance.resize(w, h, { fit: "inside", withoutEnlargement: true })
            : instance;
    };

    type Candidate = {
        buffer: Buffer;
        mediaType: ImageMediaType;
        width: number;
        height: number;
    };
    const effectiveTarget = needsResize
        ? targetBytes
        : Math.min(targetBytes, Math.max(0, buffer.byteLength - 1));

    const state: { best: Candidate | null } = { best: null };

    const consider = (
        candBuffer: Buffer,
        candMediaType: ImageMediaType,
        w: number,
        h: number
    ): boolean => {
        if (!state.best || candBuffer.byteLength < state.best.buffer.byteLength) {
            state.best = { buffer: candBuffer, mediaType: candMediaType, width: w, height: h };
        }
        return candBuffer.byteLength <= effectiveTarget;
    };

    let hitTarget = false;

    try {
        if (mediaType === "image/png" && (needsResize || buffer.byteLength <= targetBytes * 1.5)) {
            const rawPng = await createSource(fitted.width, fitted.height, needsResize)
                .png({ compressionLevel: 6 })
                .toBuffer();
            const pngBuf = Buffer.isBuffer(rawPng) ? rawPng : Buffer.from(rawPng);
            if (consider(pngBuf, "image/png", fitted.width, fitted.height)) {
                hitTarget = true;
            }
        }

        if (!hitTarget) {
            const hasAlphaPng = mediaType === "image/png" && pngHasAlpha(buffer);
            const strategy =
                mediaType === "image/webp" || hasAlphaPng
                    ? LOSSY_STRATEGIES["image/webp"]
                    : LOSSY_STRATEGIES["image/jpeg"];

            const working = createSource(fitted.width, fitted.height, needsResize);
            for (const quality of strategy.primaryQualities) {
                const candBuf = await encodeLossyCandidate(working, strategy.outputType, quality);
                if (consider(candBuf, strategy.outputType, fitted.width, fitted.height)) {
                    hitTarget = true;
                    break;
                }
            }

            if (!hitTarget && (needsResize || buffer.byteLength > targetBytes)) {
                for (const scale of SECONDARY_SCALES) {
                    const scaledW = Math.max(1, Math.round(fitted.width * scale));
                    const scaledH = Math.max(1, Math.round(fitted.height * scale));
                    const smaller = createSource(scaledW, scaledH, true);
                    for (const quality of strategy.scaledQualities) {
                        const candBuf = await encodeLossyCandidate(smaller, strategy.outputType, quality);
                        if (consider(candBuf, strategy.outputType, scaledW, scaledH)) {
                            hitTarget = true;
                            break;
                        }
                    }
                    if (hitTarget) break;
                }
            }
        }
    } catch {
        // Fall back to the best valid candidate or the original buffer on encode failure.
    }

    const best = state.best;
    if (!best || (!needsResize && best.buffer.byteLength >= buffer.byteLength)) {
        return untouched(sourceDims);
    }

    let finalWidth = best.width;
    let finalHeight = best.height;
    try {
        const finalMeta = await new BunImage(best.buffer).metadata();
        if (finalMeta.width > 0 && finalMeta.height > 0) {
            finalWidth = finalMeta.width;
            finalHeight = finalMeta.height;
        }
    } catch {
        // Keep tracked dimensions if metadata read fails.
    }

    return {
        buffer: best.buffer,
        mediaType: best.mediaType,
        width: finalWidth,
        height: finalHeight,
        originalByteLength: buffer.byteLength,
        compressed: true,
    };
}
