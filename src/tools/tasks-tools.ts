import { defineTool } from "./define.js";
import type { ToolSpec, ToolResult } from "./types.js";
import getToolPreview from "./utils/getToolPreview.js";
import { randomUUID } from "crypto";
import type { Task, TaskStatus } from "../helpers/types.js";
import { TASK_STATUSES } from "../helpers/types.js";
import { sessionStore } from "../state/SessionProvider.js";

/**
 * Fields a model is allowed to change on an existing task.
 * `id` / `createdAt` are deliberately excluded — rewriting an id breaks every
 * lookup keyed by it (tool transcript, compaction summary, session restore).
 */
export const UPDATABLE_TASK_FIELDS = ["status", "name", "description"] as const;

const UPDATABLE_FIELDS_TEXT = UPDATABLE_TASK_FIELDS.join(", ");

/** Fields accepted when creating a task. */
export const CREATABLE_TASK_FIELDS = ["name", "description"] as const;

/**
 * Common model slips normalized to canonical statuses. Keys are compared
 * after lower-casing and collapsing whitespace/dashes into underscores.
 */
const STATUS_ALIASES: Record<string, TaskStatus> = {
    pending: "pending",
    todo: "pending",
    not_started: "pending",
    open: "pending",
    in_progress: "in-progress",
    active: "in-progress",
    started: "in-progress",
    working: "in-progress",
    completed: "completed",
    complete: "completed",
    done: "completed",
    finished: "completed",
};

export type TaskUpdateParseResult =
    | { ok: true; updates: Partial<Task> }
    | { ok: false; error: string };

export type ParseResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: string };

/** A task as requested by the model — the fields of a not-yet-created task. */
export type TaskCreateInput = {
    name: string;
    description: string;
};

/** A task change as requested by the model — the id of the target plus the fields. */
export type TaskUpdateInput = {
    id: string;
    updates: Partial<Task>;
};

function normalizeStatus(raw: unknown): { ok: true; status: TaskStatus } | { ok: false; error: string } {
    if (typeof raw !== "string") {
        return {
            ok: false,
            error: `status must be a string. Valid statuses: ${TASK_STATUSES.join(", ")}.`,
        };
    }
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) {
        return {
            ok: false,
            error: `status must not be empty. Valid statuses: ${TASK_STATUSES.join(", ")}.`,
        };
    }
    const status = STATUS_ALIASES[key];
    if (!status) {
        return {
            ok: false,
            error: `Invalid status "${raw}". Valid statuses: ${TASK_STATUSES.join(", ")}.`,
        };
    }
    return { ok: true, status };
}

/**
 * Validates the `updates` payload of `update_task`.
 *
 * The model is not trusted to send a well-formed object: it may send a bare
 * string, an array, unknown keys, or a misspelled status. Every one of those
 * used to be merged straight into the stored task.
 */
export function parseTaskUpdates(raw: unknown): TaskUpdateParseResult {
    if (raw === undefined || raw === null) {
        return {
            ok: false,
            error: `updates is required. Allowed fields: ${UPDATABLE_FIELDS_TEXT}.`,
        };
    }

    let value = raw;
    if (typeof value === "string") {
        try {
            value = JSON.parse(value);
        } catch {
            return {
                ok: false,
                error: `updates must be an object with fields: ${UPDATABLE_FIELDS_TEXT}.`,
            };
        }
    }

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return {
            ok: false,
            error: `updates must be an object with fields: ${UPDATABLE_FIELDS_TEXT}.`,
        };
    }

    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
        return {
            ok: false,
            error: `updates must contain at least one field: ${UPDATABLE_FIELDS_TEXT}.`,
        };
    }

    const unknownFields = entries
        .map(([key]) => key)
        .filter((key) => !(UPDATABLE_TASK_FIELDS as readonly string[]).includes(key));
    if (unknownFields.length > 0) {
        return {
            ok: false,
            error: `Unknown field(s): ${unknownFields.join(", ")}. Allowed fields: ${UPDATABLE_FIELDS_TEXT}.`,
        };
    }

    const updates: Partial<Task> = {};
    for (const [key, fieldValue] of entries) {
        if (key === "status") {
            const parsed = normalizeStatus(fieldValue);
            if (!parsed.ok) return { ok: false, error: parsed.error };
            updates.status = parsed.status;
            continue;
        }
        if (key === "name") {
            if (typeof fieldValue !== "string" || !fieldValue.trim()) {
                return { ok: false, error: "name must be a non-empty string." };
            }
            updates.name = fieldValue.trim();
            continue;
        }
        if (typeof fieldValue !== "string") {
            return { ok: false, error: `${key} must be a string.` };
        }
        updates.description = fieldValue.trim();
    }

    return { ok: true, updates };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates one entry of a `tasks` array for `create_tasks`.
 * Accepts `{ name, description }`.
 */
