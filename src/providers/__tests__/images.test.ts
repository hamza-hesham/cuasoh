import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import type { AIProvider, ChatChunk, ChatMessage, ImageAttachment } from "../types.js";
import { mapMessages as mapOpenAIMessages, buildChatParams } from "../openai.js";
import { mapMessages as mapAnthropicMessages } from "../anthropic.js";
import { mapMessages as mapGeminiMessages } from "../gemini.js";
import { mapMessages as mapOllamaMessages } from "../ollama.js";
import { runAgentLoop } from "../../helpers/agentLoop.js";
import { formatMessagesForCompaction, buildEffectiveMessages } from "../../helpers/compaction.js";
import { serializeMessagesAndFlags, parseMessagesFromJSONL, getMessageSignature } from "../../state/sessions.js";
import { toolRegistry } from "../../tools/registry.js";
import { readFileTool } from "../../tools/file-tools/read-file.js";
import { sessionStore } from "../../state/SessionProvider.js";

const SAMPLE_PNG: ImageAttachment = {
    mediaType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    filePath: "/project/screenshot.png",
    byteLength: 68,
    width: 1,
    height: 1,
};

const SAMPLE_JPEG: ImageAttachment = {
    mediaType: "image/jpeg",
    data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
    filePath: "/project/mockup.jpg",
    byteLength: 147,
    width: 1,
    height: 1,
};

describe("OpenAI provider image mapping", () => {
    it("emits a synthetic user message with image_url after a tool result containing images", () => {
        const messages: ChatMessage[] = [
            { role: "system", content: "You are helpful." },
            { role: "user", content: "Inspect screenshot.png" },
            {
                role: "assistant",
                content: "",
                tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } }],
            },
            {
                role: "tool",
                tool_call_id: "call_1",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
                metadata: { tool: { name: "read_file", status: "success", isImage: true } },
            },
        ];

        const mapped = mapOpenAIMessages(messages);
        expect(mapped).toHaveLength(5);
        expect(mapped[3]).toEqual({
            role: "tool",
            tool_call_id: "call_1",
            content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
        });
        expect(mapped[4]).toEqual({
            role: "user",
            content: [
                { type: "text", text: "Attached image(s) from the preceding tool result:" },
                { type: "text", text: "[Image: /project/screenshot.png]" },
                { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG.data}` } },
            ],
        });
    });

    it("keeps parallel tool messages strictly contiguous before flushing queued tool images", () => {
        const messages: ChatMessage[] = [
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } },
                    { id: "call_2", function: { name: "read_file", arguments: { filePath: "/project/README.md" } } },
                    { id: "call_3", function: { name: "read_file", arguments: { filePath: "/project/mockup.jpg" } } },
                ],
            },
            {
                role: "tool",
                tool_call_id: "call_1",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
            },
            {
                role: "tool",
                tool_call_id: "call_2",
                content: "file: /project/README.md | lines: 1-1 of 1\nhello",
            },
            {
                role: "tool",
                tool_call_id: "call_3",
                content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                images: [SAMPLE_JPEG],
            },
            {
                role: "assistant",
                content: "Both images look good.",
            },
        ];

        const mapped = mapOpenAIMessages(messages);
        expect(mapped.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool", "user", "assistant"]);
        const syntheticUser = mapped[4] as any;
        const imageParts = syntheticUser.content.filter((p: any) => p.type === "image_url");
        expect(imageParts).toEqual([
            { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG.data}` } },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${SAMPLE_JPEG.data}` } },
        ]);
    });

    it("merges queued tool images into an immediately following user message to avoid consecutive user turns", () => {
        const messages: ChatMessage[] = [
            {
                role: "assistant",
                content: "",
                tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } }],
            },
            {
                role: "tool",
                tool_call_id: "call_1",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
            },
            {
                role: "user",
                content: "Summarize the conversation so far.",
            },
        ];

        const params = buildChatParams({ model: "gpt-4o", messages }, "https://api.openai.com/v1");
        expect(params.messages.map((m) => m.role)).toEqual(["assistant", "tool", "user"]);
        const userMsg = params.messages[2] as any;
        expect(userMsg.content).toEqual([
            { type: "text", text: "Attached image(s) from the preceding tool result:" },
            { type: "text", text: "[Image: /project/screenshot.png]" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG.data}` } },
            { type: "text", text: "Summarize the conversation so far." },
        ]);
    });

    it("supports images attached directly to a user message", () => {
        const mapped = mapOpenAIMessages([
            { role: "user", content: "What is in this image?", images: [SAMPLE_PNG] },
        ]);
        expect(mapped).toEqual([
            {
                role: "user",
                content: [
                    { type: "text", text: "What is in this image?" },
                    { type: "text", text: "[Image: /project/screenshot.png]" },
                    { type: "image_url", image_url: { url: `data:image/png;base64,${SAMPLE_PNG.data}` } },
                ],
            },
        ]);
    });
});

