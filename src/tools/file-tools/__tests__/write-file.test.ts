import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { writeFile, writeFileTool } from "../write-file.js";
import { sessionStore } from "../../../state/sessionStore.js";
import type { Session } from "../../../state/sessions.js";

const skipPermissionTests = process.platform === "win32" || process.getuid?.() === 0;

function makeSession(rootPath: string): Session {
    return {
        id: "test-write-file-sess",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 128000,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: "build",
        rootPath,
        settings: {},
    };
}

describe("writeFile", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-write-file-"));
        sessionStore._setSession(makeSession(tempDir), { persist: false });
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    it("creates a new file from a relative path and reports exact stats", async () => {
        const filePath = path.join(tempDir, "notes.txt");
        const res = await writeFile("notes.txt", "one\ntwo\n");

        expect(res).toEqual({
            status: "success",
            content: `Successfully created ${filePath} (2 lines, 8 bytes)`,
            metadata: {
                filesModified: [filePath],
                created: true,
                linesWritten: 2,
                bytesWritten: 8,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("one\ntwo\n");
    });

    it("overwrites an existing file and reports exact stats", async () => {
        const filePath = path.join(tempDir, "notes.txt");
        await fs.writeFile(filePath, "old content", "utf-8");

        const res = await writeFile(filePath, "new\ncontent");

        expect(res).toEqual({
            status: "success",
            content: `Successfully overwrote ${filePath} (2 lines, 11 bytes)`,
            metadata: {
                filesModified: [filePath],
                created: false,
                linesWritten: 2,
                bytesWritten: 11,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("new\ncontent");
    });

    it("counts empty, singular, newline-only, CRLF, and multi-byte UTF-8 content accurately", async () => {
        const cases = [
            { name: "empty.txt", content: "", summary: "0 lines, 0 bytes", linesWritten: 0, bytesWritten: 0 },
            { name: "single.txt", content: "x", summary: "1 line, 1 byte", linesWritten: 1, bytesWritten: 1 },
            { name: "newline.txt", content: "\n", summary: "1 line, 1 byte", linesWritten: 1, bytesWritten: 1 },
            { name: "crlf.txt", content: "a\r\nb\r\n", summary: "2 lines, 6 bytes", linesWritten: 2, bytesWritten: 6 },
            { name: "utf8.txt", content: "héllo 🎉\n", summary: "1 line, 12 bytes", linesWritten: 1, bytesWritten: 12 },
        ];

        for (const c of cases) {
            const filePath = path.join(tempDir, c.name);
            const res = await writeFile(filePath, c.content);

            expect(res).toEqual({
                status: "success",
                content: `Successfully created ${filePath} (${c.summary})`,
                metadata: {
                    filesModified: [filePath],
                    created: true,
                    linesWritten: c.linesWritten,
                    bytesWritten: c.bytesWritten,
                },
            });
            await expect(fs.readFile(filePath, "utf-8")).resolves.toBe(c.content);
        }
    });

    it("creates missing nested parent directories automatically when writing a new file", async () => {
        const nestedRel = path.join("nested", "deep", "dir", "file.txt");
        const nestedAbs = path.join(tempDir, nestedRel);
        const res = await writeFile(nestedRel, "hello nested");

        expect(res).toEqual({
            status: "success",
            content: `Successfully created ${nestedAbs} (1 line, 12 bytes)`,
            metadata: {
                filesModified: [nestedAbs],
                created: true,
                linesWritten: 1,
                bytesWritten: 12,
            },
        });
        await expect(fs.readFile(nestedAbs, "utf-8")).resolves.toBe("hello nested");
    });

    it("returns error results for directory targets and non-directory ancestors", async () => {
        const dirPath = path.join(tempDir, "subdir");
        await fs.mkdir(dirPath);
        const eisdirRes = await writeFile(dirPath, "hello");
        expect(eisdirRes.status).toBe("error");
        expect(eisdirRes.content).toContain("Error writing to file:");
        expect(eisdirRes.content).toContain("EISDIR");
        expect(eisdirRes.metadata).toBeUndefined();

        const blockerFile = path.join(tempDir, "blocker");
        await fs.writeFile(blockerFile, "keep me", "utf-8");
        const blockedDirect = await writeFile(path.join(blockerFile, "child.txt"), "hello");
        expect(blockedDirect.status).toBe("error");
        expect(blockedDirect.content).toContain("Error writing to file:");
        expect(blockedDirect.metadata).toBeUndefined();

        const blockedNested = await writeFile(path.join(blockerFile, "sub", "child.txt"), "hello");
        expect(blockedNested.status).toBe("error");
        expect(blockedNested.content).toContain("Error writing to file:");
        expect(blockedNested.metadata).toBeUndefined();
        await expect(fs.readFile(blockerFile, "utf-8")).resolves.toBe("keep me");
    });

    it.skipIf(skipPermissionTests)("returns permission-denied error when target or missing parent cannot be created", async () => {
        const roPath = path.join(tempDir, "readonly.txt");
        await fs.writeFile(roPath, "original", "utf-8");
        await fs.chmod(roPath, 0o444);

        const roDir = path.join(tempDir, "readonly-dir");
        await fs.mkdir(roDir);
        await fs.chmod(roDir, 0o555);

        try {
            const res = await writeFile(roPath, "updated");
            expect(res).toEqual({
                status: "error",
                content: `Error: Permission denied: ${roPath}`,
            });
            await expect(fs.readFile(roPath, "utf-8")).resolves.toBe("original");

            const nestedUnderRo = path.join(roDir, "missing", "child.txt");
            const nestedRes = await writeFile(nestedUnderRo, "blocked");
            expect(nestedRes).toEqual({
                status: "error",
                content: `Error: Permission denied: ${nestedUnderRo}`,
            });
        } finally {
            await fs.chmod(roPath, 0o644);
            await fs.chmod(roDir, 0o755);
        }
    });

    describe("writeFileTool", () => {
        it("allows empty-string writes through guard and handler while denying missing filePath", async () => {
            const filePath = path.join(tempDir, "empty-via-tool.txt");

            expect(await writeFileTool.guard!({ content: "hi" }, {})).toEqual({
                action: "deny",
                reason: "filePath is required",
            });
            expect(await writeFileTool.guard!({ filePath, content: "" }, {})).toEqual({
                action: "allow",
            });

            const res = await writeFileTool.handler({ filePath, content: "" }, {});
            expect(res).toEqual({
                status: "success",
                content: `Successfully created ${filePath} (0 lines, 0 bytes)`,
                metadata: {
                    filesModified: [filePath],
                    created: true,
                    linesWritten: 0,
                    bytesWritten: 0,
                },
            });
            await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("");
        });

        it("allows nested writes through guard and creates missing parent directories via handler", async () => {
            const nestedPath = path.join(tempDir, "a", "b", "nested.txt");

            expect(await writeFileTool.guard!({ filePath: nestedPath, content: "ok" }, {})).toEqual({
                action: "allow",
            });

            const res = await writeFileTool.handler({ filePath: nestedPath, content: "ok" }, {});
            expect(res).toEqual({
                status: "success",
                content: `Successfully created ${nestedPath} (1 line, 2 bytes)`,
                metadata: {
                    filesModified: [nestedPath],
                    created: true,
                    linesWritten: 1,
                    bytesWritten: 2,
                },
            });
            await expect(fs.readFile(nestedPath, "utf-8")).resolves.toBe("ok");
        });
    });
});
