import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { READ_FILE_MAX_CHARS, readFile, readFileTool } from "../read-file.js";
import {
    MAX_IMAGE_FILE_SIZE,
    detectImageMediaType,
    getImageDimensions,
    formatByteSize,
} from "../image.js";
import { ToolRegistry } from "../../registry.js";
import { sessionStore } from "../../../state/sessionStore.js";
import type { Session } from "../../../state/sessions.js";

const execFileAsync = promisify(execFile);

function makeSession(rootPath: string): Session {
    return {
        id: "test-read-file-sess",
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
        rootPath,
        settings: {},
    };
}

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
    return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, Buffer.alloc(4)]);
}

/** Builds a minimal valid JPEG buffer with an APP0 segment followed by an SOF0 segment. */
function makeJpeg(width = 640, height = 480): Buffer {
    const soi = Buffer.from([0xff, 0xd8]);
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]);
    const sof0 = Buffer.alloc(13);
    sof0[0] = 0xff;
    sof0[1] = 0xc0;
    sof0.writeUInt16BE(11, 2);
    sof0[4] = 8;
    sof0.writeUInt16BE(height, 5);
    sof0.writeUInt16BE(width, 7);
    return Buffer.concat([soi, app0, sof0, Buffer.from([0xff, 0xd9])]);
}

/** Builds a minimal valid GIF89a (or GIF87a) buffer with the given dimensions. */
function makeGif(width = 128, height = 64, version: "GIF87a" | "GIF89a" = "GIF89a"): Buffer {
    const buf = Buffer.alloc(14);
    buf.write(version, 0, "ascii");
    buf.writeUInt16LE(width, 6);
    buf.writeUInt16LE(height, 8);
    buf[13] = 0x3b; // trailer
    return buf;
}

function makeRiffWebp(chunkType: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(20);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(12 + payload.length, 4);
    header.write("WEBP", 8, "ascii");
    header.write(chunkType, 12, "ascii");
    header.writeUInt32LE(payload.length, 16);
    return Buffer.concat([header, payload]);
}

function makeWebpVp8x(width = 800, height = 600): Buffer {
    const payload = Buffer.alloc(10);
    const w = width - 1;
    const h = height - 1;
    payload[4] = w & 0xff;
    payload[5] = (w >> 8) & 0xff;
    payload[6] = (w >> 16) & 0xff;
    payload[7] = h & 0xff;
    payload[8] = (h >> 8) & 0xff;
    payload[9] = (h >> 16) & 0xff;
    return makeRiffWebp("VP8X", payload);
}

function makeWebpVp8l(width = 256, height = 144): Buffer {
    const payload = Buffer.alloc(5);
    payload[0] = 0x2f;
    const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
    payload.writeUInt32LE(packed >>> 0, 1);
    return makeRiffWebp("VP8L", payload);
}

function makeWebpVp8(width = 400, height = 300): Buffer {
    const payload = Buffer.alloc(10);
    payload[3] = 0x9d;
    payload[4] = 0x01;
    payload[5] = 0x2a;
    payload.writeUInt16LE(width & 0x3fff, 6);
    payload.writeUInt16LE(height & 0x3fff, 8);
    return makeRiffWebp("VP8 ", payload);
}

