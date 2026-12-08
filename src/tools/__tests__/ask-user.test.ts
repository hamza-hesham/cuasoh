import { describe, expect, it, vi } from "vitest";
import { askUserTool, formatAskUserResult, normalizeAskUserArgs } from "../ask-user.js";
import { toolRegistry } from "../registry.js";
import { setupTools } from "../setup.js";
import { filterTools } from "../subagent/runner.js";
import type { AskUserCallback } from "../types.js";

describe("normalizeAskUserArgs", () => {
    it("rejects missing, empty, or oversized question arrays", () => {
        expect(normalizeAskUserArgs({}).ok).toBe(false);
        expect(normalizeAskUserArgs({ questions: [] }).ok).toBe(false);
        expect(normalizeAskUserArgs({ questions: "not-json" }).ok).toBe(false);
        expect(
            normalizeAskUserArgs({
                questions: [
                    { question: "Q1?" },
                    { question: "Q2?" },
                    { question: "Q3?" },
                    { question: "Q4?" },
                    { question: "Q5?" },
                ],
            }).ok
        ).toBe(false);
    });

    it("rejects invalid question items, bad option counts, and duplicate labels", () => {
        expect(normalizeAskUserArgs({ questions: [{}] }).ok).toBe(false);
        expect(normalizeAskUserArgs({ questions: [{ question: "   " }] }).ok).toBe(false);
        expect(
            normalizeAskUserArgs({
                questions: [{ question: "Pick?", options: [{ label: "Only one" }] }],
            }).ok
        ).toBe(false);
        expect(
            normalizeAskUserArgs({
                questions: [
                    {
                        question: "Too many?",
                        options: ["1", "2", "3", "4", "5", "6", "7"],
                    },
                ],
            }).ok
        ).toBe(false);
        expect(
            normalizeAskUserArgs({
                questions: [
                    {
                        question: "Dupes?",
                        options: [{ label: "Postgres" }, { label: "postgres" }],
                    },
                ],
            }).ok
        ).toBe(false);
    });

    it("normalizes stringified JSON, single-object shorthand, string options, headers, and duplicate IDs", () => {
        const single = normalizeAskUserArgs({
            questions: {
                question: "  Which database?  ",
                options: JSON.stringify(["SQLite", "Postgres"]),
                placeholder: "  Custom DB  ",
            },
        });
        expect(single).toEqual({
            ok: true,
            request: {
                questions: [
                    {
                        id: "q1",
                        header: "Q1",
                        question: "Which database?",
                        options: [{ label: "SQLite" }, { label: "Postgres" }],
                        placeholder: "Custom DB",
                    },
                ],
            },
        });

        const multi = normalizeAskUserArgs({
            questions: JSON.stringify([
                {
                    id: "dup",
                    header: "VeryLongHeaderNameExceedingLimit",
                    question: "First?",
                    multiSelect: true,
                    options: [],
                },
                {
                    id: "dup",
                    question: "Second?",
                    options: [
                        { label: "A", description: "Option A" },
                        { label: "B" },
                    ],
                    multiSelect: true,
                },
            ]),
        });
        expect(multi.ok).toBe(true);
        if (multi.ok) {
            expect(multi.request.questions).toEqual([
                {
                    id: "dup",
                    header: "VeryLongHeaderNameExceed",
                    question: "First?",
                },
                {
                    id: "dup_2",
                    header: "Q2",
                    question: "Second?",
                    options: [
                        { label: "A", description: "Option A" },
                        { label: "B" },
                    ],
                    multiSelect: true,
                },
            ]);
        }
    });
});

