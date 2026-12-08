import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render, Text } from "ink";
import { PassThrough } from "stream";
import {
    UIProvider,
    useUI,
    globalRequestToolConfirmation,
    globalRequestUserInput,
    setGlobalIsStreaming,
} from "../UIProvider.js";
import { ToolRegistry } from "../../tools/registry.js";
import { defineTool } from "../../tools/define.js";
import type { ToolPreview } from "../../tools/utils/getToolPreview.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

function makePreview(title: string): ToolPreview {
    return {
        title,
        action: title,
        hasContent: false,
        render: () => <Text>{title}</Text>,
    };
}

async function mountUIProvider() {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: 80, rows: 24 });

    let latestUI: ReturnType<typeof useUI> | undefined;

    function Probe() {
        latestUI = useUI();
        return (
            <Text>
                {latestUI.pendingConfirmation
                    ? `pending:${latestUI.pendingConfirmation.toolName}`
                    : "idle"}
            </Text>
        );
    }

    const instance = render(
        <UIProvider>
            <Probe />
        </UIProvider>,
        { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false }
    );

    let unmounted = false;
    const unmount = () => {
        if (!unmounted) {
            unmounted = true;
            instance.unmount();
        }
    };
    cleanup.push(unmount);

    await flush();

    return {
        get ui() {
            if (!latestUI) {
                throw new Error("UI context not mounted");
            }
            return latestUI;
        },
        unmount,
    };
}