export function parseTaskCreateInput(raw: unknown, label = "task"): ParseResult<TaskCreateInput> {
    if (!isPlainObject(raw)) {
        return { ok: false, error: `${label} must be an object with fields: ${CREATABLE_TASK_FIELDS.join(", ")}.` };
    }

    const unknownFields = Object.keys(raw).filter(
        (key) => !(CREATABLE_TASK_FIELDS as readonly string[]).includes(key)
    );
    if (unknownFields.length > 0) {
        return {
            ok: false,
            error: `Unknown field(s) in ${label}: ${unknownFields.join(", ")}. Allowed fields: ${CREATABLE_TASK_FIELDS.join(", ")}.`,
        };
    }

    const name = raw.name;
    if (typeof name !== "string" || !name.trim()) {
        return { ok: false, error: `${label}.name is required and must be a non-empty string.` };
    }

    const description = raw.description;
    if (description !== undefined && typeof description !== "string") {
        return { ok: false, error: `${label}.description must be a string.` };
    }

    return {
        ok: true,
        value: {
            name: name.trim(),
            description: typeof description === "string" ? description.trim() : "",
        },
    };
}

/**
 * Validates one entry of a `tasks` array for `update_tasks`.
 * Accepts the flat form `{ id, status, description }` and the nested form
 * `{ id, updates: { status } }`.
 */
export function parseTaskUpdateInput(raw: unknown, label = "task"): ParseResult<TaskUpdateInput> {
    if (!isPlainObject(raw)) {
        return {
            ok: false,
            error: `${label} must be an object with an "id" and fields: ${UPDATABLE_FIELDS_TEXT}.`,
        };
    }

    const id = raw.id;
    if (typeof id !== "string" || !id.trim()) {
        return { ok: false, error: `${label}.id is required and must be a non-empty string.` };
    }
    const trimmedId = id.trim();

    let fieldsRaw: unknown;
    if ("updates" in raw) {
        const extraKeys = Object.keys(raw).filter(k => k !== "id" && k !== "updates");
        if (extraKeys.length > 0) {
            return {
                ok: false,
                error: `${label}: Cannot combine "updates" with sibling field(s): ${extraKeys.join(", ")}. Put all fields directly on the task object.`,
            };
        }
        fieldsRaw = raw.updates;
    } else {
        const flat: Record<string, unknown> = {};
        for (const key of Object.keys(raw)) {
            if (key === "id") continue;
            flat[key] = raw[key];
        }
        fieldsRaw = flat;
    }

    const parsed = parseTaskUpdates(fieldsRaw);
    if (!parsed.ok) {
        return { ok: false, error: `${label}: ${parsed.error}` };
    }

    return { ok: true, value: { id: trimmedId, updates: parsed.updates } };
}

/**
 * Validates a whole `tasks` array. Every entry must be valid — a batch is
 * applied atomically, so one bad entry must not leave half the list applied.
 */
