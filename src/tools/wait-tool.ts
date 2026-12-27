import { defineTool } from "./define.js";
import type { ToolSpec, ToolResult, ToolContext } from "./types.js";
import { taskManager } from "./shell/ShellTaskManager.js";

const MAX_WAIT_SECONDS = 3600;

const AFTER_ACTIONS = ["shell_status", "list_shell"] as const;
type AfterAction = (typeof AFTER_ACTIONS)[number];

interface AfterActionArgs {
    action: AfterAction;
    task_id?: string | undefined;
}

async function runAfterAction(after: AfterActionArgs, ctx?: ToolContext): Promise<string> {
    switch (after.action) {
        case "shell_status":
            return taskManager.checkTask(after.task_id!, ctx?.agentId);
        case "list_shell": {
            const callerOwner = ctx?.agentId;
            const ownerFilter = callerOwner && callerOwner !== "main" ? callerOwner : undefined;
            return taskManager.listTasks(ownerFilter);
        }
    }
}

export const waitTool: ToolSpec = defineTool({
    name: "wait",
    description: "Pauses for the specified number of seconds, pausing the agent loop. Optionally runs a read-only check after the wait finishes (e.g. checking a background shell task's status — wakes early if the watched task exits). Use this instead of polling in a tight loop.",
    parameters: {
        type: "object",
        properties: {
            seconds: {
                type: "number",
                description: "How many seconds to wait. Must be positive; values over 3600 are capped at 3600."
            },
            after: {
                type: "object",
                description: "Optional read-only action to run after the wait completes.",
                properties: {
                    action: {
                        type: "string",
                        enum: [...AFTER_ACTIONS],
                        description: "The action to run: 'shell_status' (check a background shell task's status), 'list_shell' (list shell tasks)."
                    },
                    task_id: {
                        type: "string",
                        description: "The shell task ID. Required when action is 'shell_status'."
                    }
                },
                required: ["action"]
            }
        },
        required: ["seconds"]
    },
    tags: ["agent"],
    handler: async (args, ctx): Promise<ToolResult> => {
        // Validate everything before sleeping so bad args fail fast.
        const seconds = typeof args.seconds === "number" ? args.seconds : Number(args.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) {
            return {
                content: "Error: 'seconds' must be a positive number.",
                status: "error",
            };
        }

        let after: AfterActionArgs | undefined;
        if (args.after !== undefined && args.after !== null) {
            let raw = args.after as any;
            if (typeof raw === "string") {
                try {
                    raw = JSON.parse(raw);
                } catch {
                    return {
                        content: "Error: Failed to parse 'after' argument as JSON.",
                        status: "error",
                    };
                }
            }
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
                return {
                    content: "Error: 'after' must be an object.",
                    status: "error",
                };
            }
            if (!AFTER_ACTIONS.includes(raw.action)) {
                return {
                    content: `Error: Invalid after action '${raw.action}'. Supported: ${AFTER_ACTIONS.join(", ")}.`,
                    status: "error",
                };
            }
            if (raw.action === "shell_status" && (typeof raw.task_id !== "string" || !raw.task_id.trim())) {
                return {
                    content: "Error: 'task_id' is required when the after action is 'shell_status'.",
                    status: "error",
                };
            }
            // Validate the task ID up front so a bad one fails fast, before the wait.
            if (raw.action === "shell_status" && typeof raw.task_id === "string") {
                const preflight = taskManager.checkTask(raw.task_id, ctx?.agentId);
                if (preflight.startsWith("Error:")) {
                    return { content: preflight, status: "error" };
                }
            }
            after = {
                action: raw.action,
                task_id: typeof raw.task_id === "string" ? raw.task_id : undefined,
            };
        }

        const effectiveSeconds = Math.min(seconds, MAX_WAIT_SECONDS);
        const clamped = seconds > MAX_WAIT_SECONDS;
        const watchedTaskId = after?.action === "shell_status" ? after.task_id : undefined;

        if (watchedTaskId) {
            const existingTask = taskManager.getTask(watchedTaskId);
            if (!existingTask || existingTask.status !== "running") {
                const actionOutput = await runAfterAction(after!, ctx);
                return {
                    content: `Waited 0 seconds (task '${watchedTaskId}' already finished).\n\nAfter action '${after!.action}':\n${actionOutput}`,
                    status: "success",
                };
            }
        }

        const startMs = Date.now();
        const waitOutcome = await new Promise<{ aborted: boolean; completedEarly: boolean; elapsedMs: number }>((resolve) => {
            const signal = ctx?.signal;
            if (signal?.aborted) {
                resolve({ aborted: true, completedEarly: false, elapsedMs: 0 });
                return;
            }

            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            let unsubscribeTask: (() => void) | undefined;

            const finish = (aborted: boolean, completedEarly: boolean) => {
                if (settled) return;
                settled = true;
                if (timer !== undefined) clearTimeout(timer);
                unsubscribeTask?.();
                signal?.removeEventListener("abort", onAbort);
                resolve({ aborted, completedEarly, elapsedMs: Date.now() - startMs });
            };

            const onAbort = () => finish(true, false);
            signal?.addEventListener("abort", onAbort, { once: true });
            // Re-check after subscribing: an abort that fired between the
            // check above and subscription must not be missed.
            if (signal?.aborted) {
                finish(true, false);
                return;
            }

            if (watchedTaskId) {
                const checkTaskDone = () => {
                    const task = taskManager.getTask(watchedTaskId);
                    if (!task || task.status !== "running") {
                        finish(false, true);
                    }
                };
                unsubscribeTask = taskManager.subscribe(checkTaskDone);
                // Re-check after subscribing in case the task finished before the listener attached.
                checkTaskDone();
                if (settled) return;
            }

            timer = setTimeout(() => {
                finish(false, false);
            }, effectiveSeconds * 1000);
        });

        if (waitOutcome.aborted || ctx?.signal?.aborted) {
            return {
                content: "Wait cancelled by user.",
                status: "denied",
            };
        }

        let content: string;
        if (waitOutcome.completedEarly && watchedTaskId) {
            const waitedSec = Number((waitOutcome.elapsedMs / 1000).toFixed(2));
            content = `Waited ${waitedSec} second${waitedSec === 1 ? "" : "s"} (task '${watchedTaskId}' finished early).`;
        } else {
            content = `Waited ${effectiveSeconds} second${effectiveSeconds === 1 ? "" : "s"}.`;
            if (clamped) {
                content += ` (Requested ${seconds}s, capped at ${MAX_WAIT_SECONDS}s.)`;
            }
        }
        if (after) {
            content += `\n\nAfter action '${after.action}':\n${await runAfterAction(after, ctx)}`;
        }

        return { content, status: "success" };
    },
});
