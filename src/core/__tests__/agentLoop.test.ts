import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { runAgentLoop, MAX_TRUNCATION_RECOVERIES, type AgentEvent } from "../agentLoop.js";
import { clearDynamicModelCatalog, updateDynamicModelCatalog } from "../../helpers/models.js";
import { toolRegistry } from "../../tools/registry.js";
import type { AIProvider, ChatChunk, ChatMessage, ToolCall } from "../../providers/types.js";

function makeScriptedProvider(
    turns: ChatChunk[][],
    name = "mock-provider"
): { provider: AIProvider; calls: Array<Parameters<AIProvider["chat"]>[0]> } {
    const calls: Array<Parameters<AIProvider["chat"]>[0]> = [];
    let callIdx = 0;

    const provider: AIProvider = {
        name,
        displayName: "Mock Provider",
        isConfigured: () => true,
        listModels: async () => [],
        chat(options) {
            calls.push({
                ...options,
                messages: options.messages.map((m) => ({ ...m })),
            });
            const chunks = turns[callIdx++] ?? [];
            return (async function* () {
                for (const chunk of chunks) {
                    yield chunk;
                }
            })();
        },
    };

    return { provider, calls };
}

async function collectEvents(gen: AsyncGenerator<AgentEvent, void, unknown>): Promise<AgentEvent[]> {
    const events: AgentEvent[] = [];
    for await (const event of gen) {
        events.push(event);
    }
    return events;
}