describe("Anthropic provider image mapping", () => {
    it("embeds base64 image blocks directly inside tool_result content and correlates tool_use_id", () => {
        const messages: ChatMessage[] = [
            { role: "user", content: "Check both images" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { id: "toolu_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } },
                    { id: "toolu_2", function: { name: "read_file", arguments: { filePath: "/project/mockup.jpg" } } },
                ],
            },
            {
                role: "tool",
                tool_call_id: "toolu_1",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "tool",
                tool_call_id: "toolu_2",
                content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                images: [SAMPLE_JPEG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
        ];

        const mapped = mapAnthropicMessages(messages);
        expect(mapped).toHaveLength(3);
        expect(mapped[1]).toEqual({
            role: "assistant",
            content: [
                { type: "tool_use", id: "toolu_1", name: "read_file", input: { filePath: "/project/screenshot.png" } },
                { type: "tool_use", id: "toolu_2", name: "read_file", input: { filePath: "/project/mockup.jpg" } },
            ],
        });
        expect(mapped[2]).toEqual({
            role: "user",
            content: [
                {
                    type: "tool_result",
                    tool_use_id: "toolu_1",
                    content: [
                        { type: "text", text: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)" },
                        { type: "image", source: { type: "base64", media_type: "image/png", data: SAMPLE_PNG.data } },
                    ],
                },
                {
                    type: "tool_result",
                    tool_use_id: "toolu_2",
                    content: [
                        { type: "text", text: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)" },
                        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: SAMPLE_JPEG.data } },
                    ],
                },
            ],
        });
    });

    it("supports images on user messages", () => {
        const mapped = mapAnthropicMessages([
            { role: "user", content: "Describe this", images: [SAMPLE_PNG] },
        ]);
        expect(mapped).toEqual([
            {
                role: "user",
                content: [
                    { type: "text", text: "Describe this" },
                    { type: "image", source: { type: "base64", media_type: "image/png", data: SAMPLE_PNG.data } },
                ],
            },
        ]);
    });
});

