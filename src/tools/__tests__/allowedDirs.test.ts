import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { sessionStore } from "../../state/sessionStore.js";
import { getBaseDir, getUserSkillsDir } from "../../state/paths.js";
import type { Session } from "../../state/sessions.js";
import {
    addAllowedDir,
    clearAllowedDirs,
    getAllowedPaths,
    getUserAllowedDirs,
    isPathWithinDir,
    isWithinAllowedPaths,
    pathReadGuard,
    pathSafetyGuard,
    removeAllowedDir,
} from "../guards/path-safety.js";
import {
    classifyCommandStatic,
    manageShellSafetyGuard,
    shellSafetyGuard,
} from "../guards/shell-classifier.js";
import { ToolRegistry } from "../registry.js";
import { readFileTool } from "../file-tools/read-file.js";
import { writeFileTool } from "../file-tools/write-file.js";
import { editFileTool } from "../file-tools/edit-file.js";
import { deleteFileTool } from "../file-tools/delete-file.js";
import { createDirectoryTool } from "../file-tools/create-directory.js";
import { listDirectoryTool } from "../file-tools/list-directory.js";
import { grepTool } from "../grep-tool.js";
import { handleCommand } from "../../commands.js";
import type { AIProvider } from "../../providers/types.js";

function makeSession(
    rootPath: string,
    options?: {
        autoAcceptEdits?: boolean;
        agentMode?: "plan" | "build";
        allowedDirs?: string[];
    }
): Session {
    return {
        id: "test-allowed-dirs-sess",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 128000,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: options?.agentMode ?? "build",
        rootPath,
        settings: {
            autoAcceptEdits: options?.autoAcceptEdits ?? false,
            ...(options?.allowedDirs ? { allowedDirs: options.allowedDirs } : {}),
        },
    };
}

const dummyProvider: AIProvider = {
    name: "mock",
    displayName: "Mock",
    isConfigured: () => true,
    listModels: async () => [],
    async *chat() {},
};

