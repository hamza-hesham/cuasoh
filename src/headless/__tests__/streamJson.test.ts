import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { runHeadlessCli } from "../cli.js";
import { createStreamJsonSerializer, formatStreamJsonResult } from "../streamJson.js";
import type { AgentEvent } from "../../core/agentLoop.js";
import type { AIProvider, ChatChunk, ToolCall } from "../../providers/types.js";
import { sessionStore } from "../../state/sessionStore.js";
import { clearClassifierVerdictCache } from "../../tools/guards/shell-classifier.js";

function makeMockProvider(chunksPerCall: Array<ChatChunk[] | Error>): AIProvider {
    let callIndex = 0;
    return {
        name: "mock-provider",
        displayName: "Mock Provider",
        isConfigured: () => true,
        listModels: async () => [],
        chat: vi.fn((_options) => {
            const entry = chunksPerCall[callIndex++] ?? [];
            return (async function* () {
                if (entry instanceof Error) {
                    throw entry;
                }
                for (const chunk of entry) {
                    yield chunk;
                }
            })();
        }),
    } as unknown as AIProvider;
}

function parseNdjson(raw: string): any[] {
    return raw
        .split("\n")
        .filter(line => line.trim().length > 0)
        .map(line => JSON.parse(line));
}

describe("headless --stream-json compact NDJSON streaming", () => {
    let tempDir: string;

    beforeEach(async () => {
        vi.restoreAllMocks();
        sessionStore._setSession(null);
        clearClassifierVerdictCache();
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "headless-stream-json-test-"));
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        clearClassifierVerdictCache();
        vi.restoreAllMocks();
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    it("emits incremental delta chunks without accumulated message payloads or empty initial chunks", async () => {
        const rawEvents: AgentEvent[] = [];
        let stdoutBuf = "";
        let stderrBuf = "";

        const provider = makeMockProvider([
            [
                { thinking: "Step 1: " },
                { thinking: "analyze." },
                { content: "Hello " },
                { content: "world!" },
                {
                    usage: {
                        prompt_tokens: 100,
                        completion_tokens: 20,
                        total_tokens: 120,
                    },
                    stopReason: "stop",
                },
            ],
        ]);

        const exitCode = await runHeadlessCli(
            ["--stream-json", "--no-system-prompt", "--root", tempDir, "Say hello"],
            {
                stdout: { write: (chunk: string) => { stdoutBuf += chunk; } },
                stderr: { write: (chunk: string) => { stderrBuf += chunk; } },
                runnerOptionsOverrides: {
                    provider,
                    model: "mock-model",
                    onEvent: (ev) => rawEvents.push(ev),
                },
            }
        );

        expect(exitCode).toBe(0);
        expect(stderrBuf).toBe("");

        // Programmatic onEvent still receives full in-memory AgentEvents including message + delta
        const rawChunks = rawEvents.filter(
            (e): e is Extract<AgentEvent, { type: "chunk" }> => e.type === "chunk"
        );
        expect(rawChunks).toHaveLength(5); // 1 initial empty + 4 streamed tokens
        expect(rawChunks[0]!.delta).toBeUndefined();
        expect(rawChunks[4]!.message.content).toBe("Hello world!");
        expect(rawChunks[4]!.message.thinking).toBe("Step 1: analyze.");
        expect(rawChunks[4]!.delta).toEqual({ content: "world!" });

        // Wire NDJSON output contains delta-only chunks and skips the initial empty chunk
        const lines = parseNdjson(stdoutBuf);
        const wireChunks = lines.filter(l => l.type === "chunk");
        expect(wireChunks).toEqual([
            { type: "chunk", delta: { thinking: "Step 1: " } },
            { type: "chunk", delta: { thinking: "analyze." } },
            { type: "chunk", delta: { content: "Hello " } },
            { type: "chunk", delta: { content: "world!" } },
        ]);
        for (const chunkLine of wireChunks) {
            expect(chunkLine).not.toHaveProperty("message");
        }

        const doneEvent = lines.find(l => l.type === "done");
        expect(doneEvent).toEqual({ type: "done", messageCount: 2 });
        expect(doneEvent).not.toHaveProperty("messages");

        const resultEvent = lines[lines.length - 1];
        expect(resultEvent.type).toBe("result");
        expect(resultEvent.result).toMatchObject({
            status: "completed",
            prompt: "Say hello",
            finalText: "Hello world!",
            finalThinking: "Step 1: analyze.",
            messageCount: 2,
            turnMessageCount: 2,
            toolCallCount: 0,
            toolResultCount: 0,
            usage: {
                prompt_tokens: 100,
                completion_tokens: 20,
                total_tokens: 120,
                cached_tokens: 0,
            },
        });
        expect(resultEvent.result).not.toHaveProperty("messages");
        expect(resultEvent.result).not.toHaveProperty("turnMessages");
        expect(resultEvent.result).not.toHaveProperty("toolCalls");
        expect(resultEvent.result).not.toHaveProperty("toolResults");
    });

    it("suppresses history_update events and omits messages/turnMessages/toolResults from final result across multi-step tool calls", async () => {
        const sampleFile = path.join(tempDir, "sample.txt");
        await fs.writeFile(sampleFile, "line1\nline2\nline3\n", "utf-8");

        const readCall1: ToolCall = {
            id: "call_read_1",
            type: "function",
            function: { name: "read_file", arguments: { filePath: sampleFile } },
        };
        const readCall2: ToolCall = {
            id: "call_read_2",
            type: "function",
            function: { name: "read_file", arguments: { filePath: sampleFile, startLine: 2, endLine: 3 } },
        };

        const provider = makeMockProvider([
            [
                { thinking: "Reading the file first." },
                { content: "Inspecting sample.txt" },
                { tool_calls: [readCall1] },
            ],
            [
                { thinking: "Double-checking lines 2-3." },
                { tool_calls: [readCall2] },
            ],
            [
                { content: "Verified all 3 lines." },
            ],
        ]);

        const rawEvents: AgentEvent[] = [];
        let stdoutBuf = "";

        const exitCode = await runHeadlessCli(
            ["--stream-json", "--no-system-prompt", "--root", tempDir, "Check sample.txt"],
            {
                stdout: { write: (chunk: string) => { stdoutBuf += chunk; } },
                stderr: { write: () => {} },
                runnerOptionsOverrides: {
                    provider,
                    model: "mock-model",
                    onEvent: (ev) => rawEvents.push(ev),
                },
            }
        );

        expect(exitCode).toBe(0);

        // Confirm history_update actually fired in-memory (2 steps * 2 updates = 4)
        const rawHistoryUpdates = rawEvents.filter(e => e.type === "history_update");
        expect(rawHistoryUpdates.length).toBeGreaterThanOrEqual(4);

        const lines = parseNdjson(stdoutBuf);
        expect(lines.filter(l => l.type === "history_update")).toHaveLength(0);

        const toolStarts = lines.filter(l => l.type === "tool_start");
        const toolCompletes = lines.filter(l => l.type === "tool_complete");
        expect(toolStarts).toHaveLength(2);
        expect(toolCompletes).toHaveLength(2);
        expect(toolStarts[0]).toMatchObject({ toolName: "read_file", toolCallId: "call_read_1" });
        expect(toolCompletes[0]).toMatchObject({
            toolName: "read_file",
            toolCallId: "call_read_1",
            result: { status: "success" },
        });
        expect(toolCompletes[0].result.content).toContain("line1");

        const resultEvent = lines[lines.length - 1];
        expect(resultEvent.type).toBe("result");
        expect(resultEvent.result).toMatchObject({
            status: "completed",
            finalText: "Verified all 3 lines.",
            messageCount: 6, // user + assistant1 + tool1 + assistant2 + tool2 + assistant3
            turnMessageCount: 6,
            toolCallCount: 2,
            toolResultCount: 2,
        });
        expect(resultEvent.result).not.toHaveProperty("messages");
        expect(resultEvent.result).not.toHaveProperty("turnMessages");
        expect(resultEvent.result).not.toHaveProperty("toolCalls");
        expect(resultEvent.result).not.toHaveProperty("toolResults");
    });

    it("strips messages from error events and returns compact error result on failure", async () => {
        const provider = makeMockProvider([
            new Error("Invalid API key"),
        ]);

        let stdoutBuf = "";
        const exitCode = await runHeadlessCli(
            ["--stream-json", "--no-system-prompt", "--root", tempDir, "Trigger error"],
            {
                stdout: { write: (chunk: string) => { stdoutBuf += chunk; } },
                stderr: { write: () => {} },
                runnerOptionsOverrides: {
                    provider,
                    model: "mock-model",
                },
            }
        );

        expect(exitCode).toBe(1);
        const lines = parseNdjson(stdoutBuf);
        const errorEvent = lines.find(l => l.type === "error");
        expect(errorEvent).toEqual({
            type: "error",
            error: "Invalid API key",
            messageCount: 2,
        });
        expect(errorEvent).not.toHaveProperty("messages");

        const resultEvent = lines[lines.length - 1];
        expect(resultEvent.type).toBe("result");
        expect(resultEvent.result).toMatchObject({
            status: "error",
            error: "Invalid API key",
            messageCount: 2,
            turnMessageCount: 2,
        });
        expect(resultEvent.result).not.toHaveProperty("messages");
        expect(resultEvent.result).not.toHaveProperty("turnMessages");
    });

    it("keeps total NDJSON output within a linear byte budget across large token streams and multi-step tool history", async () => {
        const bigFile = path.join(tempDir, "big.txt");
        await fs.writeFile(bigFile, "x".repeat(8_000), "utf-8");

        const CHUNKS_PER_KIND = 400;
        const TOKEN = "abcdefghij"; // 10 chars -> 4 KiB thinking + 4 KiB content per step
        const TOOL_STEPS = 4;

        const makeStep = (toolCall?: ToolCall): ChatChunk[] => [
            ...Array.from({ length: CHUNKS_PER_KIND }, () => ({ thinking: TOKEN })),
            ...Array.from({ length: CHUNKS_PER_KIND }, () => ({ content: TOKEN })),
            ...(toolCall ? [{ tool_calls: [toolCall] }] : []),
        ];

        const steps: ChatChunk[][] = [
            ...Array.from({ length: TOOL_STEPS }, (_, s) =>
                makeStep({
                    id: `call_big_${s}`,
                    type: "function",
                    function: { name: "read_file", arguments: { filePath: bigFile } },
                })
            ),
            makeStep(),
        ];

        let stdoutBuf = "";
        const exitCode = await runHeadlessCli(
            ["--stream-json", "--no-system-prompt", "--root", tempDir, "Run many tokens"],
            {
                stdout: { write: (chunk: string) => { stdoutBuf += chunk; } },
                stderr: { write: () => {} },
                runnerOptionsOverrides: { provider: makeMockProvider(steps), model: "mock-model" },
            }
        );

        expect(exitCode).toBe(0);

        const chunkEvents = parseNdjson(stdoutBuf).filter(e => e.type === "chunk");
        const totalSteps = TOOL_STEPS + 1;
        expect(chunkEvents).toHaveLength(totalSteps * CHUNKS_PER_KIND * 2);
        expect(chunkEvents.reduce((sum, e) => sum + (e.delta.thinking?.length ?? 0), 0)).toBe(
            totalSteps * CHUNKS_PER_KIND * TOKEN.length
        );
        expect(chunkEvents.reduce((sum, e) => sum + (e.delta.content?.length ?? 0), 0)).toBe(
            totalSteps * CHUNKS_PER_KIND * TOKEN.length
        );

        // Old quadratic behavior emitted ~12+ MiB for 4,000 chunks + 4 tool steps; compact output is ~250 KiB.
        expect(Buffer.byteLength(stdoutBuf, "utf-8")).toBeLessThan(500 * 1024);
    });

    it("keeps plain-text streaming and --json full result output working unchanged", async () => {
        const sampleFile = path.join(tempDir, "plain.txt");
        await fs.writeFile(sampleFile, "hello", "utf-8");

        const toolCall: ToolCall = {
            id: "call_p1",
            type: "function",
            function: { name: "read_file", arguments: { filePath: sampleFile } },
        };

        // Plain text mode
        let plainOut = "";
        const plainExit = await runHeadlessCli(
            ["--no-system-prompt", "--root", tempDir, "Explain"],
            {
                stdout: { write: (chunk: string) => { plainOut += chunk; } },
                stderr: { write: () => {} },
                runnerOptionsOverrides: {
                    provider: makeMockProvider([
                        [{ thinking: "secret thought" }, { content: "Checking" }, { tool_calls: [toolCall] }],
                        [{ content: "All " }, { content: "good!" }],
                    ]),
                    model: "mock-model",
                },
            }
        );
        expect(plainExit).toBe(0);
        expect(plainOut).toBe("Checking\nAll good!\n");

        // --json mode still returns complete HeadlessRunResult with messages and turnMessages
        let jsonOut = "";
        const jsonExit = await runHeadlessCli(
            ["--json", "--no-system-prompt", "--root", tempDir, "Explain"],
            {
                stdout: { write: (chunk: string) => { jsonOut += chunk; } },
                stderr: { write: () => {} },
                runnerOptionsOverrides: {
                    provider: makeMockProvider([
                        [{ content: "Done." }],
                    ]),
                    model: "mock-model",
                },
            }
        );
        expect(jsonExit).toBe(0);
        const parsedJson = JSON.parse(jsonOut);
        expect(parsedJson.finalText).toBe("Done.");
        expect(Array.isArray(parsedJson.messages)).toBe(true);
        expect(Array.isArray(parsedJson.turnMessages)).toBe(true);
        expect(Array.isArray(parsedJson.toolCalls)).toBe(true);
        expect(Array.isArray(parsedJson.toolResults)).toBe(true);
    });
});