describe("Gemini provider image mapping", () => {
    it("embeds inlineData inside functionResponse.parts and merges consecutive function results", () => {
        const messages: ChatMessage[] = [
            { role: "user", content: "Inspect images" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } },
                    { function: { name: "read_file", arguments: { filePath: "/project/mockup.jpg" } } },
                ],
            },
            {
                role: "tool",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "tool",
                content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                images: [SAMPLE_JPEG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
        ];

        const mapped = mapGeminiMessages(messages);
        expect(mapped).toHaveLength(3);
        expect(mapped[2]).toEqual({
            role: "function",
            parts: [
                {
                    functionResponse: {
                        name: "read_file",
                        response: {
                            name: "read_file",
                            content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                        },
                        parts: [
                            {
                                inlineData: {
                                    mimeType: "image/png",
                                    data: SAMPLE_PNG.data,
                                    displayName: "screenshot.png",
                                },
                            },
                        ],
                    },
                },
                {
                    functionResponse: {
                        name: "read_file",
                        response: {
                            name: "read_file",
                            content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                        },
                        parts: [
                            {
                                inlineData: {
                                    mimeType: "image/jpeg",
                                    data: SAMPLE_JPEG.data,
                                    displayName: "mockup.jpg",
                                },
                            },
                        ],
                    },
                },
            ],
        });
    });

    it("supports inlineData parts on user messages", () => {
        const mapped = mapGeminiMessages([
            { role: "user", content: "What is this?", images: [SAMPLE_PNG] },
        ]);
        expect(mapped).toEqual([
            {
                role: "user",
                parts: [
                    { text: "What is this?" },
                    { inlineData: { mimeType: "image/png", data: SAMPLE_PNG.data } },
                ],
            },
        ]);
    });

    it("deduplicates displayName across parallel tool results and resets across turns", () => {
        const imgA: ImageAttachment = { ...SAMPLE_PNG, filePath: "/dirA/screen.png" };
        const imgB: ImageAttachment = { ...SAMPLE_PNG, filePath: "/dirB/screen.png" };
        const imgC: ImageAttachment = { ...SAMPLE_PNG, filePath: "/dirC/screen.png" };
        const imgNextTurn: ImageAttachment = { ...SAMPLE_PNG, filePath: "/dirD/screen.png" };

        const mapped = mapGeminiMessages([
            { role: "user", content: "Inspect screens" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { function: { name: "read_file", arguments: { filePath: imgA.filePath } } },
                    { function: { name: "read_file", arguments: { filePath: imgB.filePath } } },
                ],
            },
            {
                role: "tool",
                content: "first",
                images: [imgA],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "tool",
                content: "second and third",
                images: [imgB, imgC],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            { role: "assistant", content: "Done with first turn." },
            { role: "user", content: "Now check dirD" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { function: { name: "read_file", arguments: { filePath: imgNextTurn.filePath } } },
                ],
            },
            {
                role: "tool",
                content: "fourth",
                images: [imgNextTurn],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
        ]);

        const firstToolTurnParts = mapped[2].parts;
        expect(firstToolTurnParts[0].functionResponse.parts[0].inlineData.displayName).toBe("screen.png");
        expect(firstToolTurnParts[1].functionResponse.parts[0].inlineData.displayName).toBe("screen_2.png");
        expect(firstToolTurnParts[1].functionResponse.parts[1].inlineData.displayName).toBe("screen_3.png");

        const secondToolTurnParts = mapped[6].parts;
        expect(secondToolTurnParts[0].functionResponse.parts[0].inlineData.displayName).toBe("screen.png");
    });
});

describe("Ollama provider image mapping", () => {
    it("keeps direct images on user messages", () => {
        const mapped = mapOllamaMessages([
            { role: "user", content: "Compare these", images: [SAMPLE_JPEG] },
        ]);

        expect(mapped).toEqual([
            {
                role: "user",
                content: "Compare these",
                images: [SAMPLE_JPEG.data],
            },
        ]);
    });

    it("keeps parallel tool messages contiguous and flushes tool images into a following user message", () => {
        const mapped = mapOllamaMessages([
            { role: "user", content: "Inspect images" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } },
                    { id: "call_2", function: { name: "read_file", arguments: { filePath: "/project/README.md" } } },
                    { id: "call_3", function: { name: "read_file", arguments: { filePath: "/project/mockup.jpg" } } },
                ],
            },
            {
                role: "tool",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "tool",
                content: "file: /project/README.md | lines: 1-1 of 1\nhello",
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "tool",
                content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                images: [SAMPLE_JPEG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "assistant",
                content: "Looks good.",
            },
        ]);

        expect(mapped).toEqual([
            { role: "user", content: "Inspect images" },
            {
                role: "assistant",
                content: "",
                tool_calls: [
                    { id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } },
                    { id: "call_2", function: { name: "read_file", arguments: { filePath: "/project/README.md" } } },
                    { id: "call_3", function: { name: "read_file", arguments: { filePath: "/project/mockup.jpg" } } },
                ],
            },
            {
                role: "tool",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                tool_name: "read_file",
            },
            {
                role: "tool",
                content: "file: /project/README.md | lines: 1-1 of 1\nhello",
                tool_name: "read_file",
            },
            {
                role: "tool",
                content: "file: /project/mockup.jpg | image (image/jpeg | 1x1 | 147 B)",
                tool_name: "read_file",
            },
            {
                role: "user",
                content: "Attached image(s) from the preceding tool result:\n[Image: /project/screenshot.png]\n[Image: /project/mockup.jpg]",
                images: [SAMPLE_PNG.data, SAMPLE_JPEG.data],
            },
            {
                role: "assistant",
                content: "Looks good.",
            },
        ]);
    });

    it("merges queued tool images into an immediately following user message without consecutive user turns", () => {
        const mapped = mapOllamaMessages([
            {
                role: "assistant",
                content: "",
                tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } }],
            },
            {
                role: "tool",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                images: [SAMPLE_PNG],
                metadata: { tool: { name: "read_file", status: "success" } },
            },
            {
                role: "user",
                content: "Compare with this mockup.",
                images: [SAMPLE_JPEG],
            },
        ]);

        expect(mapped).toEqual([
            {
                role: "assistant",
                content: "",
                tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: { filePath: "/project/screenshot.png" } } }],
            },
            {
                role: "tool",
                content: "file: /project/screenshot.png | image (image/png | 1x1 | 68 B)",
                tool_name: "read_file",
            },
            {
                role: "user",
                content: "Attached image(s) from the preceding tool result:\n[Image: /project/screenshot.png]\n\nCompare with this mockup.",
                images: [SAMPLE_PNG.data, SAMPLE_JPEG.data],
            },
        ]);
    });
});