describe("UIProvider confirmation queue", () => {
    it("resolves a single tool confirmation, clears pendingConfirmation, and ignores extra resolve calls when empty", async () => {
        const harness = await mountUIProvider();
        expect(harness.ui.pendingConfirmation).toBeNull();
        expect(globalRequestToolConfirmation).toBe(harness.ui.requestToolConfirmation);
        expect(() => harness.ui.resolveConfirmation(true)).not.toThrow();

        const promise = harness.ui.requestToolConfirmation(
            "run_shell",
            { command: "npm run build" },
            makePreview("Run build"),
            {
                action: "confirm",
                reason: "Build command requires approval",
                category: "build",
            }
        );

        await flush();
        expect(harness.ui.pendingConfirmation).toMatchObject({
            toolName: "run_shell",
            args: { command: "npm run build" },
            reason: "Build command requires approval",
            category: "build",
        });

        harness.ui.resolveConfirmation(true);
        await expect(promise).resolves.toBe(true);

        await flush();
        expect(harness.ui.pendingConfirmation).toBeNull();
    });

    it("queues overlapping confirmations in FIFO order and handles follow-up microtask confirmations", async () => {
        const harness = await mountUIProvider();

        const settled: Array<{ id: string; approved: boolean }> = [];
        let followUpPromise: Promise<boolean> | undefined;

        const p1 = globalRequestToolConfirmation!(
            "run_shell",
            { command: "subagent-1-cmd" },
            makePreview("Subagent 1"),
            { action: "confirm", reason: "Subagent 1 shell" }
        ).then((approved) => {
            settled.push({ id: "sa-1", approved });
            followUpPromise = globalRequestToolConfirmation!(
                "delete_file",
                { filePath: "old.txt" },
                makePreview("Main agent delete"),
                { action: "confirm", reason: "Delete file" }
            ).then((res) => {
                settled.push({ id: "main", approved: res });
                return res;
            });
            return approved;
        });

        const p2 = globalRequestToolConfirmation!(
            "write_file",
            { filePath: "/outside/file-2.txt" },
            makePreview("Subagent 2"),
            { action: "confirm", reason: "Outside write", targetDir: "/outside" }
        ).then((approved) => {
            settled.push({ id: "sa-2", approved });
            return approved;
        });

        await flush();

        // First request stays active; subsequent overlapping requests wait in the queue
        expect(harness.ui.pendingConfirmation?.toolName).toBe("run_shell");
        expect(harness.ui.pendingConfirmation?.args).toEqual({ command: "subagent-1-cmd" });
        expect(settled).toEqual([]);

        // Resolve 1st confirmation (approve) -> advances to 2nd (and queues followUpPromise at tail)
        harness.ui.resolveConfirmation(true);
        await expect(p1).resolves.toBe(true);
        await flush();

        expect(settled).toEqual([{ id: "sa-1", approved: true }]);
        expect(harness.ui.pendingConfirmation?.toolName).toBe("write_file");
        expect(harness.ui.pendingConfirmation?.targetDir).toBe("/outside");

        // Resolve 2nd confirmation (reject) -> advances to 3rd (followUpPromise)
        harness.ui.resolveConfirmation(false);
        await expect(p2).resolves.toBe(false);
        await flush();

        expect(settled).toEqual([
            { id: "sa-1", approved: true },
            { id: "sa-2", approved: false },
        ]);
        expect(harness.ui.pendingConfirmation?.toolName).toBe("delete_file");

        // Resolve 3rd confirmation (approve) -> queue becomes empty
        harness.ui.resolveConfirmation(true);
        await expect(followUpPromise).resolves.toBe(true);
        await flush();

        expect(settled).toEqual([
            { id: "sa-1", approved: true },
            { id: "sa-2", approved: false },
            { id: "main", approved: true },
        ]);
        expect(harness.ui.pendingConfirmation).toBeNull();
    });

    it("rejects remaining queued confirmations on UIProvider unmount", async () => {
        const harness = await mountUIProvider();

        const p1 = globalRequestToolConfirmation!(
            "run_shell",
            { command: "cmd-1" },
            makePreview("Cmd 1")
        );
        const p2 = globalRequestToolConfirmation!(
            "write_file",
            { filePath: "f2.ts" },
            makePreview("File 2")
        );

        await flush();
        expect(harness.ui.pendingConfirmation?.toolName).toBe("run_shell");

        harness.unmount();
        await flush();

        expect(globalRequestToolConfirmation).toBeUndefined();
        await expect(p1).resolves.toBe(false);
        await expect(p2).resolves.toBe(false);
    });

    it("integrates with ToolRegistry.dispatch across concurrent subagent tool calls and abort signals", async () => {
        const harness = await mountUIProvider();
        const registry = new ToolRegistry();
        registry.register(
            defineTool({
                name: "guarded_action",
                description: "Test guarded tool",
                parameters: {
                    type: "object",
                    properties: { label: { type: "string" } },
                    required: ["label"],
                },
                guard: (args) => ({
                    action: "confirm",
                    reason: `Confirm ${args.label}`,
                    forceConfirm: true,
                }),
                handler: async (args) => ({
                    content: `executed:${args.label}`,
                    status: "success",
                }),
            })
        );

        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const controllerC = new AbortController();

        const resAPromise = registry.dispatch(
            "guarded_action",
            { label: "subagent-A" },
            { agentId: "sa-1", signal: controllerA.signal },
            globalRequestToolConfirmation
        );
        const resBPromise = registry.dispatch(
            "guarded_action",
            { label: "subagent-B" },
            { agentId: "sa-2", signal: controllerB.signal },
            globalRequestToolConfirmation
        );
        const resCPromise = registry.dispatch(
            "guarded_action",
            { label: "subagent-C" },
            { agentId: "sa-3", signal: controllerC.signal },
            globalRequestToolConfirmation
        );

        await flush();
        expect(harness.ui.pendingConfirmation?.reason).toBe("Confirm subagent-A");

        // Subagent B aborts while waiting in the queue
        controllerB.abort();
        const resB = await resBPromise;
        expect(resB.status).toBe("denied");

        // Subagent A is still active on screen; approve it -> advances directly to Subagent C
        expect(harness.ui.pendingConfirmation?.reason).toBe("Confirm subagent-A");
        harness.ui.resolveConfirmation(true);
        const resA = await resAPromise;
        expect(resA).toMatchObject({ status: "success", content: "executed:subagent-A" });

        await flush();
        expect(harness.ui.pendingConfirmation?.reason).toBe("Confirm subagent-C");

        // Deny Subagent C
        harness.ui.resolveConfirmation(false);
        const resC = await resCPromise;
        expect(resC.status).toBe("denied");

        await flush();
        expect(harness.ui.pendingConfirmation).toBeNull();
    });
});