describe("core/agentLoop", () => {
    beforeEach(() => {
        clearDynamicModelCatalog();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("model-aware and configurable maxTokens", () => {
        it("passes model-derived maxTokens capped at 65536 and respects smaller model limits", async () => {
            updateDynamicModelCatalog({
                deepinfra: {
                    models: {
                        "Qwen/Qwen4-35B-A3B": { reasoning: true, limit: { context: 262144, output: 65536 } },
                    },
                },
                openai: {
                    models: {
                        "gpt-4o": { limit: { context: 128000, output: 16384 } },
                        "gpt-5.1": { reasoning: true, limit: { context: 400000, output: 128000 } },
                    },
                },
            });

            const baseMessages: ChatMessage[] = [{ role: "user", content: "hi" }];

            const qwenMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]], "deepinfra");
            await collectEvents(
                runAgentLoop({
                    provider: qwenMock.provider,
                    model: "Qwen/Qwen4-35B-A3B",
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(qwenMock.calls[0]?.maxTokens).toBe(65536);

            const gpt4oMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]], "openai");
            await collectEvents(
                runAgentLoop({
                    provider: gpt4oMock.provider,
                    model: "gpt-4o",
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(gpt4oMock.calls[0]?.maxTokens).toBe(16384);

            const gpt51Mock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]], "openai");
            await collectEvents(
                runAgentLoop({
                    provider: gpt51Mock.provider,
                    model: "gpt-5.1",
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(gpt51Mock.calls[0]?.maxTokens).toBe(65536);

            const unknownMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]]);
            await collectEvents(
                runAgentLoop({
                    provider: unknownMock.provider,
                    model: "totally-unknown-model",
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(unknownMock.calls[0]?.maxTokens).toBeUndefined();
        });

        it("applies override precedence: explicit maxTokens > providerConfig.maxTokens > maxOutputTokens > catalog", async () => {
            updateDynamicModelCatalog({
                openai: {
                    models: {
                        "gpt-4o": { limit: { context: 128000, output: 16384 } },
                    },
                },
            });
            const baseMessages: ChatMessage[] = [{ role: "user", content: "hi" }];

            const explicitMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]]);
            await collectEvents(
                runAgentLoop({
                    provider: explicitMock.provider,
                    providerConfig: { maxTokens: 20000 },
                    model: "gpt-4o",
                    maxTokens: 90000,
                    maxOutputTokens: 32000,
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(explicitMock.calls[0]?.maxTokens).toBe(90000);

            const providerCfgMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]]);
            await collectEvents(
                runAgentLoop({
                    provider: providerCfgMock.provider,
                    providerConfig: { maxTokens: 20000 },
                    model: "gpt-4o",
                    maxOutputTokens: 32000,
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(providerCfgMock.calls[0]?.maxTokens).toBe(20000);

            const modelInfoMock = makeScriptedProvider([[{ content: "ok", stopReason: "end_turn" }]]);
            await collectEvents(
                runAgentLoop({
                    provider: modelInfoMock.provider,
                    model: "unknown-model",
                    maxOutputTokens: 32000,
                    messages: baseMessages,
                    tools: [],
                    signal: new AbortController().signal,
                })
            );
            expect(modelInfoMock.calls[0]?.maxTokens).toBe(32000);
        });
    });

    describe("length / max_tokens truncation recovery", () => {
        it.each(["length", "max_tokens", "MAX_TOKENS"] as const)(
            "recovers when next turn emits final answer after empty %s truncation inside thinking",
            async (stopReason) => {
                const { provider, calls } = makeScriptedProvider([
                    [
                        { thinking: "Long internal reasoning that hit the limit..." },
                        { content: "   \n", stopReason, usage: { prompt_tokens: 100, completion_tokens: 16384, total_tokens: 16484 } },
                    ],
                    [
                        { thinking: "Short conclusion." },
                        { content: "Final answer is 42.", stopReason: "end_turn" },
                    ],
                ]);

                const statuses: string[] = [];
                const events = await collectEvents(
                    runAgentLoop({
                        provider,
                        model: "reasoning-model",
                        messages: [{ role: "user", content: "What is 6 * 7?" }],
                        tools: [],
                        signal: new AbortController().signal,
                        onStatus: (s) => statuses.push(s),
                    })
                );

                expect(calls).toHaveLength(2);
                // Recovery nudge was sent to the model on attempt 2
                expect(calls[1]!.messages).toHaveLength(2);
                expect(calls[1]!.messages[1]!.role).toBe("user");
                expect(calls[1]!.messages[1]!.content).toMatch(/output token limit/i);
                expect(calls[1]!.messages[1]!.content).toMatch(/reasoning/i);

                expect(statuses.some((s) => /output limit/i.test(s))).toBe(true);

                // Emits done (not error) with clean user-visible history (no leaked synthetic nudge)
                const doneEvent = events.find((e) => e.type === "done");
                const errorEvent = events.find((e) => e.type === "error");
                expect(errorEvent).toBeUndefined();
                expect(doneEvent).toBeDefined();
                if (doneEvent?.type === "done") {
                    expect(doneEvent.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
                        { role: "user", content: "What is 6 * 7?" },
                        { role: "assistant", content: "Final answer is 42." },
                    ]);
                }
            }
        );

        it("recovers when next turn emits a tool call and clears the synthetic nudge before subsequent steps", async () => {
            const dispatchSpy = vi.spyOn(toolRegistry, "dispatch").mockResolvedValue({
                status: "success",
                content: "file contents: hello",
            });

            const toolCall: ToolCall = {
                id: "call_recover_1",
                function: { name: "read_file", arguments: { filePath: "demo.txt" } },
            };

            const { provider, calls } = makeScriptedProvider([
                [{ thinking: "Thinking too long...", stopReason: "length" }],
                [{ tool_calls: [toolCall], stopReason: "tool_calls" }],
                [{ content: "The file says hello.", stopReason: "end_turn" }],
            ]);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "reasoning-model",
                    messages: [{ role: "user", content: "Read demo.txt" }],
                    tools: [],
                    signal: new AbortController().signal,
                })
            );

            expect(calls).toHaveLength(3);
            expect(dispatchSpy).toHaveBeenCalledTimes(1);

            // Call 2 had the ephemeral nudge
            expect(calls[1]!.messages.some((m) => m.role === "user" && /output token limit/i.test(m.content))).toBe(true);
            // Call 3 (after tool execution) has NO leftover synthetic nudge
            expect(calls[2]!.messages.some((m) => m.role === "user" && /output token limit/i.test(m.content))).toBe(false);

            const doneEvent = events.find((e) => e.type === "done");
            expect(doneEvent).toBeDefined();
            if (doneEvent?.type === "done") {
                expect(doneEvent.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
                expect(doneEvent.messages[3]?.content).toBe("The file says hello.");
            }
        });

        it("replaces (never stacks) the recovery nudge across retries and succeeds on final allowed recovery", async () => {
            const { provider, calls } = makeScriptedProvider([
                [{ thinking: "Exhausted attempt 1", stopReason: "max_tokens" }],
                [{ thinking: "Exhausted attempt 2", stopReason: "length" }],
                [{ content: "Recovered on attempt 3", stopReason: "end_turn" }],
            ]);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "reasoning-model",
                    messages: [{ role: "user", content: "Solve it" }],
                    tools: [],
                    signal: new AbortController().signal,
                })
            );

            expect(calls).toHaveLength(1 + MAX_TRUNCATION_RECOVERIES);
            // Attempt 3 sees original user message + single updated nudge (not stacked nudges)
            expect(calls[2]!.messages).toHaveLength(2);
            expect(calls[2]!.messages[1]!.content).toMatch(/again hit the output token limit/i);

            const doneEvent = events.find((e) => e.type === "done");
            expect(doneEvent).toBeDefined();
            if (doneEvent?.type === "done") {
                expect(doneEvent.messages).toHaveLength(2);
                expect(doneEvent.messages[1]!.content).toBe("Recovered on attempt 3");
            }
        });

        it("emits an explicit error instead of silent done once bounded retries are exhausted", async () => {
            // Provide more failing turns than MAX_TRUNCATION_RECOVERIES + 1 to prove loop terminates
            const infiniteTruncations: ChatChunk[][] = Array.from({ length: 10 }, () => [
                { thinking: "Still thinking...", stopReason: "length" },
            ]);
            const { provider, calls } = makeScriptedProvider(infiniteTruncations);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "reasoning-model",
                    messages: [{ role: "user", content: "Hard problem" }],
                    tools: [],
                    signal: new AbortController().signal,
                })
            );

            // Strictly bounded: 1 initial attempt + MAX_TRUNCATION_RECOVERIES nudged retries
            expect(calls).toHaveLength(1 + MAX_TRUNCATION_RECOVERIES);

            const doneEvent = events.find((e) => e.type === "done");
            const errorEvent = events.find((e) => e.type === "error");
            expect(doneEvent).toBeUndefined();
            expect(errorEvent).toBeDefined();
            if (errorEvent?.type === "error") {
                expect(errorEvent.error).toMatch(/output token limit/i);
                expect(errorEvent.messages[errorEvent.messages.length - 1]).toMatchObject({
                    role: "command",
                    metadata: expect.objectContaining({ commandType: "error" }),
                });
            }
        });

        it("honors maxSteps even when truncation recovery would otherwise retry", async () => {
            const { provider, calls } = makeScriptedProvider([
                [{ thinking: "Truncated step 1", stopReason: "max_tokens" }],
                [{ content: "Should not run", stopReason: "end_turn" }],
            ]);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "reasoning-model",
                    messages: [{ role: "user", content: "Test maxSteps" }],
                    tools: [],
                    maxSteps: 1,
                    signal: new AbortController().signal,
                })
            );

            expect(calls).toHaveLength(1);
            expect(events.find((e) => e.type === "done")).toBeUndefined();
            const errorEvent = events.find((e) => e.type === "error");
            expect(errorEvent).toBeDefined();
            if (errorEvent?.type === "error") {
                expect(errorEvent.error).toMatch(/Maximum agent loop steps/i);
            }
        });

        it("preserves non-empty truncated response with truncated metadata and a warning notice without re-prompting", async () => {
            const { provider, calls } = makeScriptedProvider([
                [{ content: "Here is a partial explanation that got cut", stopReason: "max_tokens" }],
            ]);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "some-model",
                    messages: [{ role: "user", content: "Explain everything" }],
                    tools: [],
                    signal: new AbortController().signal,
                })
            );

            expect(calls).toHaveLength(1);
            expect(events.find((e) => e.type === "error")).toBeUndefined();
            const doneEvent = events.find((e) => e.type === "done");
            expect(doneEvent).toBeDefined();
            if (doneEvent?.type === "done") {
                expect(doneEvent.messages).toHaveLength(3);
                expect(doneEvent.messages[1]).toMatchObject({
                    role: "assistant",
                    content: "Here is a partial explanation that got cut",
                    metadata: expect.objectContaining({
                        stopReason: "max_tokens",
                        truncated: true,
                    }),
                });
                expect(doneEvent.messages[2]).toMatchObject({
                    role: "command",
                    content: expect.stringMatching(/truncated/i),
                    metadata: expect.objectContaining({ commandType: "warning" }),
                });
            }
        });

        it("keeps existing silent-pop behavior for empty response with non-truncation stopReason", async () => {
            const { provider, calls } = makeScriptedProvider([
                [{ content: "", stopReason: "end_turn" }],
            ]);

            const events = await collectEvents(
                runAgentLoop({
                    provider,
                    model: "some-model",
                    messages: [{ role: "user", content: "Say nothing" }],
                    tools: [],
                    signal: new AbortController().signal,
                })
            );

            expect(calls).toHaveLength(1);
            expect(events.find((e) => e.type === "error")).toBeUndefined();
            const doneEvent = events.find((e) => e.type === "done");
            expect(doneEvent).toBeDefined();
            if (doneEvent?.type === "done") {
                expect(doneEvent.messages).toHaveLength(1);
            }
        });
    });
});