describe("End-to-end image reading across agentLoop, compaction, and session persistence", () => {
    let tempDir: string;
    const prevSession = sessionStore.getSnapshot();

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-img-e2e-"));
        if (!toolRegistry.has("read_file")) {
            toolRegistry.register(readFileTool);
        }
        sessionStore._setSession({
            id: "test-img-e2e",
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
    });

    afterEach(async () => {
        sessionStore._setSession(prevSession);
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("propagates read_file image attachments through runAgentLoop into the follow-up model call", async () => {
        const pngPath = path.join(tempDir, "diagram.png");
        const pngBytes = Buffer.from(SAMPLE_PNG.data, "base64");
        await fs.writeFile(pngPath, pngBytes);

        const seenRequests: ChatMessage[][] = [];
        let turn = 0;

        const mockProvider: AIProvider = {
            name: "mock",
            displayName: "Mock",
            isConfigured: () => true,
            listModels: async () => [{ name: "mock-vision" }],
            async *chat(options): AsyncIterable<ChatChunk> {
                seenRequests.push(options.messages.map((m) => ({ ...m })));
                turn++;
                if (turn === 1) {
                    yield {
                        tool_calls: [
                            {
                                id: "call_img_1",
                                function: { name: "read_file", arguments: { filePath: pngPath } },
                            },
                        ],
                    };
                } else {
                    yield { content: "I see a 1x1 PNG image." };
                }
            },
        };

        const controller = new AbortController();
        let finalMessages: ChatMessage[] = [];

        for await (const event of runAgentLoop({
            provider: mockProvider,
            model: "mock-vision",
            messages: [
                { role: "system", content: "System" },
                { role: "user", content: `Read ${pngPath}` },
            ],
            tools: toolRegistry.getDefinitions({ tags: ["read"] }),
            signal: controller.signal,
            autoCompact: false,
        })) {
            if (event.type === "done") {
                finalMessages = event.messages;
            }
        }

        expect(seenRequests).toHaveLength(2);
        const toolMsgSentToModel = seenRequests[1]!.find((m) => m.role === "tool");
        expect(toolMsgSentToModel).toBeDefined();
        expect(toolMsgSentToModel!.images).toHaveLength(1);
        expect(toolMsgSentToModel!.images![0]).toMatchObject({
            mediaType: "image/png",
            data: SAMPLE_PNG.data,
            filePath: pngPath,
            width: 1,
            height: 1,
        });
        expect(toolMsgSentToModel!.metadata?.tool?.isImage).toBe(true);

        // Session JSONL round-trip preserves images
        const jsonl = serializeMessagesAndFlags(finalMessages);
        const parsed = parseMessagesFromJSONL(jsonl);
        const restoredToolMsg = parsed.messages.find((m) => m.role === "tool");
        expect(restoredToolMsg?.images).toEqual(toolMsgSentToModel!.images);
        expect(getMessageSignature(restoredToolMsg)).toContain(":img=1");

        // Transcript compaction includes concise image annotation without base64 payload
        const formatted = formatMessagesForCompaction(finalMessages);
        expect(formatted).toContain(`[Image: ${pngPath} (1x1)]`);
        expect(formatted).not.toContain(SAMPLE_PNG.data);

        // Compaction drops old image messages before messageIndex
        const effective = buildEffectiveMessages(finalMessages, [
            {
                subtype: "compaction",
                timestamp: new Date().toISOString(),
                messageIndex: finalMessages.length - 1,
                summary: "Reviewed diagram.png.",
            },
        ]);
        expect(effective.some((m) => m.images && m.images.length > 0)).toBe(false);
    });
});
