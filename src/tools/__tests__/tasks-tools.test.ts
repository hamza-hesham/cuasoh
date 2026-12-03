import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { sessionStore } from "../../state/SessionProvider.js";
import type { Session } from "../../state/sessions.js";
import type { Task } from "../../helpers/types.js";
import {
    allTaskTools,
    createTasksTool,
    deleteTasksTool,
    getTasksTool,
    parseTaskUpdateInput,
    parseTaskUpdates,
    updateTasksTool,
} from "../tasks-tools.js";

function makeSession(tasks: Task[] = []): Session {
    return {
        id: "test-tasks-sess",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 128000,
        messages: [],
        tasks,
        flags: [],
        agentMode: "build",
        rootPath: process.cwd(),
        settings: { autoAcceptEdits: false },
    };
}

const ctx = {};

function currentTasks(): Task[] {
    return sessionStore.getSnapshot()?.tasks ?? [];
}

describe("tasks tools", () => {
    beforeEach(() => {
        sessionStore._setSession(makeSession(), { persist: false });
    });

    afterEach(() => {
        sessionStore._setSession(null);
    });

    it("exposes plural names and requires tasks/ids arrays across allTaskTools", () => {
        expect(allTaskTools.map(t => t.name)).toEqual(["create_tasks", "update_tasks", "delete_tasks", "get_tasks"]);
        expect(createTasksTool.name).toBe("create_tasks");
        expect(createTasksTool.parameters.required).toEqual(["tasks"]);
        expect(updateTasksTool.name).toBe("update_tasks");
        expect(updateTasksTool.parameters.required).toEqual(["tasks"]);
        expect(deleteTasksTool.name).toBe("delete_tasks");
        expect(deleteTasksTool.parameters.required).toEqual(["ids"]);
        expect(getTasksTool.name).toBe("get_tasks");
    });

    describe("create_tasks", () => {
        it("stores a single task and reports it in result content and metadata", async () => {
            const result = await createTasksTool.handler(
                { tasks: [{ name: "  Refactor tasks tools  ", description: "  Harden the contract  " }] },
                ctx
            );

            expect(result.status).toBe("success");
            const tasks = currentTasks();
            expect(tasks).toHaveLength(1);
            expect(tasks[0]).toMatchObject({
                name: "Refactor tasks tools",
                description: "Harden the contract",
                status: "pending",
            });
            expect(result.metadata?.task).toMatchObject({ name: "Refactor tasks tools", status: "pending" });
            expect(result.metadata?.created).toHaveLength(1);
            expect(result.metadata?.tasks).toHaveLength(1);
            expect(tasks[0]?.id).toMatch(/^[a-f0-9]{8}$/);
            const parsedContent = JSON.parse(result.content);
            expect(Array.isArray(parsedContent)).toBe(true);
            expect(parsedContent).toHaveLength(1);
            expect(parsedContent[0]).toMatchObject({ name: "Refactor tasks tools" });
        });

        it("creates several tasks in a single call and omits singular metadata.task", async () => {
            const result = await createTasksTool.handler({
                tasks: [
                    { name: "First", description: "one" },
                    { name: "Second" },
                    { name: "Third", description: "three" },
                ],
            }, ctx);

            expect(result.status).toBe("success");
            const tasks = currentTasks();
            expect(tasks).toHaveLength(3);
            expect(tasks.map(t => t.name)).toEqual(["First", "Second", "Third"]);
            expect(tasks.every(t => t.status === "pending")).toBe(true);
            expect(tasks.every(t => /^[a-f0-9]{8}$/.test(t.id))).toBe(true);
            expect(new Set(tasks.map(t => t.id)).size).toBe(3);
            expect(tasks[1]?.description).toBe("");
            expect(JSON.parse(result.content)).toHaveLength(3);
            expect(result.metadata?.created).toHaveLength(3);
            expect(result.metadata?.tasks).toHaveLength(3);
            expect(result.metadata?.task).toBeUndefined();
        });

        it("creates nothing when one entry in the batch is invalid", async () => {
            const result = await createTasksTool.handler({
                tasks: [{ name: "Valid" }, { name: "  " }],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/task\[1\]\.name/);
            expect(currentTasks()).toHaveLength(0);
        });

        it("rejects legacy single-task args without tasks", async () => {
            const result = await createTasksTool.handler({ name: "Legacy", description: "Old form" }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/"tasks" is required/);
            expect(currentTasks()).toHaveLength(0);
        });

        it("rejects extra top-level keys alongside tasks", async () => {
            const withName = await createTasksTool.handler({
                name: "Solo",
                tasks: [{ name: "Batch" }],
            }, ctx);
            expect(withName.status).toBe("error");
            expect(withName.content).toMatch(/Unknown argument\(s\): name/);

            const withDescription = await createTasksTool.handler({
                description: "Extra",
                tasks: [{ name: "Batch" }],
            }, ctx);
            expect(withDescription.status).toBe("error");
            expect(withDescription.content).toMatch(/Unknown argument\(s\): description/);
            expect(currentTasks()).toHaveLength(0);
        });

        it("rejects an empty tasks array", async () => {
            const result = await createTasksTool.handler({ tasks: [] }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/at least one/);
        });

        it("returns an error when there is no active session", async () => {
            sessionStore._setSession(null);
            const result = await createTasksTool.handler({ tasks: [{ name: "Orphan" }] }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toBe("Could not create tasks: no active session.");
        });
    });

    describe("update_tasks", () => {
        async function seed(names: string[]): Promise<Task[]> {
            const result = await createTasksTool.handler({ tasks: names.map(name => ({ name })) }, ctx);
            return result.metadata?.created as Task[];
        }

        it("updates a single task and reports previousStatus and metadata.task", async () => {
            const [created] = await seed(["Ship it"]);
            const id = created!.id;

            const result = await updateTasksTool.handler({
                tasks: [{ id, status: "completed" }],
            }, ctx);

            expect(result.status).toBe("success");
            expect(currentTasks()[0]?.status).toBe("completed");
            expect(result.metadata?.previousStatus).toBe("pending");
            expect(result.metadata?.task).toMatchObject({ id, status: "completed" });
            expect(result.metadata?.updated).toHaveLength(1);
            const parsedContent = JSON.parse(result.content);
            expect(Array.isArray(parsedContent)).toBe(true);
            expect(parsedContent).toHaveLength(1);
            expect(parsedContent[0]).toMatchObject({ id, status: "completed" });
        });

        it("updates several tasks in a single call and omits singular metadata.task", async () => {
            const created = await seed(["One", "Two", "Three"]);

            const result = await updateTasksTool.handler({
                tasks: [
                    { id: created[0]!.id, status: "completed" },
                    { id: created[1]!.id, status: "in-progress" },
                    { id: created[2]!.id, status: "pending", description: "  blocked  " },
                ],
            }, ctx);

            expect(result.status).toBe("success");
            const tasks = currentTasks();
            expect(tasks.map(t => t.status)).toEqual(["completed", "in-progress", "pending"]);
            expect(tasks[2]?.description).toBe("blocked");
            expect(JSON.parse(result.content)).toHaveLength(3);
            expect(result.metadata?.updated).toHaveLength(3);
            expect(result.metadata?.tasks).toHaveLength(3);
            expect(result.metadata?.task).toBeUndefined();
            expect(result.metadata?.previousStatus).toBeUndefined();
        });

        it("normalizes common status spellings", async () => {
            const [created] = await seed(["Normalize"]);
            const id = created!.id;

            for (const [input, expected] of [
                ["in_progress", "in-progress"],
                ["in progress", "in-progress"],
                ["done", "completed"],
                ["complete", "completed"],
                ["todo", "pending"],
            ] as const) {
                const result = await updateTasksTool.handler({
                    tasks: [{ id, status: input }],
                }, ctx);
                expect(result.status).toBe("success");
                expect(currentTasks()[0]?.status).toBe(expected);
            }
        });

        it("accepts the nested updates object and JSON-stringified updates inside tasks", async () => {
            const created = await seed(["Nested", "Stringified"]);

            const result = await updateTasksTool.handler({
                tasks: [
                    { id: created[0]!.id, updates: { status: "done" } },
                    { id: created[1]!.id, updates: JSON.stringify({ status: "working", description: "  checking  " }) },
                ],
            }, ctx);

            expect(result.status).toBe("success");
            expect(currentTasks()[0]?.status).toBe("completed");
            expect(currentTasks()[1]?.status).toBe("in-progress");
            expect(currentTasks()[1]?.description).toBe("checking");
        });

        it("rejects combining updates with sibling fields on a task item", async () => {
            const [created] = await seed(["Mixed"]);

            const result = await updateTasksTool.handler({
                tasks: [{ id: created!.id, updates: { status: "done" }, description: "extra", bogus: 1 }],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/Cannot combine "updates" with sibling field\(s\): description, bogus/);
            expect(currentTasks()[0]?.status).toBe("pending");
            expect(currentTasks()[0]?.description).toBe("");
        });

        it("rejects an unknown status and removed failure aliases with the list of valid statuses", async () => {
            const [created] = await seed(["Bad status"]);

            for (const invalidStatus of ["almost-done", "failed", "error", "blocked"]) {
                const result = await updateTasksTool.handler({
                    tasks: [{ id: created!.id, status: invalidStatus }],
                }, ctx);

                expect(result.status).toBe("error");
                expect(result.content).toMatch(/Invalid status/);
                expect(result.content).toContain("Valid statuses: pending, in-progress, completed.");
                expect(currentTasks()[0]?.status).toBe("pending");
            }
        });

        it("rejects unknown fields including notes instead of merging them into the task", async () => {
            const [created] = await seed(["No id rewrite"]);

            const result = await updateTasksTool.handler({
                tasks: [{ id: created!.id, updates: { id: "hacked", createdAt: "nope", notes: "ignored" } }],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/Unknown field\(s\): id, createdAt, notes/);
            expect(currentTasks()[0]?.id).toBe(created!.id);
            expect(currentTasks()[0]?.createdAt).not.toBe("nope");
        });

        it("keeps id and createdAt and trims name and description", async () => {
            const [original] = await seed(["Identity"]);

            const result = await updateTasksTool.handler({
                tasks: [{ id: original!.id, name: "  Renamed  ", description: "  details  " }],
            }, ctx);

            expect(result.status).toBe("success");
            const task = currentTasks()[0]!;
            expect(task.id).toBe(original!.id);
            expect(task.createdAt).toBe(original!.createdAt);
            expect(task.name).toBe("Renamed");
            expect(task.description).toBe("details");
        });

        it("applies nothing when one id in the batch is unknown", async () => {
            const created = await seed(["One", "Two"]);

            const result = await updateTasksTool.handler({
                tasks: [
                    { id: created[0]!.id, status: "completed" },
                    { id: "does-not-exist", status: "completed" },
                ],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/^Task not found: does-not-exist/);
            expect(currentTasks().every(t => t.status === "pending")).toBe(true);
        });

        it("applies nothing when one status in the batch is invalid", async () => {
            const created = await seed(["One", "Two"]);

            const result = await updateTasksTool.handler({
                tasks: [
                    { id: created[0]!.id, status: "completed" },
                    { id: created[1]!.id, status: "almost-done" },
                ],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/Invalid status/);
            expect(currentTasks().every(t => t.status === "pending")).toBe(true);
        });

        it("rejects a batch entry without an id", async () => {
            const result = await updateTasksTool.handler({
                tasks: [{ status: "completed" }],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/\.id is required/);
        });

        it("rejects duplicate ids in a batch", async () => {
            const [created] = await seed(["One"]);

            const result = await updateTasksTool.handler({
                tasks: [
                    { id: created!.id, status: "completed" },
                    { id: created!.id, status: "in-progress" },
                ],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/Duplicate task id/);
            expect(currentTasks()[0]?.status).toBe("pending");
        });

        it("rejects legacy single-task args and extra top-level keys alongside tasks", async () => {
            const [created] = await seed(["One"]);

            const legacySingle = await updateTasksTool.handler({
                id: created!.id,
                updates: { status: "completed" },
            }, ctx);
            expect(legacySingle.status).toBe("error");
            expect(legacySingle.content).toMatch(/"tasks" is required/);

            const arrayUpdates = await updateTasksTool.handler({
                updates: [{ id: created!.id, status: "completed" }],
            }, ctx);
            expect(arrayUpdates.status).toBe("error");
            expect(arrayUpdates.content).toMatch(/"tasks" is required/);

            const mixedId = await updateTasksTool.handler({
                id: created!.id,
                tasks: [{ id: created!.id, status: "completed" }],
            }, ctx);
            expect(mixedId.status).toBe("error");
            expect(mixedId.content).toMatch(/Unknown argument\(s\): id/);

            const mixedUpdates = await updateTasksTool.handler({
                updates: { status: "completed" },
                tasks: [{ id: created!.id, status: "completed" }],
            }, ctx);
            expect(mixedUpdates.status).toBe("error");
            expect(mixedUpdates.content).toMatch(/Unknown argument\(s\): updates/);
            expect(currentTasks()[0]?.status).toBe("pending");
        });

        it("returns an error when there is no active session", async () => {
            sessionStore._setSession(null);
            const result = await updateTasksTool.handler({
                tasks: [{ id: "t1", status: "completed" }],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toBe("Could not update tasks: no active session.");
        });
    });

    describe("delete_tasks", () => {
        async function seed(names: string[]): Promise<Task[]> {
            const result = await createTasksTool.handler({ tasks: names.map(name => ({ name })) }, ctx);
            return result.metadata?.created as Task[];
        }

        it("deletes a single task and reports deleted task plus remaining tasks", async () => {
            const created = await seed(["Keep me", "Drop me"]);

            const result = await deleteTasksTool.handler({ ids: [created[1]!.id] }, ctx);

            expect(result.status).toBe("success");
            expect(currentTasks().map(t => t.name)).toEqual(["Keep me"]);
            const parsedContent = JSON.parse(result.content);
            expect(Array.isArray(parsedContent)).toBe(true);
            expect(parsedContent).toHaveLength(1);
            expect(parsedContent[0]).toMatchObject({ id: created[1]!.id, name: "Drop me" });
            expect(result.metadata?.deleted).toHaveLength(1);
            expect(result.metadata?.task).toMatchObject({ id: created[1]!.id, name: "Drop me" });
            expect(result.metadata?.tasks).toHaveLength(1);
        });

        it("deletes multiple tasks atomically and omits singular metadata.task", async () => {
            const created = await seed(["One", "Two", "Three"]);

            const result = await deleteTasksTool.handler({
                ids: [created[0]!.id, created[2]!.id],
            }, ctx);

            expect(result.status).toBe("success");
            expect(currentTasks().map(t => t.name)).toEqual(["Two"]);
            expect(JSON.parse(result.content)).toHaveLength(2);
            expect(result.metadata?.deleted).toHaveLength(2);
            expect(result.metadata?.task).toBeUndefined();
            expect(result.metadata?.tasks).toHaveLength(1);
        });

        it("leaves metadata.tasks empty when the last task is deleted", async () => {
            const [created] = await seed(["Only one"]);

            const result = await deleteTasksTool.handler({ ids: [created!.id] }, ctx);

            expect(result.status).toBe("success");
            expect(currentTasks()).toEqual([]);
            expect(result.metadata?.tasks).toEqual([]);
        });

        it("deletes nothing when any id is unknown", async () => {
            const created = await seed(["One", "Two"]);

            const result = await deleteTasksTool.handler({
                ids: [created[0]!.id, "does-not-exist"],
            }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toMatch(/^Task not found: does-not-exist/);
            expect(currentTasks()).toHaveLength(2);
        });

        it("rejects invalid ids payloads and unknown extra top-level args", async () => {
            const [created] = await seed(["One"]);

            const missing = await deleteTasksTool.handler({}, ctx);
            expect(missing.status).toBe("error");
            expect(missing.content).toMatch(/"ids" is required/);

            const empty = await deleteTasksTool.handler({ ids: [] }, ctx);
            expect(empty.status).toBe("error");
            expect(empty.content).toMatch(/at least one task id/);

            const nonArray = await deleteTasksTool.handler({ ids: created!.id }, ctx);
            expect(nonArray.status).toBe("error");
            expect(nonArray.content).toMatch(/must be an array/);

            const emptyItem = await deleteTasksTool.handler({ ids: ["  "] }, ctx);
            expect(emptyItem.status).toBe("error");
            expect(emptyItem.content).toMatch(/id\[0\] must be a non-empty string/);

            const dup = await deleteTasksTool.handler({ ids: [created!.id, created!.id] }, ctx);
            expect(dup.status).toBe("error");
            expect(dup.content).toMatch(/Duplicate task id/);

            const extra = await deleteTasksTool.handler({ ids: [created!.id], force: true }, ctx);
            expect(extra.status).toBe("error");
            expect(extra.content).toMatch(/Unknown argument\(s\): force/);
            expect(currentTasks()).toHaveLength(1);
        });

        it("returns an error when there is no active session", async () => {
            sessionStore._setSession(null);
            const result = await deleteTasksTool.handler({ ids: ["t1"] }, ctx);

            expect(result.status).toBe("error");
            expect(result.content).toBe("Could not delete tasks: no active session.");
        });
    });

    describe("get_tasks", () => {
        it("returns every task as JSON and in the result metadata", async () => {
            await createTasksTool.handler({ tasks: [{ name: "First" }, { name: "Second" }] }, ctx);

            const result = await getTasksTool.handler({}, ctx);

            expect(result.status).toBe("success");
            expect(JSON.parse(result.content)).toHaveLength(2);
            expect(result.metadata?.tasks).toHaveLength(2);
        });
    });

    describe("parseTaskUpdates & parseTaskUpdateInput", () => {
        it("rejects an empty payload", () => {
            const parsed = parseTaskUpdates({});
            expect(parsed.ok).toBe(false);
        });

        it("rejects a null payload", () => {
            const parsed = parseTaskUpdates(null);
            expect(parsed.ok).toBe(false);
        });

        it("does not emit a duplicate batch hint for non-object payloads", () => {
            const parsed = parseTaskUpdates(42);
            expect(parsed.ok).toBe(false);
            if (!parsed.ok) {
                expect(parsed.error).toBe("updates must be an object with fields: status, name, description.");
            }
        });

        it("parses a JSON string payload and trims description", () => {
            const parsed = parseTaskUpdates(JSON.stringify({ status: "done", description: "  desc  " }));
            expect(parsed).toEqual({
                ok: true,
                updates: { status: "completed", description: "desc" },
            });
        });

        it("rejects non-string name and description, and rejects notes as unknown", () => {
            expect(parseTaskUpdates({ name: 42 }).ok).toBe(false);
            expect(parseTaskUpdates({ description: 42 }).ok).toBe(false);
            expect(parseTaskUpdates({ notes: "blocked" }).ok).toBe(false);
        });

        it("rejects combining updates with sibling keys in parseTaskUpdateInput", () => {
            const parsed = parseTaskUpdateInput({ id: "t1", updates: { status: "done" }, extra: "nope" });
            expect(parsed.ok).toBe(false);
            if (!parsed.ok) {
                expect(parsed.error).toContain("Cannot combine \"updates\" with sibling field(s): extra");
            }
        });
    });
});
