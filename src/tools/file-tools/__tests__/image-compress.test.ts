import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import * as zlib from "zlib";
import {
    MAX_IMAGE_DIMENSION,
    MAX_OUTPUT_IMAGE_BYTE_SIZE,
    PASSTHROUGH_IMAGE_BYTE_SIZE,
    TARGET_IMAGE_BYTE_SIZE,
    compressImage,
    isBunImageAvailable,
    pngHasAlpha,
} from "../image-compress.js";
import { readFile } from "../read-file.js";

interface TestBunImage {
    metadata(): Promise<{ width: number; height: number; format?: string }>;
    jpeg(options?: { quality?: number }): TestBunImage;
    webp(options?: { quality?: number }): TestBunImage;
    toBuffer(): Promise<Buffer>;
}

const getBunImage = (): new (input: Uint8Array | Buffer) => TestBunImage =>
    (globalThis as unknown as { Bun: { Image: new (input: Uint8Array | Buffer) => TestBunImage } }).Bun.Image;

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function makePngChunk(type: string, body: Buffer): Buffer {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(body.length, 0);
    let c = 0xffffffff;
    for (const buf of [typeBuf, body]) {
        for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    }
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([lenBuf, typeBuf, body, crcBuf]);
}

/** Builds a valid RGB or RGBA PNG buffer (smooth gradient or deterministic noise). */
function makeValidPng(width: number, height: number, noisy: boolean, alpha: boolean = false): Buffer {
    const channels = alpha ? 4 : 3;
    const stride = 1 + width * channels;
    const raw = Buffer.alloc(stride * height);
    let seed = 0x12345678;

    for (let y = 0; y < height; y++) {
        const rowOffset = y * stride;
        raw[rowOffset] = 0; // filter type 0
        for (let x = 0; x < width; x++) {
            const p = rowOffset + 1 + x * channels;
            if (noisy) {
                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                raw[p] = ((x * 255) / Math.max(1, width - 1) + ((seed >>> 16) & 0x3f)) & 0xff;
                raw[p + 1] = ((y * 255) / Math.max(1, height - 1) + ((seed >>> 8) & 0x3f)) & 0xff;
                raw[p + 2] = ((((x + y) * 127) / Math.max(1, width + height)) + (seed & 0x3f)) & 0xff;
                if (alpha) {
                    raw[p + 3] = (x + y) % 2 === 0 ? 0 : 255;
                }
            } else {
                raw[p] = Math.round((x * 255) / Math.max(1, width - 1));
                raw[p + 1] = Math.round((y * 255) / Math.max(1, height - 1));
                raw[p + 2] = Math.round(((width - 1 - x) * 255) / Math.max(1, width - 1));
                if (alpha) {
                    raw[p + 3] = x < width / 2 ? 0 : 255;
                }
            }
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = alpha ? 6 : 2; // color type RGBA or RGB

    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const idat = zlib.deflateSync(raw, { level: noisy ? 1 : 6 });

    return Buffer.concat([
        sig,
        makePngChunk("IHDR", ihdr),
        makePngChunk("IDAT", idat),
        makePngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function makeMinimalPngWithHeader(colorType: number, extraChunks: Array<{ type: string; body: Buffer }> = []): Buffer {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType;

    return Buffer.concat([
        sig,
        makePngChunk("IHDR", ihdr),
        ...extraChunks.map((c) => makePngChunk(c.type, c.body)),
        makePngChunk("IEND", Buffer.alloc(0)),
    ]);
}

describe("compressImage runtime-agnostic fallbacks", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-compress-"));
    });

    afterEach(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("passes small PNG images through untouched without re-encoding", async () => {
        const small = makeValidPng(200, 150, false);
        expect(small.byteLength).toBeLessThanOrEqual(PASSTHROUGH_IMAGE_BYTE_SIZE);

        const res = await compressImage(small, "image/png", { width: 200, height: 150 });
        expect(res.compressed).toBe(false);
        expect(res.buffer).toBe(small);
        expect(res.mediaType).toBe("image/png");
        expect(res.width).toBe(200);
        expect(res.height).toBe(150);
    });

    it("passes GIF images through untouched", async () => {
        const gif = Buffer.alloc(PASSTHROUGH_IMAGE_BYTE_SIZE + 512);
        gif.write("GIF89a", 0, "ascii");
        gif.writeUInt16LE(1800, 6);
        gif.writeUInt16LE(1200, 8);

        const res = await compressImage(gif, "image/gif", { width: 1800, height: 1200 });
        expect(res.compressed).toBe(false);
        expect(res.buffer).toBe(gif);
        expect(res.mediaType).toBe("image/gif");
    });

    it("falls back cleanly on corrupt/undecodable PNG headers without throwing", async () => {
        const corrupt = Buffer.alloc(PASSTHROUGH_IMAGE_BYTE_SIZE + 256);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(corrupt, 0);

        const res = await compressImage(corrupt, "image/png", { width: 2000, height: 1200 });
        expect(res.compressed).toBe(false);
        expect(res.buffer).toBe(corrupt);
        expect(res.mediaType).toBe("image/png");
    });

    it("rejects incompressible formats that still exceed MAX_OUTPUT_IMAGE_BYTE_SIZE", async () => {
        // Synthetic WebP VP8X header padded beyond MAX_OUTPUT_IMAGE_BYTE_SIZE
        const hugeWebp = Buffer.alloc(MAX_OUTPUT_IMAGE_BYTE_SIZE + 1024);
        hugeWebp.write("RIFF", 0, "ascii");
        hugeWebp.writeUInt32LE(hugeWebp.length - 8, 4);
        hugeWebp.write("WEBP", 8, "ascii");
        hugeWebp.write("VP8X", 12, "ascii");
        hugeWebp.writeUInt32LE(10, 16);
        hugeWebp[24] = 99; // width 100
        hugeWebp[27] = 99; // height 100

        const filePath = path.join(tempDir, "huge.webp");
        await fs.writeFile(filePath, hugeWebp);

        const res = await readFile(filePath);
        expect(res.status).toBe("error");
        expect(res.images).toBeUndefined();
        expect(res.content).toContain("Image file is too large");
    });

    it("detects PNG alpha via color type 4/6 and tRNS chunks", () => {
        expect(pngHasAlpha(makeMinimalPngWithHeader(2))).toBe(false);
        expect(pngHasAlpha(makeMinimalPngWithHeader(0))).toBe(false);
        expect(pngHasAlpha(makeMinimalPngWithHeader(6))).toBe(true);
        expect(pngHasAlpha(makeMinimalPngWithHeader(4))).toBe(true);
        expect(
            pngHasAlpha(
                makeMinimalPngWithHeader(3, [
                    { type: "PLTE", body: Buffer.from([255, 0, 0, 0, 255, 0]) },
                    { type: "tRNS", body: Buffer.from([0]) },
                ])
            )
        ).toBe(true);
        expect(pngHasAlpha(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
        expect(pngHasAlpha(Buffer.from("not a png at all, even if padded past 26 bytes"))).toBe(false);
    });
});

describe.runIf(isBunImageAvailable())("Bun.Image compression & readFile integration", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-bun-img-"));
    });

    afterEach(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("downscales oversized PNGs proportionally to MAX_IMAGE_DIMENSION", async () => {
        const wide = makeValidPng(2400, 1200, false);
        const res = await compressImage(wide, "image/png", { width: 2400, height: 1200 });
        expect(res.compressed).toBe(true);
        expect(res.width).toBe(MAX_IMAGE_DIMENSION);
        expect(res.height).toBe(Math.round(MAX_IMAGE_DIMENSION / 2));
        expect(res.buffer.byteLength).toBeLessThanOrEqual(TARGET_IMAGE_BYTE_SIZE);
    });

    it("compresses large noisy PNGs below TARGET_IMAGE_BYTE_SIZE via readFile", async () => {
        const largePng = makeValidPng(900, 700, true);
        expect(largePng.byteLength).toBeGreaterThan(TARGET_IMAGE_BYTE_SIZE);

        const filePath = path.join(tempDir, "heavy.png");
        await fs.writeFile(filePath, largePng);

        const toolResult = await readFile(filePath);
        expect(toolResult.status).toBe("success");
        expect(toolResult.images).toHaveLength(1);
        expect(toolResult.images![0]!.byteLength!).toBeLessThanOrEqual(TARGET_IMAGE_BYTE_SIZE);
        expect(toolResult.images![0]!.mediaType).toBe("image/jpeg");
        expect(toolResult.content).toContain("compressed from");

        const BunImage = getBunImage();
        const decodedMeta = await new BunImage(
            Buffer.from(toolResult.images![0]!.data, "base64")
        ).metadata();
        expect(decodedMeta.width).toBe(900);
        expect(decodedMeta.height).toBe(700);
    });

    it("re-compresses oversized JPEG inputs below TARGET_IMAGE_BYTE_SIZE", async () => {
        const BunImage = getBunImage();
        const noisyPng = makeValidPng(1800, 1200, true);
        const bigJpg = await new BunImage(noisyPng).jpeg({ quality: 98 }).toBuffer();
        expect(bigJpg.byteLength).toBeGreaterThan(TARGET_IMAGE_BYTE_SIZE);

        const res = await compressImage(bigJpg, "image/jpeg", { width: 1800, height: 1200 });
        expect(res.compressed).toBe(true);
        expect(res.mediaType).toBe("image/jpeg");
        expect(res.width).toBe(MAX_IMAGE_DIMENSION);
        expect(res.buffer.byteLength).toBeLessThanOrEqual(TARGET_IMAGE_BYTE_SIZE);
    });

    it("compresses oversized WebP inputs below TARGET_IMAGE_BYTE_SIZE", async () => {
        const BunImage = getBunImage();
        const noisyPng = makeValidPng(2000, 1200, true);
        const bigWebp = await new BunImage(noisyPng).webp({ quality: 98 }).toBuffer();
        expect(bigWebp.byteLength).toBeGreaterThan(TARGET_IMAGE_BYTE_SIZE);

        const res = await compressImage(bigWebp, "image/webp", { width: 2000, height: 1200 });
        expect(res.compressed).toBe(true);
        expect(res.mediaType).toBe("image/webp");
        expect(res.width).toBe(MAX_IMAGE_DIMENSION);
        expect(res.buffer.byteLength).toBeLessThanOrEqual(TARGET_IMAGE_BYTE_SIZE);
    });

    it("never returns a larger buffer than original when no resize is needed", async () => {
        const BunImage = getBunImage();
        const noisyPng = makeValidPng(900, 600, true);
        // Low-quality WebP so higher-quality re-encoding bloats the payload;
        // compressor must keep the smaller original buffer untouched.
        const compactWebp = await new BunImage(noisyPng).webp({ quality: 20 }).toBuffer();

        const res = await compressImage(
            compactWebp,
            "image/webp",
            { width: 900, height: 600 },
            {
                passthroughByteSize: compactWebp.byteLength - 1,
                targetByteSize: compactWebp.byteLength * 10,
            }
        );

        expect(res.compressed).toBe(false);
        expect(res.buffer).toBe(compactWebp);
    });

    it("compresses large noisy RGBA PNGs to WebP to preserve alpha transparency", async () => {
        const largeRgbaPng = makeValidPng(850, 650, true, true);
        expect(largeRgbaPng.byteLength).toBeGreaterThan(TARGET_IMAGE_BYTE_SIZE);

        const res = await compressImage(largeRgbaPng, "image/png", { width: 850, height: 650 });
        expect(res.compressed).toBe(true);
        expect(res.mediaType).toBe("image/webp");
        expect(res.buffer.byteLength).toBeLessThanOrEqual(TARGET_IMAGE_BYTE_SIZE);
        expect(res.width).toBe(850);
        expect(res.height).toBe(650);
    });

    it("continues to lower qualities instead of breaking early when q=82 bloats a smaller input", async () => {
        const BunImage = getBunImage();
        const noisyPng = makeValidPng(900, 600, true);
        const mediumJpeg = await new BunImage(noisyPng).jpeg({ quality: 75 }).toBuffer();
        const bloatedQ82 = await new BunImage(mediumJpeg).jpeg({ quality: 82 }).toBuffer();
        expect(bloatedQ82.byteLength).toBeGreaterThan(mediumJpeg.byteLength);

        const res = await compressImage(
            mediumJpeg,
            "image/jpeg",
            { width: 900, height: 600 },
            {
                passthroughByteSize: mediumJpeg.byteLength - 1,
                targetByteSize: mediumJpeg.byteLength * 2,
            }
        );

        expect(res.compressed).toBe(true);
        expect(res.mediaType).toBe("image/jpeg");
        expect(res.buffer.byteLength).toBeLessThan(mediumJpeg.byteLength);
        expect(res.width).toBe(900);
        expect(res.height).toBe(600);
    });
});
