import { defineTool } from "./define.js";
import type { ToolSpec, ToolResult } from "./types.js";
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

export const createTaskTool: ToolSpec = defineTool({
    name: "create_task",
    description: "Creates a task for the user to complete.",
    parameters: {
        type: "object",
        properties: {
            name: { type: "string", description: "The name of the task" },
            description: { type: "string", description: "The description of the task" },
        },
        required: ["name", "description"],
    },
    tags: ["task"],
    handler: async ({ name, description }): Promise<ToolResult> => {
        const taskJson = await createTask(name as string, description as string);
        return {
            content: taskJson,
            status: "success",
        };
    },
});

export const updateTaskTool: ToolSpec = defineTool({
    name: "update_task",
    description: "Updates a task with the given id.",
    parameters: {
        type: "object",
        properties: {
            id: { type: "string", description: "The id of the task" },
            updates: { type: "object", description: "The updates to apply to the task" },
        },
        required: ["id", "updates"],
    },
    tags: ["task"],
    handler: async ({ id, updates }): Promise<ToolResult> => {
        const updated = await updateTask(id as string, updates as Partial<Task>);
        if (!updated) {
            return {
                content: "Task not found",
                status: "error",
            };
        }
        return {
            content: updated,
            status: "success",
        };
    },
});

export const getTasksTool: ToolSpec = defineTool({
    name: "get_tasks",
    description: "Gets all tasks for the current session.",
    parameters: { type: "object", properties: {}, required: [] },
    tags: ["task", "read"],
    handler: async (): Promise<ToolResult> => {
        const tasks = (await getTasks())!;
        return {
            content: tasks,
            status: "success",
        };
    },
});

export const allTaskTools: ToolSpec[] = [createTaskTool, updateTaskTool, getTasksTool];