export function parseTaskBatch<T>(
    raw: unknown,
    parseItem: (item: unknown, label: string) => ParseResult<T>,
    label = "task"
): ParseResult<T[]> {
    if (!Array.isArray(raw)) {
        return { ok: false, error: `"tasks" must be an array of objects.` };
    }
    if (raw.length === 0) {
        return { ok: false, error: `"tasks" must contain at least one ${label}.` };
    }

    const parsed: T[] = [];
    for (let i = 0; i < raw.length; i++) {
        const result = parseItem(raw[i], `${label}[${i}]`);
        if (!result.ok) return { ok: false, error: result.error };
        parsed.push(result.value);
    }
    return { ok: true, value: parsed };
}

export async function createTasks(inputs: TaskCreateInput[]): Promise<Task[] | null> {
    const session = sessionStore.getSnapshot();
    if (!session) return null;

    const now = new Date().toISOString();
    const created: Task[] = inputs.map(input => ({
        id: randomUUID().slice(0, 8),
        name: input.name,
        description: input.description,
        status: "pending",
        createdAt: now,
        updatedAt: now,
    }));

    sessionStore.updateSession(prev => {
        const current = prev ?? session;
        return { ...current, tasks: [...current.tasks, ...created] };
    });

    return created;
}

/**
 * Applies a batch of task updates atomically: either every listed task is
 * updated, or none is. Unknown ids are reported before anything is written.
 */
export async function applyTaskUpdates(
    items: TaskUpdateInput[]
): Promise<{ ok: true; updated: Array<{ task: Task; previousStatus: TaskStatus }> } | { ok: false; error: string }> {
    const session = sessionStore.getSnapshot();
    if (!session) {
        return { ok: false, error: "Could not update tasks: no active session." };
    }

    const seen = new Set<string>();
    for (const item of items) {
        if (seen.has(item.id)) {
            return { ok: false, error: `Duplicate task id in "tasks": ${item.id}.` };
        }
        seen.add(item.id);
    }

    const existingIds = new Set(session.tasks.map(t => t.id));
    const missing = items.filter(item => !existingIds.has(item.id)).map(item => item.id);
    if (missing.length > 0) {
        return {
            ok: false,
            error: `Task not found: ${missing.join(", ")}. Call get_tasks to see the current task ids.`,
        };
    }

    const updatesById = new Map(items.map(item => [item.id, item.updates]));
    const updated: Array<{ task: Task; previousStatus: TaskStatus }> = [];

    sessionStore.updateSession(prev => {
        const current = prev ?? session;
        const tasks = current.tasks.map((t) => {
            const updates = updatesById.get(t.id);
            if (!updates) return t;
            const next: Task = {
                ...t,
                ...updates,
                // Identity and creation time are never model-writable.
                id: t.id,
                createdAt: t.createdAt,
                updatedAt: new Date().toISOString(),
            };
            updated.push({ task: next, previousStatus: t.status });
            return next;
        });
        return { ...current, tasks };
    });

    return { ok: true, updated };
}

export function parseTaskIds(raw: unknown): ParseResult<string[]> {
    if (!Array.isArray(raw)) {
        return { ok: false, error: `"ids" must be an array of task id strings.` };
    }
    if (raw.length === 0) {
        return { ok: false, error: `"ids" must contain at least one task id.` };
    }

    const ids: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (typeof item !== "string" || !item.trim()) {
            return { ok: false, error: `id[${i}] must be a non-empty string.` };
        }
        const trimmed = item.trim();
        if (seen.has(trimmed)) {
            return { ok: false, error: `Duplicate task id in "ids": ${trimmed}.` };
        }
        seen.add(trimmed);
        ids.push(trimmed);
    }

    return { ok: true, value: ids };
}

/**
 * Deletes a batch of tasks atomically: either every listed task is removed,
 * or none is. Unknown ids are reported before anything is written.
 */