describe("streamJson serializer unit behavior", () => {
    it("falls back to slicing accumulated message content/thinking when event.delta is absent and resets across retries, loading, and history updates", () => {
        const serializer = createStreamJsonSerializer();
        const chunk = (content: string, thinking?: string) =>
            serializer.serializeEvent({
                type: "chunk",
                message: { role: "assistant", content, ...(thinking !== undefined ? { thinking } : {}) },
            });

        expect(chunk("")).toBeNull();
        expect(chunk("", "Plan ")).toEqual({ type: "chunk", delta: { thinking: "Plan " } });
        expect(chunk("Hello", "Plan done")).toEqual({ type: "chunk", delta: { content: "Hello", thinking: "done" } });
        expect(chunk("Hello", "Plan done")).toBeNull();

        // Retry alone resets both content and thinking tracking (shorter texts still emit in full)
        serializer.serializeEvent({ type: "retry", attempt: 1, maxRetries: 5, error: "429", delayMs: 1000 });
        expect(chunk("A", "B")).toEqual({ type: "chunk", delta: { content: "A", thinking: "B" } });

        // Loading resets tracking for a new step
        chunk("Alpha", "Beta");
        serializer.serializeEvent({ type: "loading" });
        expect(chunk("C", "D")).toEqual({ type: "chunk", delta: { content: "C", thinking: "D" } });

        // history_update is dropped and resets tracking
        chunk("Carried", "Deep thought");
        expect(
            serializer.serializeEvent({
                type: "history_update",
                messages: [{ role: "assistant", content: "Carried" }],
            })
        ).toBeNull();
        expect(chunk("E", "F")).toEqual({ type: "chunk", delta: { content: "E", thinking: "F" } });
    });

    it("strips base64 image data from tool_complete results while keeping image metadata", () => {
        const serializer = createStreamJsonSerializer();
        const hugeBase64 = "A".repeat(100_000);

        const serialized = serializer.serializeEvent({
            type: "tool_complete",
            toolName: "read_file",
            toolCallId: "call_img_1",
            args: { filePath: "/tmp/shot.png" },
            result: {
                status: "success",
                content: "file: /tmp/shot.png | image (image/png | 800x600 | 75 KB)",
                images: [
                    {
                        mediaType: "image/png",
                        data: hugeBase64,
                        filePath: "/tmp/shot.png",
                        byteLength: 75_000,
                        width: 800,
                        height: 600,
                    },
                ],
                metadata: { isImage: true, imageMediaType: "image/png", imageWidth: 800, imageHeight: 600 },
            },
        });

        expect(serialized).toEqual({
            type: "tool_complete",
            toolName: "read_file",
            toolCallId: "call_img_1",
            args: { filePath: "/tmp/shot.png" },
            result: {
                status: "success",
                content: "file: /tmp/shot.png | image (image/png | 800x600 | 75 KB)",
                images: [
                    {
                        mediaType: "image/png",
                        filePath: "/tmp/shot.png",
                        byteLength: 75_000,
                        width: 800,
                        height: 600,
                    },
                ],
                metadata: { isImage: true, imageMediaType: "image/png", imageWidth: 800, imageHeight: 600 },
            },
        });
        expect(JSON.stringify(serialized).length).toBeLessThan(1024);
    });

    it("preserves non-empty confirmations, userQuestions, and classifierVerdicts while omitting unset optional fields", () => {
        const confirmation = {
            timestamp: "2026-01-01T00:00:00.000Z",
            toolName: "run_shell",
            args: { command: "echo hi" },
            decision: "approve" as const,
            approved: true,
        };
        const userQuestion = {
            timestamp: "2026-01-01T00:00:01.000Z",
            request: { questions: [{ id: "q1", header: "Confirm", question: "Proceed?" }] },
            response: { status: "cancelled" as const },
        };
        const classifierVerdict = {
            toolName: "run_shell",
            command: "echo hi",
            action: "allow" as const,
            tier: "static" as const,
            verdict: { action: "allow" as const, tier: "static" as const },
        };

        const formatted = formatStreamJsonResult({
            sessionId: "sess-1",
            status: "completed",
            prompt: "Run checks",
            finalText: "Passed",
            messages: [{ role: "user", content: "Run checks" }],
            turnMessages: [{ role: "user", content: "Run checks" }],
            toolCalls: [],
            toolResults: [],
            confirmations: [confirmation],
            userQuestions: [userQuestion],
            classifierVerdicts: [classifierVerdict],
        });

        expect(formatted.result.confirmations).toEqual([confirmation]);
        expect(formatted.result.userQuestions).toEqual([userQuestion]);
        expect(formatted.result.classifierVerdicts).toEqual([classifierVerdict]);
        expect(formatted.result).not.toHaveProperty("finalThinking");
        expect(formatted.result).not.toHaveProperty("usage");
        expect(formatted.result).not.toHaveProperty("error");
    });
});
