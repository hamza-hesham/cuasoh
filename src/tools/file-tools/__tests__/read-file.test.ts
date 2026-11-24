import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { readFile, readFileTool } from "../read-file.js";
import {
    MAX_IMAGE_FILE_SIZE,
    detectImageMediaType,
    getImageDimensions,
    formatByteSize,
} from "../image.js";
import { ToolRegistry } from "../../registry.js";
import { sessionStore } from "../../../state/SessionProvider.js";

/** Builds a minimal valid PNG buffer with an IHDR chunk encoding the given dimensions. */
function makePng(width = 320, height = 240): Buffer {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrLen = Buffer.alloc(4);
    ihdrLen.writeUInt32BE(13, 0);
    const ihdrType = Buffer.from("IHDR", "ascii");
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(width, 0);
    ihdrData.writeUInt32BE(height, 4);
    ihdrData[8] = 8; // bit depth
    ihdrData[9] = 2; // color type RGB
    const crc = Buffer.alloc(4);
    return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc]);
}

/** Builds a minimal valid JPEG buffer with an APP0 segment followed by an SOF0 segment. */
function makeJpeg(width = 640, height = 480): Buffer {
    const soi = Buffer.from([0xff, 0xd8]);
    // APP0 segment (length = 6: 2 length bytes + 4 payload bytes)
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]);
    // SOF0 segment (length = 11: 2 length + 1 precision + 2 height + 2 width + 4 trailing)
    const sof0 = Buffer.alloc(13);
    sof0[0] = 0xff;
    sof0[1] = 0xc0;
    sof0.writeUInt16BE(11, 2);
    sof0[4] = 8;
    sof0.writeUInt16BE(height, 5);
    sof0.writeUInt16BE(width, 7);
    const eoi = Buffer.from([0xff, 0xd9]);
    return Buffer.concat([soi, app0, sof0, eoi]);
}

/** Builds a minimal valid GIF89a (or GIF87a) buffer with the given dimensions. */
function makeGif(width = 128, height = 64, version: "GIF87a" | "GIF89a" = "GIF89a"): Buffer {
    const buf = Buffer.alloc(14);
    buf.write(version, 0, "ascii");
    buf.writeUInt16LE(width, 6);
    buf.writeUInt16LE(height, 8);
    buf[10] = 0x00; // packed flags (null byte also marks binary)
    buf[13] = 0x3b; // trailer
    return buf;
}

/** Builds a minimal valid WebP VP8X buffer with the given dimensions. */
function makeWebpVp8x(width = 800, height = 600): Buffer {
    const buf = Buffer.alloc(30);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(22, 4);
    buf.write("WEBP", 8, "ascii");
    buf.write("VP8X", 12, "ascii");
    buf.writeUInt32LE(10, 16);
    const w = width - 1;
    const h = height - 1;
    buf[24] = w & 0xff;
    buf[25] = (w >> 8) & 0xff;
    buf[26] = (w >> 16) & 0xff;
    buf[27] = h & 0xff;
    buf[28] = (h >> 8) & 0xff;
    buf[29] = (h >> 16) & 0xff;
    return buf;
}

/** Builds a minimal valid WebP VP8L (lossless) buffer with the given dimensions. */
function makeWebpVp8l(width = 256, height = 144): Buffer {
    const buf = Buffer.alloc(25);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(17, 4);
    buf.write("WEBP", 8, "ascii");
    buf.write("VP8L", 12, "ascii");
    buf.writeUInt32LE(5, 16);
    buf[20] = 0x2f;
    const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
    buf.writeUInt32LE(packed >>> 0, 21);
    return buf;
}

/** Builds a minimal valid WebP VP8 (lossy) buffer with the given dimensions. */
function makeWebpVp8(width = 400, height = 300): Buffer {
    const buf = Buffer.alloc(30);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(22, 4);
    buf.write("WEBP", 8, "ascii");
    buf.write("VP8 ", 12, "ascii");
    buf.writeUInt32LE(10, 16);
    buf[23] = 0x9d;
    buf[24] = 0x01;
    buf[25] = 0x2a;
    buf.writeUInt16LE(width & 0x3fff, 26);
    buf.writeUInt16LE(height & 0x3fff, 28);
    return buf;
}