export async function deleteTasks(
    ids: string[]
): Promise<{ ok: true; deleted: Task[] } | { ok: false; error: string }> {
    const session = sessionStore.getSnapshot();
    if (!session) {
        return { ok: false, error: "Could not delete tasks: no active session." };
    }

    const seen = new Set<string>();
    for (const id of ids) {
        if (seen.has(id)) {
            return { ok: false, error: `Duplicate task id in "ids": ${id}.` };
        }
        seen.add(id);
    }

    const existingIds = new Set(session.tasks.map(t => t.id));
    const missing = ids.filter(id => !existingIds.has(id));
    if (missing.length > 0) {
        return {
            ok: false,
            error: `Task not found: ${missing.join(", ")}. Call get_tasks to see the current task ids.`,
        };
    }

    const idsToDelete = new Set(ids);
    const deleted: Task[] = [];

    sessionStore.updateSession(prev => {
        const current = prev ?? session;
        const remaining: Task[] = [];
        for (const t of current.tasks) {
            if (idsToDelete.has(t.id)) {
                deleted.push(t);
            } else {
                remaining.push(t);
            }
        }
        return { ...current, tasks: remaining };
    });

    return { ok: true, deleted };
}

export async function getTasks(): Promise<Task[]> {
    return sessionStore.getSnapshot()?.tasks ?? [];
}

/** The full task list as it stands right now — used for the UI snapshot. */
function currentTaskList(): Task[] {
    return sessionStore.getSnapshot()?.tasks ?? [];
}

export const createTasksTool: ToolSpec = defineTool({
    name: "create_tasks",
    description:
        "Creates one or more progress-tracking tasks for the current session. Pass \"tasks\": [{ name, description? }, ...]. All entries are validated together — if any entry is invalid, none are created.",
    parameters: {
        type: "object",
        properties: {
            tasks: {
                type: "array",
                description: "One or more tasks to create. Each item needs a name and optional description.",
                items: {
                    type: "object",
                    properties: {
                        name: { type: "string", description: "The name of the task" },
                        description: { type: "string", description: "The description of the task — what the step actually involves" },
                    },
                    required: ["name"],
                    additionalProperties: false,
                },
            },
        },
        required: ["tasks"],
    },
    tags: ["task"],
    preview: (args) => getToolPreview("create_tasks", args),
    handler: async (args): Promise<ToolResult> => {
        const rawTasks = (args as { tasks?: unknown } | undefined)?.tasks;
        if (rawTasks === undefined || rawTasks === null) {
            return {
                content: "\"tasks\" is required. Pass \"tasks\": [{ name, description? }, ...].",
                status: "error",
            };
        }

        const extraKeys = Object.keys(args ?? {}).filter(k => k !== "tasks");
        if (extraKeys.length > 0) {
            return {
                content: `Unknown argument(s): ${extraKeys.join(", ")}. Pass only "tasks": [{ name, description? }, ...].`,
                status: "error",
            };
        }

        const parsed = parseTaskBatch(rawTasks, parseTaskCreateInput, "task");
        if (!parsed.ok) {
            return { content: parsed.error, status: "error" };
        }

        const created = await createTasks(parsed.value);
        if (!created) {
            return {
                content: "Could not create tasks: no active session.",
                status: "error",
            };
        }

        return {
            content: JSON.stringify(created),
            status: "success",
            metadata: {
                tasks: currentTaskList(),
                created,
                ...(created.length === 1 ? { task: created[0] } : {}),
            },
        };
    },
});

