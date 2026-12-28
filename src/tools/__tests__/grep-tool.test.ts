import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { grep, grepTool } from "../grep-tool.js";
import { readFile } from "../file-tools/read-file.js";
import { ToolRegistry } from "../registry.js";
import { sessionStore } from "../../state/sessionStore.js";
import type { Session } from "../../state/sessions.js";

function makeSession(rootPath: string): Session {
    return {
        id: "test-grep-tool-sess",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 128000,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: "plan",
        rootPath,
        settings: {},
    };
}

describe("grep", () => {
    let tempDir: string;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-grep-"));
        sessionStore._setSession(makeSession(tempDir), { persist: false });
        await fs.writeFile(path.join(tempDir, "sample.txt"), "hello world\n", "utf-8");
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    it("formats no-match messages with resolved target and active scope flags", async () => {
        const filePath = path.join(tempDir, "sample.txt");
        const cases: Array<[string, boolean | undefined, boolean | undefined, string]> = [
            [".", undefined, undefined, `${tempDir} (recursive)`],
            [".", false, undefined, `${tempDir} (non-recursive)`],
            [".", true, true, `${tempDir} (recursive, case-insensitive)`],
            ["sample.txt", undefined, undefined, filePath],
        ];

        for (const [target, recursive, caseInsensitive, expectedTarget] of cases) {
            const res = await grep("missing-pattern", target, recursive, caseInsensitive);
            expect(res).toEqual({
                content: `No matches found for pattern "missing-pattern" in ${expectedTarget}`,
                status: "success",
                metadata: {
                    matchCount: 0,
                    filesMatched: 0,
                    matchesTruncated: false,
                },
            });
        }
    });

    it("returns structured error ToolResults for invalid input or missing paths", async () => {
        const missingPattern = await grep("", ".");
        expect(missingPattern.status).toBe("error");
        expect(missingPattern.content).toContain("Pattern is required");

        const invalidRegex = await grep("[unclosed", ".");
        expect(invalidRegex.status).toBe("error");
        expect(invalidRegex.content).toContain("Invalid regex pattern");

        const missingPath = await grep("hello", "does-not-exist.txt");
        expect(missingPath.status).toBe("error");
        expect(missingPath.content).toContain("Path not found");
    });

    it("groups matches by absolute file path in sorted order with summary header and metadata", async () => {
        const aPath = path.join(tempDir, "a.txt");
        const zPath = path.join(tempDir, "z.txt");
        await fs.writeFile(zPath, "hello zebra\n", "utf-8");
        await fs.writeFile(aPath, "hello alpha\nskip\nhello again\n", "utf-8");

        const matchRes = await grepTool.handler({ pattern: "hello" }, {});
        expect(matchRes).toEqual({
            status: "success",
            content: [
                "Found 4 matches across 3 files:",
                "",
                aPath,
                "  1: hello alpha",
                "  3: hello again",
                "",
                path.join(tempDir, "sample.txt"),
                "  1: hello world",
                "",
                zPath,
                "  1: hello zebra",
            ].join("\n"),
            metadata: {
                matchCount: 4,
                filesMatched: 3,
                matchesTruncated: false,
            },
        });
    });

    it("caps directory-walk matches at 20 per file so noisy files do not starve other files", async () => {
        const noisyPath = path.join(tempDir, "a-noisy.txt");
        const otherPath = path.join(tempDir, "z-other.txt");
        await fs.writeFile(
            noisyPath,
            Array.from({ length: 35 }, (_, i) => `HIT line ${i + 1}`).join("\n") + "\n",
            "utf-8"
        );
        await fs.writeFile(otherPath, "HIT in other file\n", "utf-8");

        const dirRes = await grep("HIT", ".");
        expect(dirRes.status).toBe("success");
        expect(dirRes.metadata).toEqual({
            matchCount: 21,
            filesMatched: 2,
            matchesTruncated: true,
        });
        expect(dirRes.content).toContain("Found 21 matches across 2 files:");
        expect(dirRes.content).toContain("  20: HIT line 20");
        expect(dirRes.content).not.toContain("  21: HIT line 21");
        expect(dirRes.content).toContain("  ... (more matches in this file; grep this file directly to see more)");
        expect(dirRes.content).toContain(`${otherPath}\n  1: HIT in other file`);
        expect(dirRes.content).not.toContain("showing first 100 matches");

        // Grepping the noisy file directly bypasses the 20-per-file cap and returns all 35 matches
        const fileRes = await grep("HIT", "a-noisy.txt");
        expect(fileRes.status).toBe("success");
        expect(fileRes.metadata).toEqual({
            matchCount: 35,
            filesMatched: 1,
            matchesTruncated: false,
        });
        expect(fileRes.content).toContain("Found 35 matches in 1 file:");
        expect(fileRes.content).toContain("  35: HIT line 35");
        expect(fileRes.content).not.toContain("more matches in this file");
    });

    it("does not mark exactly 100 matches as truncated when no 101st match exists", async () => {
        const exactPath = path.join(tempDir, "exact100.txt");
        await fs.writeFile(
            exactPath,
            Array.from({ length: 100 }, (_, i) => `EXACT_${i + 1}`).join("\n") + "\n",
            "utf-8"
        );

        const res = await grep("EXACT_", "exact100.txt");
        expect(res.status).toBe("success");
        expect(res.metadata).toEqual({
            matchCount: 100,
            filesMatched: 1,
            matchesTruncated: false,
        });
        expect(res.content).toContain("Found 100 matches in 1 file:");
        expect(res.content).not.toContain("truncated");
    });

    it("stops directory walks at 100 total matches across files with a narrowing hint", async () => {
        const block = Array.from({ length: 20 }, (_, i) => `DIRHIT_${i + 1}`).join("\n") + "\n";
        for (let f = 1; f <= 6; f++) {
            await fs.writeFile(path.join(tempDir, `file-${f}.txt`), block, "utf-8");
        }

        const res = await grep("DIRHIT_", ".");
        expect(res.status).toBe("success");
        expect(res.metadata).toEqual({
            matchCount: 100,
            filesMatched: 5,
            matchesTruncated: true,
        });
        expect(res.content).toContain("Found 100 matches across 5 files:");
        expect(res.content).toContain("... (truncated – showing first 100 matches; narrow the pattern or target a subdirectory)");
        expect(res.content).toContain(path.join(tempDir, "file-5.txt"));
        expect(res.content).not.toContain(path.join(tempDir, "file-6.txt"));
    });

    it("reads medium files (>8KB, <=1MB) completely across the binary probe boundary", async () => {
        const mediumPath = path.join(tempDir, "medium.txt");
        const padding = `${"a".repeat(99)}\n`.repeat(150); // ~15KB
        await fs.writeFile(mediumPath, `START_NEEDLE\n${padding}END_NEEDLE\n`, "utf-8");

        const res = await grep("START_NEEDLE|END_NEEDLE", "medium.txt");
        expect(res.status).toBe("success");
        expect(res.content).toBe(
            [
                "Found 2 matches in 1 file:",
                "",
                mediumPath,
                "  1: START_NEEDLE",
                "  152: END_NEEDLE",
            ].join("\n")
        );
    });

    it("stops streaming large files once the 100-match limit is reached", async () => {
        const largePath = path.join(tempDir, "many-matches.log");
        const line = `MATCH_LINE ${"z".repeat(90)}\n`; // ~102 bytes
        await fs.writeFile(largePath, line.repeat(12_000), "utf-8"); // ~1.2MB

        const res = await grep("MATCH_LINE", "many-matches.log");
        expect(res.status).toBe("success");
        expect(res.metadata).toEqual({
            matchCount: 100,
            filesMatched: 1,
            matchesTruncated: true,
        });
        expect(res.content).toContain("Found 100 matches in 1 file:");
        expect(res.content).toContain("... (truncated – showing first 100 matches)");
        const matchLines = res.content.split("\n").filter(l => /^  \d+: MATCH_LINE/.test(l));
        expect(matchLines).toHaveLength(100);
        expect(matchLines[0]).toContain("  1: MATCH_LINE");
        expect(matchLines[99]).toContain("  100: MATCH_LINE");
    });

    it("reports binary files explicitly when targeted directly and skips them in directory walks", async () => {
        const binPath = path.join(tempDir, "data.bin");
        await fs.writeFile(binPath, Buffer.from([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x01, 0x02]));

        const singleRes = await grep("hello", "data.bin");
        expect(singleRes).toEqual({
            content: `Skipped binary file: ${binPath}`,
            status: "success",
            metadata: {
                matchCount: 0,
                filesMatched: 0,
                matchesTruncated: false,
                skippedBinary: true,
            },
        });

        const dirRes = await grep("hello", ".");
        expect(dirRes.status).toBe("success");
        expect(dirRes.content).toContain(`${path.join(tempDir, "sample.txt")}\n  1: hello world`);
        expect(dirRes.content).not.toContain("data.bin");
    });

    it("skips files over 25MB during directory walks and notes them on both zero-match and matched results", async () => {
        const hugePath = path.join(tempDir, "huge.txt");
        const handle = await fs.open(hugePath, "w");
        try {
            await handle.truncate(26 * 1024 * 1024);
        } finally {
            await handle.close();
        }

        const noMatchRes = await grep("missing-pattern", ".");
        expect(noMatchRes).toEqual({
            content: `No matches found for pattern "missing-pattern" in ${tempDir} (recursive) (1 file > 25MB skipped)`,
            status: "success",
            metadata: {
                matchCount: 0,
                filesMatched: 0,
                matchesTruncated: false,
                skippedTooLarge: 1,
            },
        });

        const matchRes = await grep("hello", ".");
        expect(matchRes.status).toBe("success");
        expect(matchRes.content).toContain("Found 1 match in 1 file (1 file > 25MB skipped):");
        expect(matchRes.metadata).toEqual({
            matchCount: 1,
            filesMatched: 1,
            matchesTruncated: false,
            skippedTooLarge: 1,
        });
    });

    it("truncates long lines around the match without splitting UTF-16 surrogate pairs", async () => {
        const emojiPath = path.join(tempDir, "long-lines.txt");
        // Index 499..500 is 🎉 so the 500-code-unit prefix cut lands inside the pair
        const leadingEmoji = `NEEDLE${"a".repeat(493)}🎉${"b".repeat(50)}`;
        // safeIndex=1001, matchLen=10 -> lead=245 -> start=756 (low surrogate), end=1256 (after high surrogate)
        const centeredEmoji = `a${"🎉".repeat(500)}TARGET_TOK${"🎉".repeat(500)}`;
        await fs.writeFile(emojiPath, `${leadingEmoji}\n${centeredEmoji}\n`, "utf-8");

        const leadingRes = await grep("NEEDLE", "long-lines.txt");
        expect(leadingRes.status).toBe("success");
        const leadingLine = leadingRes.content.split("\n").find(l => l.startsWith("  1: "))!;
        expect(leadingLine.isWellFormed()).toBe(true);
        expect(leadingLine.startsWith("  1: NEEDLE")).toBe(true);
        expect(leadingLine.endsWith("aaa...")).toBe(true);
        expect(leadingLine.slice("  1: ".length).length).toBeLessThanOrEqual(503);

        const centeredRes = await grep("TARGET_TOK", "long-lines.txt");
        expect(centeredRes.status).toBe("success");
        const centeredLine = centeredRes.content.split("\n").find(l => l.startsWith("  2: "))!;
        expect(centeredLine.isWellFormed()).toBe(true);
        expect(centeredLine).toContain("TARGET_TOK");
        expect(centeredLine.startsWith("  2: ...")).toBe(true);
        expect(centeredLine.endsWith("...")).toBe(true);
        expect(centeredLine.slice("  2: ".length).length).toBeLessThanOrEqual(506);
    });

    it("streams >1MB files in single-file and directory walks with read_file line-number parity", async () => {
        const bigPath = path.join(tempDir, "streaming-parity.log");
        // Place a multi-byte UTF-8 char across the 64KB chunk boundary (8KB probe + 64KB = 73728 bytes)
        const headerLines = "prog1\rprog2\rprog3\ndouble\r\r\nsep\u2028here\npara\u2029here\n";
        const fillerUnit = `${"x".repeat(99)}\n`; // 100 bytes per line
        const prefixBlock = headerLines + fillerUnit.repeat(735);
        const padToBoundary = "p".repeat(Math.max(0, 73_727 - Buffer.byteLength(prefixBlock, "utf8")));
        const chunkBoundaryLine = `${padToBoundary}€_BOUNDARY_MATCH\r\n`;
        const restBlock = fillerUnit.repeat(10_500); // push total size comfortably past 1MB
        const finalLine = "FINAL_NO_NEWLINE";

        await fs.writeFile(
            bigPath,
            `${prefixBlock}${chunkBoundaryLine}${restBlock}${finalLine}`,
            "utf-8"
        );

        const boundaryRes = await grep("€_BOUNDARY_MATCH", "streaming-parity.log");
        expect(boundaryRes.status).toBe("success");
        expect(boundaryRes.content).toBe(
            [
                "Found 1 match in 1 file:",
                "",
                bigPath,
                `  740: ${padToBoundary}€_BOUNDARY_MATCH`,
            ].join("\n")
        );

        // Directory walk also streams >1MB files instead of skipping them
        const finalDirRes = await grep("FINAL_NO_NEWLINE", ".");
        expect(finalDirRes.status).toBe("success");
        expect(finalDirRes.content).toBe(
            [
                "Found 1 match in 1 file:",
                "",
                bigPath,
                "  11241: FINAL_NO_NEWLINE",
            ].join("\n")
        );

        const readCheck = await readFile("streaming-parity.log", 11241, 11241);
        expect(readCheck.status).toBe("success");
        expect(readCheck.content).toContain("11241: FINAL_NO_NEWLINE");
    });

    it("preserves ANSI sequences and bare CR lines through ToolRegistry.dispatch without writing spill files", async () => {
        const registry = new ToolRegistry();
        registry.register(grepTool);

        const logPath = path.join(tempDir, "raw.log");
        await fs.writeFile(logPath, "needle\roverwrite\n\x1b[31mneedle_ansi\x1b[0m\n", "utf-8");

        const res = await registry.dispatch(
            "grep",
            { pattern: "needle", directory: "raw.log" },
            {}
        );
        expect(res.status).toBe("success");
        expect(res.content).toContain("  1: needle\roverwrite");
        expect(res.content).toContain("  2: \x1b[31mneedle_ansi\x1b[0m");

        // Oversized output (>30KB) should truncate without spilling to disk
        const longPath = path.join(tempDir, "long100.txt");
        const longLines =
            Array.from({ length: 105 }, (_, i) => `LONGHIT_${i + 1}_${"z".repeat(480)}`).join("\n") + "\n";
        await fs.writeFile(longPath, longLines, "utf-8");

        const truncatedRes = await registry.dispatch(
            "grep",
            { pattern: "LONGHIT_", directory: "long100.txt" },
            { sessionId: "test-grep-tool-sess" }
        );
        expect(truncatedRes.status).toBe("success");
        expect(truncatedRes.metadata?.truncated).toBe(true);
        expect(truncatedRes.metadata?.spillPath).toBeUndefined();
    });

    it("supports caseInsensitive matching, recursive: false, and skips EXCLUDED_DIRS", async () => {
        const nestedDir = path.join(tempDir, "sub");
        const excludedDir = path.join(tempDir, "node_modules", "pkg");
        const gitDir = path.join(tempDir, ".git");
        await fs.mkdir(nestedDir, { recursive: true });
        await fs.mkdir(excludedDir, { recursive: true });
        await fs.mkdir(gitDir, { recursive: true });

        await fs.writeFile(path.join(nestedDir, "nested.txt"), "HELLO nested\n", "utf-8");
        await fs.writeFile(path.join(excludedDir, "index.js"), "hello excluded\n", "utf-8");
        await fs.writeFile(path.join(gitDir, "config"), "hello git\n", "utf-8");

        const caseSensitive = await grep("HELLO", ".", true, false);
        expect(caseSensitive.content).toContain(path.join(nestedDir, "nested.txt"));
        expect(caseSensitive.content).not.toContain("sample.txt");

        const caseInsensitive = await grep("HELLO", ".", true, true);
        expect(caseInsensitive.content).toContain(path.join(tempDir, "sample.txt"));
        expect(caseInsensitive.content).toContain(path.join(nestedDir, "nested.txt"));
        expect(caseInsensitive.content).not.toContain("node_modules");
        expect(caseInsensitive.content).not.toContain(".git");

        const nonRecursive = await grep("HELLO", ".", false, true);
        expect(nonRecursive.content).toContain(path.join(tempDir, "sample.txt"));
        expect(nonRecursive.content).not.toContain("nested.txt");
    });
});