describe("image helpers", () => {
    it("detects magic bytes and parses dimensions for PNG, JPEG, GIF, and all WebP variants", () => {
        const cases = [
            { buf: makePng(1920, 1080), mediaType: "image/png", width: 1920, height: 1080 },
            { buf: makeJpeg(1024, 768), mediaType: "image/jpeg", width: 1024, height: 768 },
            { buf: makeGif(50, 25, "GIF87a"), mediaType: "image/gif", width: 50, height: 25 },
            { buf: makeGif(300, 200, "GIF89a"), mediaType: "image/gif", width: 300, height: 200 },
            { buf: makeWebpVp8x(1440, 900), mediaType: "image/webp", width: 1440, height: 900 },
            { buf: makeWebpVp8l(512, 256), mediaType: "image/webp", width: 512, height: 256 },
            { buf: makeWebpVp8(640, 360), mediaType: "image/webp", width: 640, height: 360 },
        ] as const;

        for (const c of cases) {
            expect(detectImageMediaType(c.buf)).toBe(c.mediaType);
            expect(getImageDimensions(c.buf, c.mediaType)).toEqual({ width: c.width, height: c.height });
        }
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

describe("readFile", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-read-file-"));
        sessionStore._setSession(makeSession(tempDir), { persist: false });
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    async function writeFixture(name: string, content: string | Buffer): Promise<string> {
        const filePath = path.join(tempDir, name);
        await fs.writeFile(filePath, content);
        return filePath;
    }

    it("returns 1-based line numbers for full and ranged reads, with or without trailing newlines", async () => {
        const filePath = await writeFixture("sample.ts", "const a = 1;\n  const b = 2;\n\nconst c = 3;\n");

        const full = await readFile(filePath);
        expect(full.status).toBe("success");
        expect(full.images).toBeUndefined();
        expect(full.content).toBe(
            [
                `file: ${filePath} | lines: 1-4 of 4`,
                "1: const a = 1;",
                "2:   const b = 2;",
                "3: ",
                "4: const c = 3;",
            ].join("\n")
        );

        const slice = await readFile(filePath, 2, 4);
        expect(slice.status).toBe("success");
        expect(slice.content).toBe(
            [
                `file: ${filePath} | lines: 2-4 of 4`,
                "2:   const b = 2;",
                "3: ",
                "4: const c = 3;",
            ].join("\n")
        );

        const noTrailPath = await writeFixture("no-trailing-nl.txt", "line1\nline2\nline3");
        const noTrail = await readFile(noTrailPath, 2, 3);
        expect(noTrail.status).toBe("success");
        expect(noTrail.content).toBe(`file: ${noTrailPath} | lines: 2-3 of 3\n2: line2\n3: line3`);
    });

    it("right-aligns line numbers across digit-width boundaries", async () => {
        const content = Array.from({ length: 12 }, (_, i) => `    line_${i + 1}`).join("\n") + "\n";
        const filePath = await writeFixture("multi-digit.py", content);

        const res = await readFile(filePath, 8, 11);
        expect(res.status).toBe("success");
        expect(res.content).toBe(
            [
                `file: ${filePath} | lines: 8-11 of 12`,
                " 8:     line_8",
                " 9:     line_9",
                "10:     line_10",
                "11:     line_11",
            ].join("\n")
        );
    });

    it("handles empty and single-newline files", async () => {
        const emptyPath = await writeFixture("empty.txt", "");

        const expectedEmpty = {
            content: `file: ${emptyPath} | lines: 0-0 of 0`,
            status: "success",
            metadata: { filesRead: [emptyPath] },
        };
        expect(await readFile(emptyPath)).toEqual(expectedEmpty);
        expect(await readFile(emptyPath, 1, 20)).toEqual(expectedEmpty);

        const emptyOob = await readFile(emptyPath, 2, 5);
        expect(emptyOob.status).toBe("error");
        expect(emptyOob.content).toContain("start line ( 2 ) is greater than file length ( 0 )");

        const singleNlPath = await writeFixture("single-nl.txt", "\n");
        const singleNl = await readFile(singleNlPath);
        expect(singleNl.status).toBe("success");
        expect(singleNl.content).toBe(`file: ${singleNlPath} | lines: 1-1 of 1\n1: `);
    });

    it("validates, clamps, and defaults line range bounds", async () => {
        const filePath = await writeFixture("short.txt", "one\ntwo\n");

        const expectedFull = `file: ${filePath} | lines: 1-2 of 2\n1: one\n2: two`;

        const clampedEnd = await readFile(filePath, 1, 50);
        expect(clampedEnd.status).toBe("success");
        expect(clampedEnd.content).toBe(expectedFull);

        const nullBounds = await readFile(filePath, null, null);
        expect(nullBounds.status).toBe("success");
        expect(nullBounds.content).toBe(expectedFull);

        const errorCases: Array<[number | undefined, number | undefined, string]> = [
            [5, 10, "start line ( 5 ) is greater than file length ( 2 )"],
            [2, 1, "end line is smaller than start line"],
            [1.5, 2, "start line must be an integer"],
            [1, 2.5, "end line must be an integer"],
            [0, 0, "end line ( 0 ) must be at least 1"],
        ];

        for (const [start, end, expectedError] of errorCases) {
            const res = await readFile(filePath, start, end);
            expect(res.status).toBe("error");
            expect(res.content).toContain(expectedError);
        }
    });

    it("reports normalized paths consistently for relative and padded filePath inputs", async () => {
        const absTxt = await writeFixture("rel.txt", "hello\n");
        const txtRes = await readFile("  ./rel.txt  ");
        expect(txtRes.status).toBe("success");
        expect(txtRes.content).toBe(`file: ${absTxt} | lines: 1-1 of 1\n1: hello`);
        expect(txtRes.metadata?.filesRead).toEqual([absTxt]);

        const absPng = await writeFixture("rel.png", makePng(32, 16));
        const imgRes = await readFile("  ./rel.png  ");
        expect(imgRes.status).toBe("success");
        expect(imgRes.content).toContain(`file: ${absPng} | image`);
        expect(imgRes.images?.[0]?.filePath).toBe(absPng);
        expect(imgRes.metadata?.filesRead).toEqual([absPng]);
    });

    it("truncates between lines with truthful headers and seamless continuation across digit-width boundaries", async () => {
        const lines = Array.from({ length: 200 }, (_, i) => `const v_${i + 1} = "${"x".repeat(40)}";`);
        const filePath = await writeFixture("med.ts", lines.join("\n") + "\n");

        const res = await readFile(filePath, 1, undefined, 1000);
        expect(res.status).toBe("success");
        expect(res.metadata?.truncated).toBe(true);
        expect(res.content.length).toBeLessThanOrEqual(1000);
        const match = res.content.match(/^file: .*med\.ts \| lines: 1-(\d+) of 200\n/);
        expect(match).not.toBeNull();
        const end = Number(match![1]);
        expect(end).toBeGreaterThan(9); // crosses 1-digit to 2-digit line-number width
        expect(end).toBeLessThan(200);
        expect(res.content).toContain(` 9: ${lines[8]}\n10: ${lines[9]}`);
        expect(res.content).toContain(
            `${end}: ${lines[end - 1]}\n\n[… truncated at line ${end} of 200. Use startLine: ${end + 1} to continue.]`
        );

        const next = await readFile(filePath, end + 1, end + 3);
        expect(next.status).toBe("success");
        expect(next.content).toContain(`${end + 1}: ${lines[end]}`);
    });

    it("truncates single oversized lines with content and never splits UTF-16 surrogate pairs", async () => {
        // Exceeds default READ_FILE_MAX_CHARS (60KB) and spans multiple read chunks
        const minPath = await writeFixture("minified.json", `{"k":"${"x".repeat(70_000)}"}`);
        const minRes = await readFile(minPath, 1, 1);
        expect(minRes.status).toBe("success");
        expect(minRes.metadata?.truncated).toBe(true);
        expect(minRes.content).toContain(`file: ${minPath} | lines: 1-1 of 1\n1: {"k":"xxxx`);
        expect(minRes.content.length).toBeGreaterThan(50_000);
        expect(minRes.content.length).toBeLessThanOrEqual(READ_FILE_MAX_CHARS);
        expect(minRes.content).toContain("line 1 truncated to fit output limit");

        // Both odd and even prefix lengths guarantee one cut lands mid-surrogate pair regardless of tempDir length
        for (const prefix of ["a", "aa"]) {
            const emojiPath = await writeFixture("emoji-line.txt", prefix + "🎉".repeat(200));
            const res = await readFile(emojiPath, 1, 1, 400);
            expect(res.status).toBe("success");
            expect(res.metadata?.truncated).toBe(true);
            expect(res.content).toContain(`1: ${prefix}🎉`);
            expect(res.content).toContain("line 1 truncated to fit output limit");
            expect(res.content.length).toBeLessThanOrEqual(400);
            expect(res.content.toWellFormed()).toBe(res.content);
        }
    });

    it("handles CRLF, double-CR, and trailing CR across the 8KB probe boundary", async () => {
        // Put '\r' at byte 8191 (end of 8KB probe) and '\n' at byte 8192 (start of next chunk)
        const line1 = "a".repeat(8191);
        const line2 = "b".repeat(10) + "\r";
        const line3 = "tail\r";
        const filePath = await writeFixture("cr-boundary.txt", `${line1}\r\n${line2}\r\n${line3}`);

        const res = await readFile(filePath);
        expect(res.status).toBe("success");
        expect(res.content).toBe(
            [
                `file: ${filePath} | lines: 1-3 of 3`,
                `1: ${line1}`,
                `2: ${line2}`,
                `3: ${line3}`,
            ].join("\n")
        );
    });

    it("streams multi-chunk files across the 64KB chunk boundary with split UTF-8", async () => {
        // 800 lines * 82 bytes = 65,600 bytes. Line 801 places '€' (3 UTF-8 bytes) at byte 73,727..73,729,
        // splitting it across the 8KB probe + 64KB stream chunk boundary (73,728).
        const prefixLine = "a".repeat(80);
        const splitLine = `${"x".repeat(8127)}€-after`;
        const lines = [
            ...Array.from({ length: 800 }, () => prefixLine),
            splitLine,
            "tail-1",
            "tail-2",
        ];
        const filePath = await writeFixture("multi-chunk.log", lines.join("\r\n") + "\r\n");

        // Skip across chunks 0..1, then decode line 801 spanning chunk 1 -> chunk 2
        const slice = await readFile(filePath, 800, 803);
        expect(slice.status).toBe("success");
        expect(slice.content).toBe(
            [
                `file: ${filePath} | lines: 800-803 of 803`,
                `800: ${prefixLine}`,
                `801: ${splitLine}`,
                "802: tail-1",
                "803: tail-2",
            ].join("\n")
        );

        // Read early lines, then scan remaining chunks to report exact total line count
        const head = await readFile(filePath, 1, 2);
        expect(head.status).toBe("success");
        expect(head.content).toBe(`file: ${filePath} | lines: 1-2 of 803\n1: ${prefixLine}\n2: ${prefixLine}`);

        const oob = await readFile(filePath, 804, 810);
        expect(oob.status).toBe("error");
        expect(oob.content).toContain("start line ( 804 ) is greater than file length ( 803 )");
    });

    it("rejects invalid paths, missing files, directories, binary files, and FIFOs", async () => {
        expect((await readFile("" as any)).status).toBe("error");
        expect((await readFile(undefined as any)).status).toBe("error");

        const missingRes = await readFile(path.join(tempDir, "nope.txt"));
        expect(missingRes.status).toBe("error");
        expect(missingRes.content).toContain("File not found");

        const dirRes = await readFile(tempDir);
        expect(dirRes.status).toBe("error");
        expect(dirRes.content).toContain("Path is a directory");

        const binPath = await writeFixture("app.bin", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x03]));
        const binRes = await readFile(binPath);
        expect(binRes.status).toBe("error");
        expect(binRes.content).toContain("Binary file cannot be read as text");

        if (process.platform !== "win32") {
            const fifoPath = path.join(tempDir, "pipe.fifo");
            await execFileAsync("mkfifo", [fifoPath]);
            const fifoRes = await readFile(fifoPath);
            expect(fifoRes.status).toBe("error");
            expect(fifoRes.content).toContain("Path is not a regular file");
        }
    });

    describe("images", () => {
        it("reads PNG, JPEG, GIF, and WebP files as multimodal image attachments", async () => {
            const cases = [
                { name: "screen.png", buf: makePng(1280, 720), mediaType: "image/png", width: 1280, height: 720 },
                { name: "photo.jpg", buf: makeJpeg(800, 600), mediaType: "image/jpeg", width: 800, height: 600 },
                { name: "photo2.JPEG", buf: makeJpeg(640, 480), mediaType: "image/jpeg", width: 640, height: 480 },
                { name: "anim.gif", buf: makeGif(100, 80), mediaType: "image/gif", width: 100, height: 80 },
                { name: "banner.webp", buf: makeWebpVp8x(1024, 512), mediaType: "image/webp", width: 1024, height: 512 },
            ];

            for (const c of cases) {
                const filePath = await writeFixture(c.name, c.buf);
                const res = await readFile(filePath);
                expect(res.status).toBe("success");
                expect(res.content).toContain(`file: ${filePath} | image (${c.mediaType} | ${c.width}x${c.height}`);
                expect(res.images).toEqual([
                    {
                        mediaType: c.mediaType,
                        data: c.buf.toString("base64"),
                        filePath,
                        byteLength: c.buf.byteLength,
                        width: c.width,
                        height: c.height,
                    },
                ]);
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

        it("sniffs misnamed and extensionless images via magic bytes and ignores line bounds", async () => {
            const misnamedPath = await writeFixture("actually-png.jpg", makePng(400, 300));
            const misnamedRes = await readFile(misnamedPath, 50, 10); // inverted bounds ignored for images
            expect(misnamedRes.status).toBe("success");
            expect(misnamedRes.images).toHaveLength(1);
            expect(misnamedRes.images![0]).toMatchObject({ mediaType: "image/png", width: 400, height: 300 });

            const png = makePng(50, 60);
            const extlessPath = await writeFixture("tmp_upload_123", png);
            const extlessRes = await readFile(extlessPath);
            expect(extlessRes.status).toBe("success");
            expect(extlessRes.images).toHaveLength(1);
            expect(extlessRes.images![0]).toMatchObject({
                mediaType: "image/png",
                data: png.toString("base64"),
            });
        });

        it("reads SVG and .raw files as plain UTF-8 text rather than binary images", async () => {
            const textImageExts = [
                { name: "icon.svg", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>', range: "1-1 of 1", snippet: "<svg" },
                { name: "http-dump.raw", body: "GET /index.html HTTP/1.1\nHost: example.com", range: "1-2 of 2", snippet: "GET /index.html HTTP/1.1" },
            ];

            for (const c of textImageExts) {
                const res = await readFile(await writeFixture(c.name, c.body));
                expect(res.status).toBe("success");
                expect(res.images).toBeUndefined();
                expect(res.content).toContain(`lines: ${c.range}`);
                expect(res.content).toContain(c.snippet);
            }
        });

        it("rejects unsupported image extensions and empty or corrupt image files", async () => {
            for (const ext of [".bmp", ".ico", ".tiff", ".avif", ".heic"]) {
                const filePath = await writeFixture(`sample${ext}`, Buffer.from([0x42, 0x4d, 0x00, 0x01]));
                const res = await readFile(filePath);
                expect(res.status).toBe("error");
                expect(res.images).toBeUndefined();
                expect(res.content).toContain(`Unsupported image format (${ext})`);
                expect(res.content).toContain("PNG (.png), JPEG (.jpg, .jpeg), GIF (.gif), and WebP (.webp)");
            }

            const emptyRes = await readFile(await writeFixture("empty.png", Buffer.alloc(0)));
            expect(emptyRes.status).toBe("error");
            expect(emptyRes.content).toContain("Image file is empty");

            const corruptRes = await readFile(await writeFixture("fake.png", "not actually a png"));
            expect(corruptRes.status).toBe("error");
            expect(corruptRes.content).toContain("does not contain valid PNG, JPEG, GIF, or WebP");
        });

        it("rejects image files exceeding MAX_IMAGE_FILE_SIZE with or without extension", async () => {
            const withExt = await writeFixture("huge.png", makePng(100, 100));
            await fs.truncate(withExt, MAX_IMAGE_FILE_SIZE + 1);

            const res1 = await readFile(withExt);
            expect(res1.status).toBe("error");
            expect(res1.images).toBeUndefined();
            expect(res1.content).toContain("Image file is too large");
            expect(res1.content).toContain(formatByteSize(MAX_IMAGE_FILE_SIZE));

            const withoutExt = path.join(tempDir, "huge_no_ext");
            await fs.rename(withExt, withoutExt);
            const res2 = await readFile(withoutExt);
            expect(res2.status).toBe("error");
            expect(res2.images).toBeUndefined();
            expect(res2.content).toContain("Image file is too large");
        });
    });

    describe("readFileTool", () => {
        it("preserves verbatim text, images, and coerced bounds through ToolRegistry.dispatch without spilling", async () => {
            expect(readFileTool.output?.spill).toBe(false);

            const registry = new ToolRegistry();
            registry.register(readFileTool);

            const textPath = await writeFixture("verbatim.txt", "\x1b[31mred\x1b[0m\r\nfoo\rbar\r\nsame\r\nsame\r\n");
            const textRes = await registry.dispatch(
                "read_file",
                { filePath: textPath, startLine: "", endLine: null },
                {}
            );
            expect(textRes.status).toBe("success");
            expect(textRes.content).toBe(
                [
                    `file: ${textPath} | lines: 1-4 of 4`,
                    "1: \x1b[31mred\x1b[0m",
                    "2: foo\rbar",
                    "3: same",
                    "4: same",
                ].join("\n")
            );

            const png = makePng(64, 32);
            const imgPath = await writeFixture("ui.png", png);
            const imgRes = await registry.dispatch("read_file", { filePath: imgPath }, {});
            expect(imgRes.status).toBe("success");
            expect(imgRes.images).toHaveLength(1);
            expect(imgRes.images![0]!.data).toBe(png.toString("base64"));
            expect(imgRes.metadata?.isImage).toBe(true);
            expect(imgRes.metadata?.durationMs).toBeGreaterThanOrEqual(0);
        });
    });
});