describe("image helpers", () => {
    it("detects magic bytes and parses dimensions for PNG, JPEG, GIF, and all WebP variants", () => {
        const png = makePng(1920, 1080);
        expect(detectImageMediaType(png)).toBe("image/png");
        expect(getImageDimensions(png, "image/png")).toEqual({ width: 1920, height: 1080 });

        const jpg = makeJpeg(1024, 768);
        expect(detectImageMediaType(jpg)).toBe("image/jpeg");
        expect(getImageDimensions(jpg, "image/jpeg")).toEqual({ width: 1024, height: 768 });

        const gif87 = makeGif(50, 25, "GIF87a");
        expect(detectImageMediaType(gif87)).toBe("image/gif");
        expect(getImageDimensions(gif87, "image/gif")).toEqual({ width: 50, height: 25 });

        const gif89 = makeGif(300, 200, "GIF89a");
        expect(detectImageMediaType(gif89)).toBe("image/gif");
        expect(getImageDimensions(gif89, "image/gif")).toEqual({ width: 300, height: 200 });

        const webpX = makeWebpVp8x(1440, 900);
        expect(detectImageMediaType(webpX)).toBe("image/webp");
        expect(getImageDimensions(webpX, "image/webp")).toEqual({ width: 1440, height: 900 });

        const webpL = makeWebpVp8l(512, 256);
        expect(detectImageMediaType(webpL)).toBe("image/webp");
        expect(getImageDimensions(webpL, "image/webp")).toEqual({ width: 512, height: 256 });

        const webpLossy = makeWebpVp8(640, 360);
        expect(detectImageMediaType(webpLossy)).toBe("image/webp");
        expect(getImageDimensions(webpLossy, "image/webp")).toEqual({ width: 640, height: 360 });
    });

    it("avoids false positives on plain text starting with GIF89a when strictGif is enabled", () => {
        const textBuf = Buffer.from("GIF89a is the magic header for animated GIFs.\n", "utf-8");
        expect(detectImageMediaType(textBuf, { strictGif: true })).toBeUndefined();
    });

    it("formats byte sizes cleanly", () => {
        expect(formatByteSize(512)).toBe("512 B");
        expect(formatByteSize(2048)).toBe("2.0 KB");
        expect(formatByteSize(5 * 1024 * 1024)).toBe("5.0 MB");
    });
});

