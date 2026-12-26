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

    it("returns error results for missing parent directories and directory targets", async () => {
        const missingParentPath = path.join(tempDir, "missing-dir", "file.txt");
        const enoentRes = await writeFile(missingParentPath, "hello");
        expect(enoentRes).toEqual({
            status: "error",
            content: `Error: Directory not found: ${missingParentPath}`,
        });

        const dirPath = path.join(tempDir, "subdir");
        await fs.mkdir(dirPath);
        const eisdirRes = await writeFile(dirPath, "hello");
        expect(eisdirRes.status).toBe("error");
        expect(eisdirRes.content).toContain("Error writing to file:");
        expect(eisdirRes.content).toContain("EISDIR");
        expect(eisdirRes.metadata).toBeUndefined();
    });

    it.skipIf(skipPermissionTests)("returns permission-denied error when target cannot be written", async () => {
        const roPath = path.join(tempDir, "readonly.txt");
        await fs.writeFile(roPath, "original", "utf-8");
        await fs.chmod(roPath, 0o444);

        try {
            const res = await writeFile(roPath, "updated");
            expect(res).toEqual({
                status: "error",
                content: `Error: Permission denied: ${roPath}`,
            });
            await expect(fs.readFile(roPath, "utf-8")).resolves.toBe("original");
        } finally {
            await fs.chmod(roPath, 0o644);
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
    });
});