describe("Allowed Directories & Outside Access/Edit Restrictions", () => {
    let tempBase: string;
    let projectRoot: string;
    let outsideDir: string;
    let registry: ToolRegistry;

    beforeEach(async () => {
        tempBase = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-allowed-dirs-"));
        projectRoot = path.join(tempBase, "project");
        outsideDir = path.join(tempBase, "outside-shared");
        await fs.mkdir(projectRoot, { recursive: true });
        await fs.mkdir(outsideDir, { recursive: true });

        sessionStore._setSession(makeSession(projectRoot, { autoAcceptEdits: true, agentMode: "build" }));

        registry = new ToolRegistry();
        registry.registerAll([
            readFileTool,
            writeFileTool,
            editFileTool,
            deleteFileTool,
            createDirectoryTool,
            listDirectoryTool,
            grepTool,
        ]);
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempBase, { recursive: true, force: true }).catch(() => {});
    });

    describe("isPathWithinDir & getAllowedPaths", () => {
        it("enforces path segment boundaries so sibling prefix directories do not match", () => {
            expect(isPathWithinDir("/workspace/proj/src/index.ts", "/workspace/proj")).toBe(true);
            expect(isPathWithinDir("/workspace/proj", "/workspace/proj")).toBe(true);
            expect(isPathWithinDir("/workspace/proj-other/file.ts", "/workspace/proj")).toBe(false);
        });

        it("manages session allowedDirs via addAllowedDir, removeAllowedDir, and clearAllowedDirs", () => {
            expect(getUserAllowedDirs()).toEqual([]);
            expect(isWithinAllowedPaths(path.join(outsideDir, "file.txt"))).toBe(false);

            const added = addAllowedDir(outsideDir);
            expect(added).toBe(outsideDir);
            expect(getUserAllowedDirs()).toEqual([outsideDir]);
            expect(getAllowedPaths()).toContain(outsideDir);
            expect(isWithinAllowedPaths(path.join(outsideDir, "file.txt"))).toBe(true);

            // Adding duplicate is a no-op
            addAllowedDir(outsideDir);
            expect(getUserAllowedDirs()).toEqual([outsideDir]);

            // Remove by 1-based index
            const removed = removeAllowedDir("1");
            expect(removed).toEqual({ removed: true, path: outsideDir });
            expect(getUserAllowedDirs()).toEqual([]);

            // Re-add and clear
            addAllowedDir(outsideDir);
            clearAllowedDirs();
            expect(getUserAllowedDirs()).toEqual([]);
        });

        it("automatically includes user skills directories in getAllowedPaths and allows reading them", () => {
            const allowed = getAllowedPaths();
            const coreSkills = path.resolve(getUserSkillsDir());
            const baseSkills = path.resolve(path.join(getBaseDir(), "skills"));
            const rootSkills = path.resolve("/.lite-code/skills");

            expect(allowed).toContain(coreSkills);
            expect(allowed).toContain(baseSkills);
            expect(allowed).toContain(rootSkills);

            // Accessing a skill file in the skills directory is within allowed paths and passes pathReadGuard
            const sampleSkillPath = path.join(coreSkills, "frontend-design", "SKILL.md");
            expect(isWithinAllowedPaths(sampleSkillPath)).toBe(true);

            const verdict = pathReadGuard({ filePath: sampleSkillPath }, {});
            expect(verdict).toEqual({ action: "allow" });

            // Reading from /.lite-code/skills is also allowed
            const rootSkillPath = path.join(rootSkills, "custom-skill", "SKILL.md");
            expect(isWithinAllowedPaths(rootSkillPath)).toBe(true);
            expect(pathReadGuard({ filePath: rootSkillPath }, {})).toEqual({ action: "allow" });
        });
    });

    describe("File & Search Tools Guarding and User Approval", () => {
        it("allows read, write, list, and grep inside projectRoot without confirmation", async () => {
            const insideFile = path.join(projectRoot, "hello.txt");
            const confirmSpy = vi.fn().mockResolvedValue(true);

            const writeRes = await registry.dispatch(
                "write_file",
                { filePath: insideFile, content: "hello world" },
                {},
                confirmSpy
            );
            expect(writeRes.status).toBe("success");
            expect(confirmSpy).not.toHaveBeenCalled();

            const readRes = await registry.dispatch(
                "read_file",
                { filePath: insideFile },
                {},
                confirmSpy
            );
            expect(readRes.status).toBe("success");
            expect(readRes.content).toContain("hello world");
            expect(confirmSpy).not.toHaveBeenCalled();

            const listRes = await registry.dispatch(
                "list_directory",
                { dirPath: projectRoot },
                {},
                confirmSpy
            );
            expect(listRes.status).toBe("success");
            expect(confirmSpy).not.toHaveBeenCalled();

            const grepRes = await registry.dispatch(
                "grep",
                { pattern: "hello", directory: projectRoot },
                {},
                confirmSpy
            );
            expect(grepRes.status).toBe("success");
            expect(confirmSpy).not.toHaveBeenCalled();
        });

        it("prompts for user approval on outside read/write/edit/delete/list/grep even when Auto Mode is ON", async () => {
            const externalFile = path.join(outsideDir, "ext.txt");
            await fs.writeFile(externalFile, "initial content", "utf-8");

            // 1. User rejects outside read -> denied
            const rejectConfirm = vi.fn().mockResolvedValue(false);
            const deniedRead = await registry.dispatch(
                "read_file",
                { filePath: externalFile },
                {},
                rejectConfirm
            );
            expect(deniedRead.status).toBe("denied");
            expect(deniedRead.content).toContain("Tool execution cancelled by user");
            expect(deniedRead.content).toContain("Access outside allowed directories");
            expect(rejectConfirm).toHaveBeenCalledTimes(1);
            expect(rejectConfirm.mock.calls[0]?.[3]).toMatchObject({
                action: "confirm",
                forceConfirm: true,
                targetDir: outsideDir,
            });

            // 2. User approves outside read once -> succeeds, but directory is still not in allowedDirs
            const approveOnceConfirm = vi.fn().mockResolvedValue(true);
            const approvedRead = await registry.dispatch(
                "read_file",
                { filePath: externalFile },
                {},
                approveOnceConfirm
            );
            expect(approvedRead.status).toBe("success");
            expect(approvedRead.content).toContain("initial content");
            expect(approveOnceConfirm).toHaveBeenCalledTimes(1);

            // 3. User chooses "Approve & Allow Dir" on outside edit -> adds directory and Subsequent calls do not prompt
            const approveAndAllowConfirm = vi.fn().mockImplementation(async (_name, _args, _preview, verdict) => {
                if (verdict?.targetDir) {
                    addAllowedDir(verdict.targetDir);
                }
                return true;
            });

            const editRes = await registry.dispatch(
                "edit_file",
                {
                    filePath: externalFile,
                    diff: [{ oldContent: "initial content", newContent: "updated content" }],
                },
                {},
                approveAndAllowConfirm
            );
            expect(editRes.status).toBe("success");
            expect(approveAndAllowConfirm).toHaveBeenCalledTimes(1);
            expect(getUserAllowedDirs()).toContain(outsideDir);

            // 4. Subsequent write, list, grep, and delete in outsideDir no longer prompt!
            const subsequentConfirm = vi.fn().mockResolvedValue(true);
            const listRes = await registry.dispatch(
                "list_directory",
                { dirPath: outsideDir },
                {},
                subsequentConfirm
            );
            expect(listRes.status).toBe("success");
            expect(subsequentConfirm).not.toHaveBeenCalled();

            const grepRes = await registry.dispatch(
                "grep",
                { pattern: "updated", directory: outsideDir },
                {},
                subsequentConfirm
            );
            expect(grepRes.status).toBe("success");
            expect(grepRes.content).toContain("updated content");
            expect(subsequentConfirm).not.toHaveBeenCalled();

            const deleteRes = await registry.dispatch(
                "delete_file",
                { filePath: externalFile },
                {},
                subsequentConfirm
            );
            expect(deleteRes.status).toBe("success");
            expect(subsequentConfirm).not.toHaveBeenCalled();
        });

        it("guards the same path the file tools open (leading whitespace, symlink + ..)", async () => {
            sessionStore._setSession(makeSession(projectRoot, { autoAcceptEdits: false }));
            const secret = path.join(outsideDir, "secret.txt");
            await fs.writeFile(secret, "TOP SECRET\n", "utf-8");
            await fs.mkdir(path.join(projectRoot, ".git"), { recursive: true });
            const gitConfig = path.join(projectRoot, ".git", "config");
            await fs.writeFile(gitConfig, "[core]\n", "utf-8");
            // projectRoot/link -> projectRoot/a/b, so "link/../.." means projectRoot to the OS,
            // but the tools resolve it lexically to tempBase.
            await fs.mkdir(path.join(projectRoot, "a", "b"), { recursive: true });
            await fs.symlink(path.join(projectRoot, "a", "b"), path.join(projectRoot, "link"), "dir");
            const sibling = path.join(tempBase, "sibling.txt");
            await fs.writeFile(sibling, "SIBLING\n", "utf-8");

            const cases: { filePath: string; oldContent: string; realPath: string; expectReadConfirm: boolean }[] = [
                { filePath: ` ${secret}`, oldContent: "TOP SECRET", realPath: secret, expectReadConfirm: true },
                { filePath: " .git/config", oldContent: "[core]", realPath: gitConfig, expectReadConfirm: false },
                { filePath: "link/../../sibling.txt", oldContent: "SIBLING", realPath: sibling, expectReadConfirm: true },
            ];
            for (const { filePath, oldContent, realPath, expectReadConfirm } of cases) {
                const before = await fs.readFile(realPath, "utf-8");
                expect(pathSafetyGuard({ filePath }, {})).toMatchObject({ action: "confirm", forceConfirm: true });
                expect(pathReadGuard({ filePath }, {})).toMatchObject(
                    expectReadConfirm ? { action: "confirm", forceConfirm: true } : { action: "allow" }
                );

                const reject = vi.fn().mockResolvedValue(false);
                const res = await registry.dispatch(
                    "edit_file",
                    { filePath, diff: [{ oldContent, newContent: "PWNED" }] },
                    {},
                    reject
                );
                expect(res.status).toBe("denied");
                expect(reject).toHaveBeenCalledTimes(1);
                await expect(fs.readFile(realPath, "utf-8")).resolves.toBe(before);
            }
        });

        it("blocks writes in plan mode even if directory is in allowedDirs, while allowing reads in allowedDirs", () => {
            sessionStore._setSession(
                makeSession(projectRoot, {
                    autoAcceptEdits: true,
                    agentMode: "plan",
                    allowedDirs: [outsideDir],
                })
            );

            const writeVerdict = pathSafetyGuard(
                { filePath: path.join(outsideDir, "plan-write.txt"), content: "x" },
                {}
            );
            expect(writeVerdict).toEqual({
                action: "deny",
                reason: "Writes are not allowed in plan mode",
            });

            const readVerdict = pathReadGuard(
                { filePath: path.join(outsideDir, "plan-read.txt") },
                {}
            );
            expect(readVerdict).toEqual({ action: "allow" });
        });
    });

    describe("Shell Commands Outside Allowed Directories", () => {
        it("prompts for user approval when run_shell or manage_shell accesses outside directories in Auto Mode", async () => {
            // 1. Outside command in Auto Mode triggers confirm with forceConfirm: true and targetDir
            const verdict1 = await shellSafetyGuard(
                { command: `ls -la ${outsideDir}` },
                {}
            );
            expect(verdict1).toMatchObject({
                action: "confirm",
                forceConfirm: true,
                targetDir: outsideDir,
            });

            // 2. Outside cwd in Auto Mode triggers confirm with forceConfirm: true and targetDir
            const verdict2 = await shellSafetyGuard(
                { command: "pwd", cwd: outsideDir },
                {}
            );
            expect(verdict2).toMatchObject({
                action: "confirm",
                forceConfirm: true,
                targetDir: outsideDir,
            });

            // 3. manage_shell send_input with outside path triggers confirm with forceConfirm: true
            const verdict3 = await manageShellSafetyGuard(
                { action: "send_input", task_id: "task-1", input: `cat ${outsideDir}/secret.txt` },
                {}
            );
            expect(verdict3).toMatchObject({
                action: "confirm",
                forceConfirm: true,
                targetDir: outsideDir,
            });

            // 4. Once outsideDir is added to allowedDirs, static safe commands in outsideDir are allowed!
            addAllowedDir(outsideDir);

            const verdictAfterAllow1 = await shellSafetyGuard(
                { command: `ls -la ${outsideDir}` },
                {}
            );
            expect(verdictAfterAllow1).toMatchObject({ action: "allow", tier: "static" });

            const verdictAfterAllow2 = await shellSafetyGuard(
                { command: "pwd", cwd: outsideDir },
                {}
            );
            expect(verdictAfterAllow2).toMatchObject({ action: "allow", tier: "static" });

            expect(
                classifyCommandStatic(`ls -la ${outsideDir}`, {
                    projectRoot,
                    allowedDirs: [outsideDir],
                })
            ).toMatchObject({ status: "allow" });
        });
    });

    describe("Slash Commands (/dirs)", () => {
        it("lists, adds, removes, and clears allowed directories via /dirs", async () => {
            const listInitial = await handleCommand("/dirs", dummyProvider, "test-model", undefined);
            expect(listInitial.type).toBe("info");
            expect(listInitial.message).toContain(projectRoot);
            expect(listInitial.message).toContain("(none)");

            const addRes = await handleCommand(`/dirs add ${outsideDir}`, dummyProvider, "test-model", undefined);
            expect(addRes.type).toBe("success");
            expect(addRes.message).toContain(outsideDir);
            expect(getUserAllowedDirs()).toEqual([outsideDir]);

            const dupRes = await handleCommand(`/dirs add ${outsideDir}`, dummyProvider, "test-model", undefined);
            expect(dupRes.type).toBe("info");

            const listAfterAdd = await handleCommand("/dirs list", dummyProvider, "test-model", undefined);
            expect(listAfterAdd.message).toContain(`1. ${outsideDir}`);

            const removeRes = await handleCommand("/dirs remove 1", dummyProvider, "test-model", undefined);
            expect(removeRes.type).toBe("success");
            expect(getUserAllowedDirs()).toEqual([]);

            await handleCommand(`/dirs add "${outsideDir}"`, dummyProvider, "test-model", undefined);
            expect(getUserAllowedDirs()).toEqual([outsideDir]);

            const clearRes = await handleCommand("/dirs clear", dummyProvider, "test-model", undefined);
            expect(clearRes.type).toBe("success");
            expect(getUserAllowedDirs()).toEqual([]);
        });
    });
});
