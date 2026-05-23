import { randomUUID } from "crypto";
import type { Task } from "../helpers/types.js";
import { sessionStore } from "../state/SessionProvider.js";


export async function createTask(name: string, description: string) {
    const task: Task = {
        id: randomUUID(),
        name,
        description,
        status: "pending",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    sessionStore.updateSession(prev => ({ ...prev!, tasks: [...prev!.tasks, task] }));
    return JSON.stringify(task);
}

export async function updateTask(id: string, updates: Partial<Task>) {
    const task = sessionStore.getSnapshot()?.tasks.find((t) => t.id === id);
    if (!task) {
        return null;
    }
    task.name = updates.name || task.name;
    task.description = updates.description || task.description;
    task.status = updates.status || task.status;
    task.updatedAt = new Date().toISOString();
    return JSON.stringify(task);
}

export async function getTasks() {
    return JSON.stringify(sessionStore.getSnapshot()?.tasks);
}