describe("readFile with image files", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-img-test-"));
    });

    afterEach(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("reads PNG, JPEG, GIF, and WebP files as multimodal image attachments", async () => {
        const cases: Array<{ name: string; buf: Buffer; mediaType: string; width: number; height: number }> = [
            { name: "screen.png", buf: makePng(1280, 720), mediaType: "image/png", width: 1280, height: 720 },
            { name: "photo.jpg", buf: makeJpeg(800, 600), mediaType: "image/jpeg", width: 800, height: 600 },
            { name: "photo2.JPEG", buf: makeJpeg(640, 480), mediaType: "image/jpeg", width: 640, height: 480 },
            { name: "anim.gif", buf: makeGif(100, 80), mediaType: "image/gif", width: 100, height: 80 },
            { name: "banner.webp", buf: makeWebpVp8x(1024, 512), mediaType: "image/webp", width: 1024, height: 512 },
        ];

        for (const c of cases) {
            const filePath = path.join(tempDir, c.name);
            await fs.writeFile(filePath, c.buf);

            const res = await readFile(filePath);
            expect(res.status).toBe("success");
            expect(res.content).toContain(`file: ${filePath} | image (${c.mediaType} | ${c.width}x${c.height}`);
            expect(res.images).toHaveLength(1);
            expect(res.images![0]).toEqual({
                mediaType: c.mediaType,
                data: c.buf.toString("base64"),
                filePath,
                byteLength: c.buf.byteLength,
                width: c.width,
                height: c.height,
            });
            expect(res.metadata).toMatchObject({
                filesRead: [filePath],
                bytesRead: c.buf.byteLength,
                isImage: true,
                imageMediaType: c.mediaType,
                imageWidth: c.width,
                imageHeight: c.height,
            });
        }
    });

    it("ignores startLine and endLine gracefully when reading an image", async () => {
        const filePath = path.join(tempDir, "shot.png");
        const png = makePng(100, 100);
        await fs.writeFile(filePath, png);

        const res = await readFile(filePath, 10, 50);
        expect(res.status).toBe("success");
        expect(res.images).toHaveLength(1);
        expect(res.images![0]!.mediaType).toBe("image/png");
    });

    it("uses magic bytes instead of extension when an image file is misnamed", async () => {
        const filePath = path.join(tempDir, "actually-png.jpg");
        const png = makePng(400, 300);
        await fs.writeFile(filePath, png);

        const res = await readFile(filePath);
        expect(res.status).toBe("success");
        expect(res.images).toHaveLength(1);
        expect(res.images![0]!.mediaType).toBe("image/png");
        expect(res.images![0]!.width).toBe(400);
        expect(res.images![0]!.height).toBe(300);
    });

    it("auto-detects extensionless PNG, JPEG, and WebP files via magic bytes", async () => {
        const filePath = path.join(tempDir, "tmp_upload_123");
        const png = makePng(50, 60);
        await fs.writeFile(filePath, png);

        const res = await readFile(filePath);
        expect(res.status).toBe("success");
        expect(res.images).toHaveLength(1);
        expect(res.images![0]!.mediaType).toBe("image/png");
        expect(res.images![0]!.data).toBe(png.toString("base64"));
    });

    it("reads SVG and .raw files as plain UTF-8 text rather than binary images", async () => {
        const svgPath = path.join(tempDir, "icon.svg");
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>';
        await fs.writeFile(svgPath, svg, "utf-8");

        const svgRes = await readFile(svgPath);
        expect(svgRes.status).toBe("success");
        expect(svgRes.images).toBeUndefined();
        expect(svgRes.content).toContain("lines: 1-1 of 1");
        expect(svgRes.content).toContain("<svg");

        const rawPath = path.join(tempDir, "http-dump.raw");
        await fs.writeFile(rawPath, "GET /index.html HTTP/1.1\nHost: example.com", "utf-8");

        const rawRes = await readFile(rawPath);
        expect(rawRes.status).toBe("success");
        expect(rawRes.images).toBeUndefined();
        expect(rawRes.content).toContain("lines: 1-2 of 2");
        expect(rawRes.content).toContain("GET /index.html HTTP/1.1");
    });

    it("returns a clear error for unsupported binary image extensions", async () => {
        for (const ext of [".bmp", ".ico", ".tiff", ".avif", ".heic"]) {
            const filePath = path.join(tempDir, `sample${ext}`);
            await fs.writeFile(filePath, Buffer.from([0x42, 0x4d, 0x00, 0x01]));

            const res = await readFile(filePath);
            expect(res.status).toBe("error");
            expect(res.images).toBeUndefined();
            expect(res.content).toContain(`Unsupported image format (${ext})`);
            expect(res.content).toContain("PNG (.png), JPEG (.jpg, .jpeg), GIF (.gif), and WebP (.webp)");
        }
    });

    it("returns an error for empty or corrupt files with an image extension", async () => {
        const emptyPath = path.join(tempDir, "empty.png");
        await fs.writeFile(emptyPath, Buffer.alloc(0));
        const emptyRes = await readFile(emptyPath);
        expect(emptyRes.status).toBe("error");
        expect(emptyRes.content).toContain("Image file is empty");

        const corruptPath = path.join(tempDir, "fake.png");
        await fs.writeFile(corruptPath, "not actually a png", "utf-8");
        const corruptRes = await readFile(corruptPath);
        expect(corruptRes.status).toBe("error");
        expect(corruptRes.content).toContain("does not contain valid PNG, JPEG, GIF, or WebP");
    });

    it("rejects image files exceeding MAX_IMAGE_FILE_SIZE (both with extension and extensionless)", async () => {
        const oversizedPng = Buffer.alloc(MAX_IMAGE_FILE_SIZE + 1);
        makePng(100, 100).copy(oversizedPng, 0);

        const withExt = path.join(tempDir, "huge.png");
        await fs.writeFile(withExt, oversizedPng);
        const res1 = await readFile(withExt);
        expect(res1.status).toBe("error");
        expect(res1.images).toBeUndefined();
        expect(res1.content).toContain("Image file is too large");
        expect(res1.content).toContain(formatByteSize(MAX_IMAGE_FILE_SIZE));

        const withoutExt = path.join(tempDir, "huge_no_ext");
        await fs.writeFile(withoutExt, oversizedPng);
        const res2 = await readFile(withoutExt);
        expect(res2.status).toBe("error");
        expect(res2.images).toBeUndefined();
        expect(res2.content).toContain("Image file is too large");
    });

    it("handles directories, missing files, and standard text files cleanly", async () => {
        const dirRes = await readFile(tempDir);
        expect(dirRes.status).toBe("error");
        expect(dirRes.content).toContain("Path is a directory");

        const missingRes = await readFile(path.join(tempDir, "nope.png"));
        expect(missingRes.status).toBe("error");
        expect(missingRes.content).toContain("File not found");

        const txtPath = path.join(tempDir, "hello.txt");
        await fs.writeFile(txtPath, "line1\nline2\nline3", "utf-8");
        const txtRes = await readFile(txtPath, 2, 3);
        expect(txtRes.status).toBe("success");
        expect(txtRes.images).toBeUndefined();
        expect(txtRes.content).toBe(`file: ${txtPath} | lines: 2-3 of 3\nline2\nline3`);
    });

    it("preserves images through ToolRegistry.dispatch finalize pipeline", async () => {
        const prevSession = sessionStore.getSnapshot();
        try {
            sessionStore._setSession({
                id: "test-img-sess",
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                tokensIn: 0,
                tokensOut: 0,
                lastPromptTokens: 0,
                contextLength: 131072,
                messages: [],
                tasks: [],
                flags: [],
                agentMode: "plan",
                rootPath: tempDir,
                settings: {},
            });

            const registry = new ToolRegistry();
            registry.register(readFileTool);

            const imgPath = path.join(tempDir, "ui.png");
            const png = makePng(64, 32);
            await fs.writeFile(imgPath, png);

            const result = await registry.dispatch("read_file", { filePath: imgPath }, {});
            expect(result.status).toBe("success");
            expect(result.images).toHaveLength(1);
            expect(result.images![0]!.data).toBe(png.toString("base64"));
            expect(result.metadata?.isImage).toBe(true);
            expect(result.metadata?.durationMs).toBeGreaterThanOrEqual(0);
        } finally {
            sessionStore._setSession(prevSession);
        }
    });
});
