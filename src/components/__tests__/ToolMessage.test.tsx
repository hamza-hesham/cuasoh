import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import os from "os";
import { ToolMessage } from "../message.js";
import { formatToolResultSummary, type CompactToolSummaryInput } from "../toolSummary.js";
import type { Task } from "../../helpers/types.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

async function renderTool(element: React.ReactElement, width = 100) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: 24 });
    let lastFrame = "";
    stdout.on("data", (chunk) => {
        const str = chunk.toString();
        if (str.trim().length > 0) lastFrame = str;
    });
    const instance = render(element, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .map((line) => line.replace(/\s+$/, ""))
        .filter((line) => line.trim().length > 0);
}

describe("formatToolResultSummary", () => {
    const cases: Array<[string, CompactToolSummaryInput, string]> = [
        ["read_file full", { toolName: "read_file", status: "success", content: "file: /abs/app.ts | lines: 1-239 of 239\n1: x" }, "239 lines"],
        ["read_file partial", { toolName: "read_file", status: "success", content: "file: /abs/app.ts | lines: 10-20 of 239\n10: x" }, "11 lines of 239"],
        ["read_file empty", { toolName: "read_file", status: "success", content: "file: /abs/empty.ts | lines: 0-0 of 0" }, "empty"],
        ["read_file image", { toolName: "read_file", status: "success", content: "image", meta: { isImage: true, imageWidth: 800, imageHeight: 600 } }, "image 800×600"],
        ["list_directory", { toolName: "list_directory", status: "success", content: "a.ts\nb.ts\nsub/" }, "3 items"],
        ["list_directory truncated", { toolName: "list_directory", status: "success", content: "a.ts\n\nListing truncated.", truncated: true }, ""],
        ["grep matches", { toolName: "grep", status: "success", content: "m", meta: { matchCount: 18, filesMatched: 4, matchesTruncated: false } }, "18 matches · 4 files"],
        ["grep empty", { toolName: "grep", status: "success", content: "No matches found", meta: { matchCount: 0, filesMatched: 0 } }, "no matches"],
        ["edit_file single", { toolName: "edit_file", status: "success", content: "ok", meta: { editsApplied: 1 } }, ""],
        ["edit_file multi", { toolName: "edit_file", status: "success", content: "ok", meta: { editsApplied: 3 } }, "3 edits"],
        ["write_file", { toolName: "write_file", status: "success", content: "ok", meta: { created: true, linesWritten: 42 } }, "created · 42 lines"],
        ["run_shell exit 0 hidden", { toolName: "run_shell", status: "success", content: "Exit Code: 0\nOutput:\nok", meta: { exitCode: 0 } }, ""],
        ["run_shell exit 2 hidden", { toolName: "run_shell", status: "success", content: "Exit Code: 2\nOutput:\nwarn", meta: { exitCode: 2 } }, ""],
        ["run_shell background", { toolName: "run_shell", status: "success", content: "Command running in background.\nTask ID: bg-123\n" }, "background · bg-123"],
        ["ask_user answered", { toolName: "ask_user", status: "success", content: "ok", meta: { askUser: { cancelled: false, answers: [{}, {}] } } }, "2 answered"],
        ["error omitted", { toolName: "read_file", status: "error", content: "Error: File not found" }, ""],
    ];

    it.each(cases)("%s", (_label, input, expected) => {
        expect(formatToolResultSummary(input)).toBe(expected);
    });
});

describe("ToolMessage layout", () => {
    it("renders detail lines for shell errors (stripping Exit Code) and truncation spill paths", async () => {
        const shellErr = await renderTool(
            <ToolMessage
                toolName="run_shell"
                args={{ command: "false", cwd: "/tmp/ignored" }}
                result={{ status: "error", content: "Exit Code: 1\nOutput:\nbash: command failed", meta: { exitCode: 1 } }}
            />,
        );
        expect(shellErr).toEqual(["● run_shell false", "  └ bash: command failed"]);

        const spillPath = `${os.homedir()}/.cuasoh/sessions/s1/spill.txt`;
        const trunc = await renderTool(
            <ToolMessage
                toolName="run_shell"
                args={{ command: "cat big.log" }}
                result={{ status: "success", content: "x".repeat(24_000), truncated: true, originalLength: 120_000, spillPath, meta: { exitCode: 0 } }}
            />,
        );
        expect(trunc).toEqual(["● run_shell cat big.log [truncated 120K → 24K]", "  └ full output: ~/.cuasoh/sessions/s1/spill.txt"]);
    });

    it("keeps arg-bearing summaries intact and truncates argless summaries on narrow terminals", async () => {
        const readLines = await renderTool(
            <ToolMessage
                toolName="read_file"
                args={{ filePath: "src/components/very/deeply/nested/directory/SomeVeryLongComponentName.tsx" }}
                terminalWidth={60}
                result={{ status: "success", content: "file: /abs/x.tsx | lines: 1-239 of 239\n1: x" }}
            />,
            60,
        );
        expect(readLines).toHaveLength(1);
        expect(readLines[0]).toContain("· 239 lines");
        expect(readLines[0]!.length).toBeLessThanOrEqual(60);

        const tasks: Task[] = [
            { id: "1", name: "a", description: "", status: "in-progress", createdAt: "2026-01-01T00:00:00.000Z" },
            { id: "2", name: "b", description: "", status: "pending", createdAt: "2026-01-01T00:00:00.000Z" },
            { id: "3", name: "c", description: "", status: "completed", createdAt: "2026-01-01T00:00:00.000Z" },
            { id: "4", name: "d", description: "", status: "completed", createdAt: "2026-01-01T00:00:00.000Z" },
        ];
        const getTasks = await renderTool(
            <ToolMessage toolName="get_tasks" args={{}} tasks={tasks} terminalWidth={50} result={{ status: "success", content: "{}", hasStructuredTaskResult: true }} />,
            50,
        );
        expect(getTasks).toHaveLength(1);
        expect(getTasks[0]).toMatch(/^● get_tasks · .+…$/);
        expect(getTasks[0]!.length).toBeLessThanOrEqual(50);
    });

    it("does not duplicate batch counts on multi-task update calls", async () => {
        const t1: Task = { id: "t1", name: "Fix header", description: "", status: "completed", createdAt: "2026-01-01T00:00:00.000Z" };
        const batch = [t1, { ...t1, id: "t2", name: "Write tests" }];
        const ok = { status: "success" as const, content: "{}", hasStructuredTaskResult: true };
        expect(await renderTool(<ToolMessage toolName="update_tasks" args={{ tasks: [{ id: "t1" }, { id: "t2" }] }} batch={batch} result={ok} />))
            .toEqual(["● update_tasks 2 tasks"]);
    });
});