describe("UIProvider user question queue and modal serialization", () => {
    it("resolves questions in FIFO order, handles abort while queued, and cleans up on unmount", async () => {
        const harness = await mountUIProvider();
        expect(harness.ui.pendingUserQuestion).toBeNull();
        expect(harness.ui.activeModal).toBeNull();
        expect(globalRequestUserInput).toBe(harness.ui.requestUserInput);

        const controller2 = new AbortController();
        const p1 = harness.ui.requestUserInput({
            questions: [{ id: "q1", header: "Q1", question: "First?" }],
        });
        const p2 = harness.ui.requestUserInput(
            { questions: [{ id: "q2", header: "Q2", question: "Second?" }] },
            controller2.signal
        );
        const p3 = harness.ui.requestUserInput({
            questions: [{ id: "q3", header: "Q3", question: "Third?" }],
        });

        await flush();
        expect(harness.ui.activeModal).toBe("question");
        expect(harness.ui.pendingUserQuestion?.questions[0]?.id).toBe("q1");

        // Abort q2 while waiting in queue
        controller2.abort();
        await expect(p2).resolves.toEqual({ status: "cancelled", reason: "Aborted" });
        expect(harness.ui.pendingUserQuestion?.questions[0]?.id).toBe("q1");

        // Resolve q1 -> advances to q3
        harness.ui.resolveUserQuestion({
            status: "answered",
            answers: [{ questionId: "q1", selected: [], customText: "ans1" }],
        });
        await expect(p1).resolves.toEqual({
            status: "answered",
            answers: [{ questionId: "q1", selected: [], customText: "ans1" }],
        });

        await flush();
        expect(harness.ui.pendingUserQuestion?.questions[0]?.id).toBe("q3");

        // Unmount cancels remaining q3
        harness.unmount();
        await flush();
        expect(globalRequestUserInput).toBeUndefined();
        await expect(p3).resolves.toEqual({ status: "cancelled", reason: "UI unmounted" });
    });

    it("never preempts an active question when a background confirmation arrives, and vice versa", async () => {
        const harness = await mountUIProvider();

        // 1. Question arrives first -> holds activeModal === "question"
        const qPromise = harness.ui.requestUserInput({
            questions: [{ id: "q1", header: "Auth", question: "Auth method?" }],
        });
        await flush();
        expect(harness.ui.activeModal).toBe("question");

        // Background subagent confirmation arrives -> queued without preempting the question
        const cPromise = globalRequestToolConfirmation!(
            "run_shell",
            { command: "echo hi" },
            makePreview("Run echo")
        );
        await flush();
        expect(harness.ui.activeModal).toBe("question");
        expect(harness.ui.pendingUserQuestion?.questions[0]?.id).toBe("q1");
        expect(harness.ui.pendingConfirmation?.toolName).toBe("run_shell");

        // Resolve question -> activeModal transitions to "confirmation"
        harness.ui.resolveUserQuestion({
            status: "answered",
            answers: [{ questionId: "q1", selected: [], customText: "JWT" }],
        });
        await expect(qPromise).resolves.toMatchObject({ status: "answered" });
        await flush();
        expect(harness.ui.activeModal).toBe("confirmation");
        expect(harness.ui.pendingUserQuestion).toBeNull();

        // Another question arrives while confirmation is active -> confirmation keeps activeModal
        const q2Promise = harness.ui.requestUserInput({
            questions: [{ id: "q2", header: "DB", question: "Which DB?" }],
        });
        await flush();
        expect(harness.ui.activeModal).toBe("confirmation");

        // Resolve confirmation -> transitions to q2
        harness.ui.resolveConfirmation(true);
        await expect(cPromise).resolves.toBe(true);
        await flush();
        expect(harness.ui.activeModal).toBe("question");
        expect(harness.ui.pendingUserQuestion?.questions[0]?.id).toBe("q2");

        harness.ui.resolveUserQuestion({ status: "cancelled" });
        await expect(q2Promise).resolves.toEqual({ status: "cancelled" });
        await flush();
        expect(harness.ui.activeModal).toBeNull();
    });
});

describe("UIProvider streamStartTime lifecycle", () => {
    it("tracks streamStartTime when isStreaming transitions and preserves it on redundant calls", async () => {
        const harness = await mountUIProvider();

        expect(harness.ui.isStreaming).toBe(false);
        expect(harness.ui.streamStartTime).toBeNull();

        const before = Date.now();
        harness.ui.setIsStreaming(true);
        await flush();

        expect(harness.ui.isStreaming).toBe(true);
        expect(typeof harness.ui.streamStartTime).toBe("number");
        const startTime = harness.ui.streamStartTime!;
        expect(startTime).toBeGreaterThanOrEqual(before);

        // Calling setIsStreaming(true) again should NOT change streamStartTime
        await new Promise((r) => setTimeout(r, 20));
        harness.ui.setIsStreaming(true);
        await flush();

        expect(harness.ui.streamStartTime).toBe(startTime);

        // Calling setIsStreaming(false) resets both
        harness.ui.setIsStreaming(false);
        await flush();

        expect(harness.ui.isStreaming).toBe(false);
        expect(harness.ui.streamStartTime).toBeNull();

        // Global setter also manages streamStartTime
        setGlobalIsStreaming(true);
        await flush();

        expect(harness.ui.isStreaming).toBe(true);
        expect(typeof harness.ui.streamStartTime).toBe("number");

        setGlobalIsStreaming(false);
        await flush();

        expect(harness.ui.isStreaming).toBe(false);
        expect(harness.ui.streamStartTime).toBeNull();
    });
});