describe("askUserTool handler and formatAskUserResult", () => {
    it("denies subagents", async () => {
        const requestUserInput = vi.fn<AskUserCallback>();
        const res = await askUserTool.handler(
            { questions: [{ question: "Which style?" }] },
            { agentId: "sa-1", requestUserInput }
        );
        expect(res.status).toBe("denied");
        expect(res.content).toMatch(/Subagents cannot call ask_user/i);
        expect(requestUserInput).not.toHaveBeenCalled();
    });

    it("errors gracefully in non-interactive mode when requestUserInput is missing", async () => {
        const res = await askUserTool.handler(
            { questions: [{ question: "Which style?" }] },
            { agentId: "main" }
        );
        expect(res.status).toBe("error");
        expect(res.content).toMatch(/non-interactive/i);
    });

    it("formats single, out-of-order, trimmed, and unanswered results cleanly", () => {
        const single = formatAskUserResult(
            {
                questions: [
                    {
                        id: "auth",
                        header: "Auth",
                        question: "Which authentication method should we use?",
                        options: [{ label: "JWT" }, { label: "Session" }],
                    },
                ],
            },
            {
                status: "answered",
                answers: [{ questionId: "auth", selected: ["JWT"] }],
            }
        );
        expect(single.status).toBe("success");
        expect(single.content).toContain("Auth");
        expect(single.content).toContain("Which authentication method should we use?");
        expect(single.content).toContain("JWT");
        expect(single.metadata?.askUser?.cancelled).toBe(false);
        expect(single.metadata?.askUser?.answers).toStrictEqual([
            { questionId: "auth", selected: ["JWT"] },
        ]);

        const multi = formatAskUserResult(
            {
                questions: [
                    {
                        id: "features",
                        header: "Features",
                        question: "Which features?",
                        options: [{ label: "Tests" }, { label: "Docs" }],
                        multiSelect: true,
                    },
                    {
                        id: "notes",
                        header: "Notes",
                        question: "Any notes?",
                    },
                    {
                        id: "skipped",
                        header: "Skipped",
                        question: "Optional constraint?",
                    },
                ],
            },
            {
                status: "answered",
                answers: [
                    { questionId: "notes", selected: [], customText: "  Keep it fast  " },
                    {
                        questionId: "features",
                        selected: [" Tests ", "   "],
                        customText: " Benchmarks ",
                    },
                ],
            }
        );
        expect(multi.status).toBe("success");
        expect(multi.metadata?.askUser?.cancelled).toBe(false);
        expect(multi.metadata?.askUser?.answers).toStrictEqual([
            { questionId: "features", selected: ["Tests"], customText: "Benchmarks" },
            { questionId: "notes", selected: [], customText: "Keep it fast" },
            { questionId: "skipped", selected: [] },
        ]);
        expect("customText" in (multi.metadata?.askUser?.answers[2] ?? {})).toBe(false);
        expect(multi.content).toContain("Tests (Other: Benchmarks)");
        expect(multi.content).toContain("Keep it fast");
        expect(multi.content).toContain("(no answer)");
        expect(multi.content).toMatch(/\[Features\] Which features\?\s+Answer: Tests \(Other: Benchmarks\)/);
        expect(multi.content).toMatch(/\[Notes\] Any notes\?\s+Answer: Keep it fast/);
        expect(multi.content).toMatch(/\[Skipped\] Optional constraint\?\s+Answer: \(no answer\)/);
    });

    it("returns denied on cancellation and pre-aborted or in-flight AbortSignal", async () => {
        const preAborted = new AbortController();
        preAborted.abort();
        const requestUserInput = vi.fn<AskUserCallback>();

        const abortedBefore = await askUserTool.handler(
            { questions: [{ question: "Proceed?" }] },
            { agentId: "main", signal: preAborted.signal, requestUserInput }
        );
        expect(abortedBefore.status).toBe("denied");
        expect(requestUserInput).not.toHaveBeenCalled();

        const cancelledRes = await askUserTool.handler(
            { questions: [{ question: "Proceed?" }] },
            {
                agentId: "main",
                requestUserInput: async () => ({ status: "cancelled" }),
            }
        );
        expect(cancelledRes.status).toBe("denied");
        expect(cancelledRes.content).toMatch(/without answering/i);
        expect(cancelledRes.metadata?.askUser?.cancelled).toBe(true);

        const midAbort = new AbortController();
        const midRes = await askUserTool.handler(
            { questions: [{ question: "Proceed?" }] },
            {
                agentId: "main",
                signal: midAbort.signal,
                requestUserInput: async () => {
                    midAbort.abort();
                    return {
                        status: "answered",
                        answers: [{ questionId: "q1", selected: ["Yes"] }],
                    };
                },
            }
        );
        expect(midRes.status).toBe("denied");
        expect(midRes.metadata?.askUser?.cancelled).toBe(true);
    });

    it("is registered by setupTools and excluded from subagents", () => {
        setupTools();

        expect(toolRegistry.has("ask_user")).toBe(true);

        const defs = toolRegistry.getDefinitions();
        const fullToolNames = filterTools(defs, "full").map((t) => t.function.name);
        expect(fullToolNames).toContain("read_file");
        expect(fullToolNames).not.toContain("ask_user");

        const readOnlyToolNames = filterTools(defs, "read_only").map((t) => t.function.name);
        expect(readOnlyToolNames).toContain("read_file");
        expect(readOnlyToolNames).not.toContain("ask_user");
    });
});
