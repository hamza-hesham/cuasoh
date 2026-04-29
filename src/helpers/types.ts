export type Task = {
    id: string;
    name: string;
    description: string;
    status: "pending" | "in-progress" | "completed" | "failed";
    createdAt: string;
    updatedAt: string;
}