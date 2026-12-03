import type { Task, TaskStatus } from "../helpers/types.js";

/** Status colors shared by the task panel and the task tool transcript lines. */
export const TASK_STATUS_COLORS: Record<TaskStatus, string> = {
    pending: "yellow",
    "in-progress": "cyan",
    completed: "green",
};

/** Status glyphs shared by the task panel and the task list block. */
export const TASK_STATUS_GLYPHS: Record<TaskStatus, string> = {
    pending: "○",
    "in-progress": "◐",
    completed: "✓",
};

export function taskStatusColor(status: string | undefined): string {
    return (TASK_STATUS_COLORS as Record<string, string>)[status ?? ""] ?? "gray";
}

export function taskStatusGlyph(status: string | undefined): string {
    return (TASK_STATUS_GLYPHS as Record<string, string>)[status ?? ""] ?? "?";
}

export function countTasksByStatus(tasks: Task[]): Record<TaskStatus, number> {
    const counts: Record<TaskStatus, number> = {
        pending: 0,
        "in-progress": 0,
        completed: 0,
    };
    for (const task of tasks) {
        if (task.status in counts) {
            counts[task.status] += 1;
        }
    }
    return counts;
}

/** "5 tasks · 1 in progress · 2 pending · 2 completed" */
export function summarizeTasks(tasks: Task[]): string {
    if (tasks.length === 0) return "no tasks";

    const counts = countTasksByStatus(tasks);
    const parts: string[] = [`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`];
    if (counts["in-progress"] > 0) parts.push(`${counts["in-progress"]} in progress`);
    if (counts.pending > 0) parts.push(`${counts.pending} pending`);
    if (counts.completed > 0) parts.push(`${counts.completed} completed`);
    return parts.join(" · ");
}

/** Active work first, then queued work, then settled work. */
const STATUS_ORDER: Record<TaskStatus, number> = {
    "in-progress": 0,
    pending: 1,
    completed: 2,
};

/** Sorts tasks for display: in-progress → pending → completed. */
export function sortTasksForDisplay(tasks: Task[]): Task[] {
    return [...tasks].sort((a, b) => {
        const order = STATUS_ORDER as Record<string, number>;
        const rank = (order[a.status] ?? 3) - (order[b.status] ?? 3);
        if (rank !== 0) return rank;
        return (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
    });
}

export function isTaskToolName(name: string): boolean {
    return (
        name === "create_tasks" ||
        name === "update_tasks" ||
        name === "delete_tasks" ||
        name === "get_tasks" ||
        name === "create_task" ||
        name === "update_task"
    );
}

export function isUpdateTaskToolName(name: string): boolean {
    return name === "update_tasks" || name === "update_task";
}

export function isDeleteTaskToolName(name: string): boolean {
    return name === "delete_tasks";
}

export function parseStringArrayArg(raw: unknown): string[] | null {
    let arr: unknown = raw;
    if (typeof arr === "string") {
        try {
            arr = JSON.parse(arr);
        } catch {
            return null;
        }
    }
    if (!Array.isArray(arr)) return null;
    return arr
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map(v => v.trim());
}

export function parseTaskArrayArg(raw: unknown): Array<Record<string, any>> | null {
    if (Array.isArray(raw)) {
        return raw as Array<Record<string, any>>;
    }
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed as Array<Record<string, any>>;
            }
        } catch {
            return null;
        }
    }
    return null;
}

export function collapseWhitespace(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}
