import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { editFile, editFileTool } from "../edit-file.js";
import { sessionStore } from "../../../state/sessionStore.js";
import type { Session } from "../../../state/sessions.js";

const skipPermissionTests = process.platform === "win32" || process.getuid?.() === 0;

function makeSession(rootPath: string): Session {
    return {
        id: "test-edit-file-sess",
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

describe("editFile", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-edit-file-"));
        sessionStore._setSession(makeSession(tempDir), { persist: false });
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    async function editAndRead(name: string, initial: string | Buffer, diffs: { oldContent: string; newContent: string }[]) {
        const filePath = path.join(tempDir, name);
        await fs.writeFile(filePath, initial);
        const res = await editFile(filePath, diffs);
        return { res, after: await fs.readFile(filePath, "utf-8"), filePath };
    }

    it("applies out-of-order length-changing edits via relative path and reports exact stats", async () => {
        const filePath = path.join(tempDir, "sample.txt");
        await fs.writeFile(filePath, "alpha\nbeta\ngamma\n", "utf-8");

        const res = await editFile("sample.txt", [
            { oldContent: "gamma", newContent: "GAMMA\nDELTA" },
            { oldContent: "alpha", newContent: "ALPHA_EXPANDED" },
        ]);

        expect(res).toEqual({
            status: "success",
            content: `Successfully applied 2 edits to ${filePath} (+3 −2 lines; file now 4 lines, 32 bytes)`,
            metadata: {
                filesModified: [filePath],
                editsApplied: 2,
                linesAdded: 3,
                linesRemoved: 2,
                bytesWritten: 32,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("ALPHA_EXPANDED\nbeta\nGAMMA\nDELTA\n");
    });

    it("formats singular, zero-line deletion, pure insertion, and UTF-8 byte stats", async () => {
        const filePath = path.join(tempDir, "stats.txt");
        await fs.writeFile(filePath, "ab", "utf-8");

        // Singular edit, line, and byte
        const singularRes = await editFile(filePath, [{ oldContent: "ab", newContent: "x" }]);
        expect(singularRes).toEqual({
            status: "success",
            content: `Successfully applied 1 edit to ${filePath} (+1 −1 lines; file now 1 line, 1 byte)`,
            metadata: {
                filesModified: [filePath],
                editsApplied: 1,
                linesAdded: 1,
                linesRemoved: 1,
                bytesWritten: 1,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("x");

        // Pure insertion (+1 −0)
        await fs.writeFile(filePath, "alpha\n", "utf-8");
        const insertRes = await editFile(filePath, [{ oldContent: "alpha\n", newContent: "alpha\ninserted\n" }]);
        expect(insertRes).toEqual({
            status: "success",
            content: `Successfully applied 1 edit to ${filePath} (+1 −0 lines; file now 2 lines, 15 bytes)`,
            metadata: {
                filesModified: [filePath],
                editsApplied: 1,
                linesAdded: 1,
                linesRemoved: 0,
                bytesWritten: 15,
            },
        });

        // Deletion to empty file (0 lines, 0 bytes)
        const deleteRes = await editFile(filePath, [{ oldContent: "alpha\ninserted\n", newContent: "" }]);
        expect(deleteRes).toEqual({
            status: "success",
            content: `Successfully applied 1 edit to ${filePath} (+0 −2 lines; file now 0 lines, 0 bytes)`,
            metadata: {
                filesModified: [filePath],
                editsApplied: 1,
                linesAdded: 0,
                linesRemoved: 2,
                bytesWritten: 0,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("");

        // Multi-byte UTF-8 uses byte length (11 bytes) rather than UTF-16 string length (8)
        await fs.writeFile(filePath, "hi", "utf-8");
        const utf8Res = await editFile(filePath, [{ oldContent: "hi", newContent: "héllo 🎉" }]);
        expect(utf8Res).toEqual({
            status: "success",
            content: `Successfully applied 1 edit to ${filePath} (+1 −1 lines; file now 1 line, 11 bytes)`,
            metadata: {
                filesModified: [filePath],
                editsApplied: 1,
                linesAdded: 1,
                linesRemoved: 1,
                bytesWritten: 11,
            },
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("héllo 🎉");
    });

    it("validates filePath and diff items before modifying the file", async () => {
        const filePath = path.join(tempDir, "valid.txt");
        await fs.writeFile(filePath, "keep\n", "utf-8");

        const cases: Array<[string, any, string]> = [
            ["", [{ oldContent: "keep", newContent: "x" }], "filePath is required"],
            [filePath, [], "diff must be a non-empty array"],
            [filePath, [null], "diff[0] is not a valid replacement object"],
            [filePath, [{ oldContent: 123, newContent: "x" }], "diff[0] must have string 'oldContent' and 'newContent'"],
            [filePath, [{ oldContent: "", newContent: "x" }], "diff[0].oldContent cannot be empty"],
        ];

        for (const [target, diff, expectedError] of cases) {
            const res = await editFile(target, diff);
            expect(res.status).toBe("error");
            expect(res.content).toContain(expectedError);
            expect(res.metadata).toBeUndefined();
        }
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("keep\n");
    });

    it("fails atomically when a later diff is missing and truncates long previews", async () => {
        const filePath = path.join(tempDir, "atomic.txt");
        await fs.writeFile(filePath, "alpha\nbeta\n", "utf-8");
        const longMissing = "m".repeat(90);

        const res = await editFile(filePath, [
            { oldContent: "alpha", newContent: "ALPHA" },
            { oldContent: longMissing, newContent: "nope" },
        ]);

        expect(res).toEqual({
            status: "error",
            content: `Error: Diff not found in file (diff item 2). Ensure the content matches exactly:\n${"m".repeat(80)}...`,
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("alpha\nbeta\n");
    });

    it("rejects overlapping diffs atomically while allowing adjacent non-overlapping edits", async () => {
        const filePath = path.join(tempDir, "overlap.txt");
        await fs.writeFile(filePath, "alpha\nbeta\ngamma\n", "utf-8");

        const overlapRes = await editFile(filePath, [
            { oldContent: "alpha\nbeta", newContent: "A" },
            { oldContent: "beta\ngamma", newContent: "B" },
        ]);
        expect(overlapRes).toEqual({
            status: "error",
            content: "Error: Diff item 1 and diff item 2 overlap in the file.",
        });
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("alpha\nbeta\ngamma\n");

        await fs.writeFile(filePath, "alphabeta", "utf-8");
        const adjacentRes = await editFile(filePath, [
            { oldContent: "alpha", newContent: "A" },
            { oldContent: "beta", newContent: "B" },
        ]);
        expect(adjacentRes.status).toBe("success");
        await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("AB");
    });

    it("reports exact multi-match line numbers and deduplicates same-line hits", async () => {
        const multiPath = path.join(tempDir, "dupes.txt");
        const multiContent = "target\nkeep\ntarget\nother\ntarget\n";
        await fs.writeFile(multiPath, multiContent, "utf-8");

        const multiRes = await editFile(multiPath, [{ oldContent: "target", newContent: "updated" }]);
        expect(multiRes.status).toBe("error");
        expect(multiRes.content).toContain("Found 3 occurrences of oldContent in file (diff item 1) at lines 1, 3, 5.");
        expect(multiRes.metadata).toBeUndefined();
        await expect(fs.readFile(multiPath, "utf-8")).resolves.toBe(multiContent);

        const sameLinePath = path.join(tempDir, "same-line.txt");
        const sameLineContent = "first\nfoo and foo\nlast\n";
        await fs.writeFile(sameLinePath, sameLineContent, "utf-8");

        const sameLineRes = await editFile(sameLinePath, [{ oldContent: "foo", newContent: "bar" }]);
        expect(sameLineRes.status).toBe("error");
        expect(sameLineRes.content).toContain("Found 2 occurrences of oldContent in file (diff item 1) at line 2.");
        expect(sameLineRes.metadata).toBeUndefined();
        await expect(fs.readFile(sameLinePath, "utf-8")).resolves.toBe(sameLineContent);
    });

    it("reports line numbers for CRLF-normalized multi-matches", async () => {
        const crlfPath = path.join(tempDir, "crlf-dupes.txt");
        const crlfContent = "one\r\nfoo\r\nbar\r\ntwo\r\nfoo\r\nbar\r\n";
        await fs.writeFile(crlfPath, crlfContent, "utf-8");

        const crlfRes = await editFile(crlfPath, [{ oldContent: "foo\nbar", newContent: "baz" }]);
        expect(crlfRes.status).toBe("error");
        expect(crlfRes.content).toContain("Found 2 occurrences of oldContent in file (diff item 1) at lines 2, 5.");
        expect(crlfRes.metadata).toBeUndefined();
        await expect(fs.readFile(crlfPath, "utf-8")).resolves.toBe(crlfContent);
    });

    it("reports overlapping exact and trailing-whitespace occurrences as ambiguous", async () => {
        const { res, after } = await editAndRead("overlap-exact.txt", "foo\nfoo\nfoo\n", [{ oldContent: "foo\nfoo", newContent: "bar" }]);
        expect(res.status).toBe("error");
        expect(res.content).toContain("Found 2 occurrences of oldContent in file (diff item 1) at lines 1, 2.");
        expect(res.metadata).toBeUndefined();
        expect(after).toBe("foo\nfoo\nfoo\n");

        const fuzzy = await editAndRead("overlap-ws.txt", "foo  \nfoo  \nfoo  \n", [{ oldContent: "foo\nfoo", newContent: "bar" }]);
        expect(fuzzy.res.status).toBe("error");
        expect(fuzzy.res.content).toContain("Found 2 occurrences of oldContent in file (diff item 1) at lines 1, 2.");
        expect(fuzzy.res.metadata).toBeUndefined();
        expect(fuzzy.after).toBe("foo  \nfoo  \nfoo  \n");
    });

    it("caps reported match lines at 20 based on unique lines", async () => {
        const first20 = Array.from({ length: 20 }, (_, i) => i + 1).join(", ");

        const exact20Path = path.join(tempDir, "exact-20.txt");
        await fs.writeFile(exact20Path, Array.from({ length: 20 }, () => "dup").join("\n") + "\n", "utf-8");
        const exact20Res = await editFile(exact20Path, [{ oldContent: "dup", newContent: "new" }]);
        expect(exact20Res.status).toBe("error");
        expect(exact20Res.content).toContain(
            `Found 20 occurrences of oldContent in file (diff item 1) at lines ${first20}.`
        );
        expect(exact20Res.metadata).toBeUndefined();

        const oneOverPath = path.join(tempDir, "over-21.txt");
        await fs.writeFile(oneOverPath, Array.from({ length: 21 }, () => "dup").join("\n") + "\n", "utf-8");
        const oneOverRes = await editFile(oneOverPath, [{ oldContent: "dup", newContent: "new" }]);
        expect(oneOverRes.status).toBe("error");
        expect(oneOverRes.content).toContain(
            `Found 21 occurrences of oldContent in file (diff item 1) at lines ${first20} (+1 more line).`
        );

        // >20 occurrences collapsed onto 2 lines should not trigger the line-count cap
        const densePath = path.join(tempDir, "dense.txt");
        await fs.writeFile(densePath, `${"x ".repeat(15)}\n${"x ".repeat(10)}\n`, "utf-8");
        const denseRes = await editFile(densePath, [{ oldContent: "x", newContent: "y" }]);
        expect(denseRes.status).toBe("error");
        expect(denseRes.content).toContain("Found 25 occurrences of oldContent in file (diff item 1) at lines 1, 2.");
        expect(denseRes.content).not.toContain("more line");
    });

    it("reports many same-line matches in linear time", async () => {
        const filePath = path.join(tempDir, "min.js");
        await fs.writeFile(filePath, "x;".repeat(400_000), "utf-8");
        const start = performance.now();
        const res = await editFile(filePath, [{ oldContent: ";", newContent: "," }]);
        expect(res.content).toContain("Found 400000 occurrences of oldContent in file (diff item 1) at line 1.");
        // The previous implementation took ~3s here.
        expect(performance.now() - start).toBeLessThan(1500);
    });

    describe("trailing-whitespace fallback", () => {
        it("matches trailing whitespace lines and escapes regex metacharacters", async () => {
            const filePath = path.join(tempDir, "ws-regex.txt");
            await fs.writeFile(filePath, "const x = fn(a + b) [0]$   \nfirst(1)  \nsecond[2]\t\nend\n", "utf-8");

            const res = await editFile(filePath, [
                { oldContent: "const x = fn(a + b) [0]$\n", newContent: "const x = 42;\n" },
                { oldContent: "first(1)\nsecond[2]", newContent: "A\nB" },
            ]);

            expect(res.status).toBe("success");
            expect(res.metadata?.editsApplied).toBe(2);
            await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("const x = 42;\nA\nB\nend\n");
        });

        it("does not swallow a space in the middle of the last matched line", async () => {
            const { res, after } = await editAndRead("mid.txt", "line1   \nconst x = 1;\n", [
                { oldContent: "line1\nconst", newContent: "line1\nlet" },
            ]);
            expect(res.status).toBe("success");
            expect(after).toBe("line1\nlet x = 1;\n");
        });

        it("does not let trimmed trailing whitespace match inside a word", async () => {
            const { res, after } = await editAndRead("word.txt", "const foobar = 1;\n", [{ oldContent: "foo ", newContent: "baz " }]);
            expect(res.status).toBe("error");
            expect(res.content).toContain("Diff not found");
            expect(after).toBe("const foobar = 1;\n");
        });

        it.each([
            ["empty file", "", "   "],
            ["blank line vs line ending", "hello\n", "   \n"],
        ])("never fuzzy-matches whitespace-only oldContent (%s)", async (_label, initial, oldContent) => {
            const { res, after } = await editAndRead("blank.txt", initial, [{ oldContent, newContent: "X" }]);
            expect(res.status).toBe("error");
            expect(res.content).toContain("Diff not found");
            expect(after).toBe(initial);
        });

        it("anchors a blank first line to a line boundary", async () => {
            const miss = await editAndRead("glue.txt", "alpha\nbeta\n", [{ oldContent: "   \nbeta", newContent: "gamma" }]);
            expect(miss.res.status).toBe("error");
            expect(miss.after).toBe("alpha\nbeta\n");

            const hit = await editAndRead("glue2.txt", "alpha\n\nbeta\n", [{ oldContent: "   \nbeta", newContent: "gamma" }]);
            expect(hit.res.status).toBe("success");
            expect(hit.after).toBe("alpha\ngamma\n");

            const bomHit = await editAndRead("glue-bom.txt", "\uFEFF   \nbeta\n", [{ oldContent: "    \nbeta", newContent: "gamma" }]);
            expect(bomHit.res.status).toBe("success");
            expect(bomHit.after).toBe("\uFEFFgamma\n");

            const midBomMiss = await editAndRead("glue-mid-bom.txt", "alpha\uFEFF   \nbeta\n", [{ oldContent: "    \nbeta", newContent: "gamma" }]);
            expect(midBomMiss.res.status).toBe("error");
            expect(midBomMiss.after).toBe("alpha\uFEFF   \nbeta\n");
        });

        it("only treats spaces and tabs as trailing whitespace", async () => {
            const { res, after } = await editAndRead("nbsp.txt", "hello\n", [{ oldContent: "hello\u00A0", newContent: "world" }]);
            expect(res.status).toBe("error");
            expect(after).toBe("hello\n");
        });

        it("does not match a non-existent trailing whitespace-only line at EOF", async () => {
            const lfMiss = await editAndRead("eof-lf.txt", "a\n", [{ oldContent: "a\n   ", newContent: "b" }]);
            expect(lfMiss.res.status).toBe("error");
            expect(lfMiss.after).toBe("a\n");

            const blankLineHit = await editAndRead("eof-blank.txt", "a\n\nb\n", [{ oldContent: "a\n   ", newContent: "X" }]);
            expect(blankLineHit.res.status).toBe("success");
            expect(blankLineHit.after).toBe("X\nb\n");

            const eofSpacesHit = await editAndRead("eof-spaces.txt", "a\n  ", [{ oldContent: "a\n   ", newContent: "X" }]);
            expect(eofSpacesHit.res.status).toBe("success");
            expect(eofSpacesHit.after).toBe("X");

            const indentPrefixHit = await editAndRead("eof-indent.txt", "a  \n   x\n", [{ oldContent: "a\n   ", newContent: "X\n" }]);
            expect(indentPrefixHit.res.status).toBe("success");
            expect(indentPrefixHit.after).toBe("X\nx\n");
        });

        it("matches oldContent starting with a bare newline during trailing-whitespace fallback", async () => {
            const lf = await editAndRead("lead-nl-lf.txt", "alpha\nbeta   \ngamma\n", [
                { oldContent: "\nbeta\ngamma", newContent: "\nBETA\nGAMMA" },
            ]);
            expect(lf.res.status).toBe("success");
            expect(lf.after).toBe("alpha\nBETA\nGAMMA\n");

            const crlf = await editAndRead("lead-nl-crlf.txt", "alpha\r\nbeta   \r\ngamma\r\n", [
                { oldContent: "\nbeta\ngamma", newContent: "\nBETA\nGAMMA" },
            ]);
            expect(crlf.res.status).toBe("success");
            expect(crlf.after).toBe("alpha\r\nBETA\r\nGAMMA\r\n");
        });
    });

    describe("line endings", () => {
        it("matches LF oldContent in a CRLF file and preserves CRLF line endings with exact stats", async () => {
            const crlfPath = path.join(tempDir, "crlf.txt");
            await fs.writeFile(crlfPath, "one\r\nfoo\r\nbar\r\ntwo\r\n", "utf-8");

            const crlfRes = await editFile(crlfPath, [{ oldContent: "foo\nbar", newContent: "baz\nqux" }]);
            expect(crlfRes.status).toBe("success");
            expect(crlfRes.metadata).toEqual({
                filesModified: [crlfPath],
                editsApplied: 1,
                linesAdded: 2,
                linesRemoved: 2,
                bytesWritten: 20,
            });
            await expect(fs.readFile(crlfPath, "utf-8")).resolves.toBe("one\r\nbaz\r\nqux\r\ntwo\r\n");
        });

        it("matches CRLF oldContent in an LF region of a mixed-EOL file before falling back to whitespace trimming", async () => {
            const { res, after } = await editAndRead("mixed-stage2.txt", "header\r\nfoo\nbar\n\nfoo   \nbar\n", [
                { oldContent: "foo\r\nbar", newContent: "baz\r\nqux" },
            ]);
            expect(res.status).toBe("success");
            expect(after).toBe("header\r\nbaz\nqux\n\nfoo   \nbar\n");
        });

        it("normalizes CRLF/LF mismatches on exact content edits instead of creating mixed EOLs", async () => {
            const singleLf = await editAndRead("single-lf.txt", "one\nfoo\ntwo\n", [
                { oldContent: "foo", newContent: "baz\r\nqux" },
            ]);
            expect(singleLf.res.status).toBe("success");
            expect(singleLf.after).toBe("one\nbaz\nqux\ntwo\n");

            const exactCrlf = await editAndRead("exact-crlf.txt", "one\r\nfoo\r\nbar\r\ntwo\r\n", [
                { oldContent: "foo\r\nbar", newContent: "baz\nqux" },
            ]);
            expect(exactCrlf.res.status).toBe("success");
            expect(exactCrlf.after).toBe("one\r\nbaz\r\nqux\r\ntwo\r\n");
        });

        it("honors explicit CRLF <-> LF conversions", async () => {
            const crlfToLf = await editAndRead("fix-lf.txt", "line1\r\nline2\n", [{ oldContent: "line1\r\n", newContent: "line1\n" }]);
            expect(crlfToLf.res.status).toBe("success");
            expect(crlfToLf.after).toBe("line1\nline2\n");

            const lfToCrlf = await editAndRead("fix-crlf.txt", "line1\nline2\n", [{ oldContent: "line1\n", newContent: "line1\r\n" }]);
            expect(lfToCrlf.res.status).toBe("success");
            expect(lfToCrlf.after).toBe("line1\r\nline2\n");
        });

        it("never splits a CRLF pair", async () => {
            const lfNew = await editAndRead("split.txt", "a\r\nb\r\n", [{ oldContent: "\nb", newContent: "\nc" }]);
            expect(lfNew.after).toBe("a\r\nc\r\n");

            const inlineCrlf = await editAndRead("split-inline.txt", "a\r\nb\r\n", [{ oldContent: "\nb", newContent: "x\r\ny" }]);
            expect(inlineCrlf.after).toBe("ax\r\ny\r\n");
        });
    });

    it("refuses to edit files that are not valid UTF-8", async () => {
        const bytes = Buffer.from([0x61, 0xff, 0x62, 0x0a]);
        const filePath = path.join(tempDir, "latin1.txt");
        await fs.writeFile(filePath, bytes);
        const res = await editFile(filePath, [{ oldContent: "a", newContent: "x" }]);
        expect(res.status).toBe("error");
        expect(res.content).toContain("not valid UTF-8");
        expect(Buffer.compare(await fs.readFile(filePath), bytes)).toBe(0);
    });

    it("preserves a UTF-8 BOM", async () => {
        const { after } = await editAndRead("bom.txt", "\uFEFFhello\n", [{ oldContent: "hello", newContent: "bye" }]);
        expect(after).toBe("\uFEFFbye\n");
    });

    it("returns error ToolResult for ENOENT and EISDIR", async () => {
        const missingPath = path.join(tempDir, "does-not-exist.txt");
        const enoentRes = await editFile(missingPath, [{ oldContent: "a", newContent: "b" }]);
        expect(enoentRes).toEqual({
            status: "error",
            content: `Error: File not found: ${missingPath}`,
        });

        const dirPath = path.join(tempDir, "subdir");
        await fs.mkdir(dirPath);
        const eisdirRes = await editFile(dirPath, [{ oldContent: "a", newContent: "b" }]);
        expect(eisdirRes).toEqual({
            status: "error",
            content: `Error: Path is a directory, not a file: ${dirPath}`,
        });
    });

    it.skipIf(skipPermissionTests)("returns error ToolResult for EACCES on read-only files", async () => {
        const roPath = path.join(tempDir, "readonly.txt");
        await fs.writeFile(roPath, "secret\n", "utf-8");
        await fs.chmod(roPath, 0o444);

        try {
            const res = await editFile(roPath, [{ oldContent: "secret", newContent: "public" }]);
            expect(res).toEqual({
                status: "error",
                content: `Error: Permission denied: ${roPath}`,
            });
            await expect(fs.readFile(roPath, "utf-8")).resolves.toBe("secret\n");
        } finally {
            await fs.chmod(roPath, 0o644);
        }
    });

    describe("editFileTool", () => {
        it("accepts array, JSON-string array, and single-object diff inputs", async () => {
            const filePath = path.join(tempDir, "tool-inputs.txt");
            await fs.writeFile(filePath, "one two three four\n", "utf-8");

            const arrayRes = await editFileTool.handler(
                { filePath, diff: [{ oldContent: "one", newContent: "ONE" }] },
                {}
            );
            expect(arrayRes.status).toBe("success");
            expect(arrayRes.metadata?.editsApplied).toBe(1);

            const jsonArrayRes = await editFileTool.handler(
                { filePath, diff: JSON.stringify([{ oldContent: "two", newContent: "TWO" }]) },
                {}
            );
            expect(jsonArrayRes.status).toBe("success");
            expect(jsonArrayRes.metadata?.editsApplied).toBe(1);

            const directObjRes = await editFileTool.handler(
                { filePath, diff: { oldContent: "three", newContent: "THREE" } },
                {}
            );
            expect(directObjRes.status).toBe("success");
            expect(directObjRes.metadata?.editsApplied).toBe(1);

            const jsonObjRes = await editFileTool.handler(
                { filePath, diff: JSON.stringify({ oldContent: "four", newContent: "FOUR" }) },
                {}
            );
            expect(jsonObjRes.status).toBe("success");
            expect(jsonObjRes.metadata?.editsApplied).toBe(1);

            await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("ONE TWO THREE FOUR\n");
        });

        it("returns error results for malformed JSON, primitive/null JSON, and invalid shapes", async () => {
            const filePath = path.join(tempDir, "invalid.txt");
            await fs.writeFile(filePath, "content\n", "utf-8");

            const badJson = await editFileTool.handler({ filePath, diff: "{not json" }, {});
            expect(badJson.status).toBe("error");
            expect(badJson.content).toContain("Could not parse diff JSON string");
            expect(badJson.metadata).toBeUndefined();

            for (const invalidDiff of ["null", "123", { foo: "bar" }]) {
                const res = await editFileTool.handler({ filePath, diff: invalidDiff }, {});
                expect(res.status).toBe("error");
                expect(res.content).toContain("diff must be an array of replacements");
                expect(res.metadata).toBeUndefined();
            }

            await expect(fs.readFile(filePath, "utf-8")).resolves.toBe("content\n");
        });

        it("enforces required fields in editFileTool.guard", async () => {
            const filePath = path.join(tempDir, "guarded.txt");

            expect(await editFileTool.guard!({ diff: [{ oldContent: "a", newContent: "b" }] }, {})).toEqual({
                action: "deny",
                reason: "filePath is required",
            });
            expect(await editFileTool.guard!({ filePath }, {})).toEqual({
                action: "deny",
                reason: "diff is required",
            });
            expect(
                await editFileTool.guard!({ filePath, diff: [{ oldContent: "a", newContent: "b" }] }, {})
            ).toEqual({ action: "allow" });
        });
    });
});
