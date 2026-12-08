import { describe, it, expect } from "vitest";
import { waitTool } from "./wait-tool.js";
import { taskManager } from "./shell/ShellTaskManager.js";

const noCtx = {};

function run(args: Record<string, any>) {
    return waitTool.handler!(args, noCtx);
}

describe("wait tool", () => {
    it("rejects non-positive seconds before sleeping", async () => {
        const start = Date.now();
        const res = await run({ seconds: 0 });
        expect(res.status).toBe("error");
        expect(res.content).toMatch(/positive number/);
        expect(Date.now() - start).toBeLessThan(500);
    });

    it("rejects unknown or unsupported after actions (e.g. run_shell) before sleeping", async () => {
        for (const action of ["nuke", "run_shell"]) {
            const res = await run({ seconds: 0.01, after: { action } });
            expect(res.status).toBe("error");
            expect(res.content).toMatch(/Invalid after action/);
        }
    });

    it("rejects shell_status without task_id or with an unknown task_id before sleeping", async () => {
        const missingId = await run({ seconds: 0.01, after: { action: "shell_status" } });
        expect(missingId.status).toBe("error");
        expect(missingId.content).toMatch(/task_id.*required/);

        const start = Date.now();
        const unknownId = await run({
            seconds: 0.01,
            after: { action: "shell_status", task_id: "task-does-not-exist" },
        });
        expect(unknownId.status).toBe("error");
        expect(unknownId.content).toMatch(/No task found with ID 'task-does-not-exist'/);
        expect(Date.now() - start).toBeLessThan(500);
        expect(unknownId.content).not.toMatch(/Waited/);
    });

    it("waits and reports success with no after action and no clamp note within cap", async () => {
        const start = Date.now();
        const res = await run({ seconds: 0.05 });
        const elapsed = Date.now() - start;
        expect(res.status).toBe("success");
        expect(res.content).toMatch(/Waited 0\.05 seconds/);
        expect(res.content).not.toMatch(/capped/);
        expect(elapsed).toBeGreaterThanOrEqual(40);
    });

    it("runs shell_status after the wait for an existing task", async () => {
        // An explicit background command yields a real task ID.
        const out = await taskManager.execute("sleep 5", 10000, true);
        const idMatch = out.match(/Task ID: (\S+)/);
        if (!idMatch) {
            throw new Error(`expected a background task ID, got: ${out}`);
        }
        try {
            const res = await run({ seconds: 0.01, after: { action: "shell_status", task_id: idMatch[1] } });
            expect(res.status).toBe("success");
            expect(res.content).toMatch(/Waited/);
            expect(res.content).toMatch(/After action 'shell_status'/);
            expect(res.content).toMatch(/Status: \S+/);
        } finally {
            taskManager.killTask(idMatch[1], "main");
        }
    });

    it("runs list_shell after the wait (both object and stringified JSON)", async () => {
        const res = await run({ seconds: 0.01, after: { action: "list_shell" } });
        expect(res.status).toBe("success");
        expect(res.content).toMatch(/After action 'list_shell'/);

        const jsonRes = await run({ seconds: 0.01, after: JSON.stringify({ action: "list_shell" }) });
        expect(jsonRes.status).toBe("success");
        expect(jsonRes.content).toMatch(/After action 'list_shell'/);
    });

    it("rejects malformed JSON or non-object after argument before sleeping", async () => {
        const malformed = await run({ seconds: 0.01, after: "{ malformed json" });
        expect(malformed.status).toBe("error");
        expect(malformed.content).toMatch(/Failed to parse 'after' argument as JSON/);

        const arrayAfter = await run({ seconds: 0.01, after: [1, 2, 3] });
        expect(arrayAfter.status).toBe("error");
        expect(arrayAfter.content).toMatch(/'after' must be an object/);
    });

    it("wakes up early when shell_status task finishes before seconds elapses", async () => {
        const out = await taskManager.execute("sleep 0.6", 10000, true);
        const idMatch = out.match(/Task ID: (\S+)/);
        if (!idMatch) {
            throw new Error(`expected a background task ID, got: ${out}`);
        }
        const taskId = idMatch[1]!;
        const start = Date.now();
        try {
            const res = await run({ seconds: 30, after: { action: "shell_status", task_id: taskId } });
            const elapsed = Date.now() - start;
            expect(res.status).toBe("success");
            expect(elapsed).toBeLessThan(3000);
            expect(res.content).toMatch(/finished early|already finished/);
            expect(res.content).toMatch(/After action 'shell_status'/);

            // Calling again when already finished returns immediately in 0 seconds
            const afterRes = await run({ seconds: 30, after: { action: "shell_status", task_id: taskId } });
            expect(afterRes.status).toBe("success");
            expect(afterRes.content).toContain(`Waited 0 seconds (task '${taskId}' already finished).`);
        } finally {
            taskManager.killTask(taskId, "main");
        }
    });
});
