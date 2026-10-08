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
    description: "Pauses for the specified number of seconds, pausing the agent loop. Optionally runs a read-only check after the wait finishes (e.g. checking a background shell task's status). Use this instead of polling in a tight loop.",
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

        const wasAborted = await new Promise<boolean>((resolve) => {
            const signal = ctx?.signal;
            if (signal?.aborted) {
                resolve(true);
                return;
            }
            let timer: ReturnType<typeof setTimeout> | undefined;
            const onAbort = () => {
                if (timer !== undefined) clearTimeout(timer);
                resolve(true);
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            // Re-check after subscribing: an abort that fired between the
            // check above and subscription must not be missed.
            if (signal?.aborted) {
                signal.removeEventListener("abort", onAbort);
                resolve(true);
                return;
            }
            timer = setTimeout(() => {
                signal?.removeEventListener("abort", onAbort);
                resolve(false);
            }, effectiveSeconds * 1000);
        });

        if (wasAborted || ctx?.signal?.aborted) {
            return {
                content: "Wait cancelled by user.",
                status: "denied",
            };
        }

        let content = `Waited ${effectiveSeconds} second${effectiveSeconds === 1 ? "" : "s"}.`;
        if (clamped) {
            content += ` (Requested ${seconds}s, capped at ${MAX_WAIT_SECONDS}s.)`;
        }
        if (after) {
            content += `\n\nAfter action '${after.action}':\n${await runAfterAction(after, ctx)}`;
        }

        return { content, status: "success" };
    },
});
