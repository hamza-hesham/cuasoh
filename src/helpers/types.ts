export type TaskStatus = "pending" | "in-progress" | "completed";

/** Every valid task status, in lifecycle order. */
export const TASK_STATUSES: readonly TaskStatus[] = [
    "pending",
    "in-progress",
    "completed",
] as const;

export type Task = {
    id: string;
    name: string;
    description: string;
    status: TaskStatus;
    createdAt: string;
    updatedAt: string;
}
