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
    let updatedTask: Task | null = null;
    sessionStore.updateSession(prev => {
        const tasks = prev!.tasks.map((t) => {
            if (t.id === id) {
                updatedTask = {
                    ...t,
                    ...updates,
                    updatedAt: new Date().toISOString()
                };
                return updatedTask;
            }
            return t;
        });
        return { ...prev!, tasks };
    });
    
    if (!updatedTask) {
        return null;
    }
    return JSON.stringify(updatedTask);
}

export async function getTasks() {
    return JSON.stringify(sessionStore.getSnapshot()?.tasks);
}