export const updateTasksTool: ToolSpec = defineTool({
    name: "update_tasks",
    description:
        "Updates one or more existing tasks atomically. Pass \"tasks\": [{ id, status?, name?, description? }, ...]. Allowed update fields: status, name, description. If any entry is invalid or an id is unknown, none are applied.",
    parameters: {
        type: "object",
        properties: {
            tasks: {
                type: "array",
                description: "One or more tasks to update. Each item needs the task id and at least one field to change.",
                items: {
                    type: "object",
                    properties: {
                        id: { type: "string", description: "The id of the task to update" },
                        status: {
                            type: "string",
                            enum: [...TASK_STATUSES],
                            description: "New status of the task",
                        },
                        name: { type: "string", description: "New name of the task" },
                        description: { type: "string", description: "New description of the task" },
                    },
                    required: ["id"],
                    additionalProperties: false,
                },
            },
        },
        required: ["tasks"],
    },
    tags: ["task"],
    preview: (args) => getToolPreview("update_tasks", args),
    handler: async (args): Promise<ToolResult> => {
        const rawTasks = (args as { tasks?: unknown } | undefined)?.tasks;
        if (rawTasks === undefined || rawTasks === null) {
            return {
                content: "\"tasks\" is required. Pass \"tasks\": [{ id, status?, name?, description? }, ...].",
                status: "error",
            };
        }

        const extraKeys = Object.keys(args ?? {}).filter(k => k !== "tasks");
        if (extraKeys.length > 0) {
            return {
                content: `Unknown argument(s): ${extraKeys.join(", ")}. Pass only "tasks": [{ id, status?, name?, description? }, ...].`,
                status: "error",
            };
        }

        const parsed = parseTaskBatch(rawTasks, parseTaskUpdateInput, "task");
        if (!parsed.ok) {
            return { content: parsed.error, status: "error" };
        }

        const result = await applyTaskUpdates(parsed.value);
        if (!result.ok) {
            return { content: result.error, status: "error" };
        }

        const updatedTasks = result.updated.map(entry => entry.task);
        return {
            content: JSON.stringify(updatedTasks),
            status: "success",
            metadata: {
                tasks: currentTaskList(),
                updated: updatedTasks,
                ...(updatedTasks.length === 1
                    ? {
                        task: updatedTasks[0],
                        previousStatus: result.updated[0]?.previousStatus,
                    }
                    : {}),
            },
        };
    },
});

export const deleteTasksTool: ToolSpec = defineTool({
    name: "delete_tasks",
    description:
        "Removes one or more obsolete or superseded tasks atomically. Pass \"ids\": [\"<task-id>\", ...]. If any id is unknown or invalid, none are removed.",
    parameters: {
        type: "object",
        properties: {
            ids: {
                type: "array",
                description: "One or more task ids to remove.",
                items: { type: "string", description: "The id of a task to remove" },
            },
        },
        required: ["ids"],
    },
    tags: ["task"],
    preview: (args) => getToolPreview("delete_tasks", args),
    handler: async (args): Promise<ToolResult> => {
        const rawIds = (args as { ids?: unknown } | undefined)?.ids;
        if (rawIds === undefined || rawIds === null) {
            return {
                content: "\"ids\" is required. Pass \"ids\": [\"<task-id>\", ...].",
                status: "error",
            };
        }

        const extraKeys = Object.keys(args ?? {}).filter(k => k !== "ids");
        if (extraKeys.length > 0) {
            return {
                content: `Unknown argument(s): ${extraKeys.join(", ")}. Pass only "ids": ["<task-id>", ...].`,
                status: "error",
            };
        }

        const parsed = parseTaskIds(rawIds);
        if (!parsed.ok) {
            return { content: parsed.error, status: "error" };
        }

        const result = await deleteTasks(parsed.value);
        if (!result.ok) {
            return { content: result.error, status: "error" };
        }

        return {
            content: JSON.stringify(result.deleted),
            status: "success",
            metadata: {
                tasks: currentTaskList(),
                deleted: result.deleted,
                ...(result.deleted.length === 1 ? { task: result.deleted[0] } : {}),
            },
        };
    },
});

export const getTasksTool: ToolSpec = defineTool({
    name: "get_tasks",
    description: "Gets all tasks for the current session.",
    parameters: { type: "object", properties: {}, required: [] },
    tags: ["task", "read"],
    preview: (args) => getToolPreview("get_tasks", args),
    handler: async (): Promise<ToolResult> => {
        const tasks = await getTasks();
        return {
            content: JSON.stringify(tasks),
            status: "success",
            metadata: { tasks },
        };
    },
});

export const allTaskTools: ToolSpec[] = [createTasksTool, updateTasksTool, deleteTasksTool, getTasksTool];
