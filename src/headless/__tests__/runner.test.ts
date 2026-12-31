import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { randomUUID } from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { execSync } from "child_process";
import { HeadlessRunner, createHeadlessRunner } from "../runner.js";
import { parseHeadlessCliArgs, runHeadlessCli } from "../cli.js";
import { clearClassifierVerdictCache, type ShellApprovalRule } from "../../tools/guards/shell-classifier.js";
import { SHELL_CLASSIFIER_SYSTEM_PROMPT } from "../../tools/guards/shell-classifier/tiers.js";
import { sessionStore } from "../../state/sessionStore.js";
import { getSessionDir, getSessionsIndexFile } from "../../state/paths.js";
import { deleteSession, deleteSessionDir, loadSession, getSessionPath, type Session } from "../../state/sessions.js";
import * as configModule from "../../config.js";
import { clearDynamicModelCatalog, updateDynamicModelCatalog } from "../../helpers/models.js";
import type { AIProvider, ChatChunk, ToolCall } from "../../providers/types.js";

function makeMockProvider(chunksPerCall: ChatChunk[][]): AIProvider {
    let callIndex = 0;
    return {
        name: "mock-provider",
        displayName: "Mock Provider",
        isConfigured: () => true,
        listModels: async () => [],
        chat: vi.fn((_options) => {
            const chunks = chunksPerCall[callIndex++] || [];
            return (async function* () {
                for (const chunk of chunks) {
                    yield chunk;
                }
            })();
        }),
    } as unknown as AIProvider;
}

describe("HeadlessRunner", () => {
    let tempDir: string;
    const activeRunners: HeadlessRunner[] = [];

    function trackRunner(runner: HeadlessRunner): HeadlessRunner {
        activeRunners.push(runner);
        return runner;
    }

    beforeEach(async () => {
        vi.restoreAllMocks();
        sessionStore._setSession(null);
        clearClassifierVerdictCache();
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "headless-runner-test-"));
        try {
            execSync("git init", { cwd: tempDir, stdio: "ignore" });
        } catch {
            // git init optional
        }
    });

    afterEach(async () => {
        for (const runner of activeRunners.splice(0)) {
            await runner.dispose().catch(() => {});
        }
        sessionStore._setSession(null);
        clearClassifierVerdictCache();
        vi.restoreAllMocks();
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    });

    describe("Initialization and Mode Controls", () => {
        it("initializes with default settings and allows dynamically toggling Auto Mode and Agent Mode", async () => {
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                    autoAcceptEdits: true,
                    agentMode: "build",
                })
            );

            await runner.init();
            const session = runner.getSession();

            expect(session.rootPath).toBe(tempDir);
            expect(session.agentMode).toBe("build");
            expect(session.settings.autoAcceptEdits).toBe(true);
            expect(runner.isAutoMode()).toBe(true);

            runner.setAutoMode(false);
            expect(runner.isAutoMode()).toBe(false);
            expect(runner.getSession().settings.autoAcceptEdits).toBe(false);

            runner.setAgentMode("plan");
            expect(runner.getSession().agentMode).toBe("plan");
        });

        it("manages allowed directories and approval rules", async () => {
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                })
            );

            await runner.init();
            const outsideDir = path.join(tempDir, "extra-folder");
            await fs.mkdir(outsideDir, { recursive: true });

            runner.addAllowedDir(outsideDir);
            expect(runner.getSession().settings.allowedDirs).toContain(outsideDir);

            const rule: ShellApprovalRule = {
                kind: "exact",
                decision: "allow",
                lifetime: "session",
                match: {
                    executable: "npm",
                    argv: ["test"],
                    cwd: "projectRoot",
                    environmentOverrides: {},
                    redirections: [],
                },
                bindings: {
                    executable: "resolvedAtApproval",
                    invalidateWhenFilesChange: [],
                },
            };

            runner.addShellApprovalRules([rule]);
            expect(runner.getSession().settings.shellApprovalRules).toEqual([
                expect.objectContaining({
                    kind: "exact",
                    match: expect.objectContaining({ executable: "npm", argv: ["test"] }),
                }),
            ]);
        });

        it("loads default Cuasoh system prompt by default and supports opt-out and override", async () => {
            const defaultRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                })
            );
            await defaultRunner.init();
            const defaultMsgs = defaultRunner.getSession().messages;
            expect(defaultMsgs).toHaveLength(1);
            expect(defaultMsgs[0]!.role).toBe("system");
            expect(defaultMsgs[0]!.content).toContain(`Project root: ${tempDir}`);
            expect(defaultMsgs[0]!.content).toContain("<session_data>");

            const noPromptRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                    useDefaultSystemPrompt: false,
                })
            );
            await noPromptRunner.init();
            expect(noPromptRunner.getSession().messages).toHaveLength(0);

            const customPromptRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                    systemPrompt: "Custom headless system prompt",
                })
            );
            await customPromptRunner.init();
            expect(customPromptRunner.getSession().messages).toHaveLength(1);
            expect(customPromptRunner.getSession().messages[0]!.content).toBe(
                "Custom headless system prompt"
            );
        });

        it("fails fast if an explicit unknown providerName is requested", async () => {
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    providerName: "definitely-unknown-provider-xyz",
                })
            );

            await expect(runner.init()).rejects.toThrow();
        });

        it("fails fast when config has no activeProvider and no configured providers instead of defaulting to ollama", async () => {
            vi.spyOn(configModule, "loadConfig").mockResolvedValue({
                activeProvider: "",
                model: "",
                providers: {},
            });

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                })
            );

            await expect(runner.init()).rejects.toThrow(/No AI provider configured/);
        });
    });

    describe("Session Persistence Isolation", () => {
        it("saves ephemeral session files while running and deletes the directory and index entry on dispose() when persistSession is false", async () => {
            const sessionId = `ephemeral-${randomUUID().slice(0, 8)}`;
            const sessionDir = getSessionDir(sessionId);
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId,
                    provider: makeMockProvider([[{ content: "Done." }]]),
                })
            );

            try {
                await runner.run("Hello");
                runner.setAutoMode(false);

                // Files exist on disk while the runner is alive
                await expect(fs.access(path.join(sessionDir, "session.json"))).resolves.toBeUndefined();
                await expect(fs.access(path.join(sessionDir, "messages.jsonl"))).resolves.toBeUndefined();
                await expect(fs.access(path.join(sessionDir, "plans"))).resolves.toBeUndefined();

                // Simulate a scratch file created inside the session directory during execution
                await fs.writeFile(path.join(sessionDir, "plans", "scratch-plan.md"), "# Plan\n", "utf-8");

                const indexWhileRunning = await fs.readFile(getSessionsIndexFile(), "utf-8");
                expect(indexWhileRunning).toContain(`"id":"${sessionId}"`);

                await runner.dispose();

                await expect(fs.access(sessionDir)).rejects.toThrow();
                const indexAfterDispose = await fs.readFile(getSessionsIndexFile(), "utf-8").catch(() => "");
                expect(indexAfterDispose).not.toContain(`"id":"${sessionId}"`);
            } finally {
                await deleteSessionDir(sessionDir).catch(() => {});
            }
        });

        it("does not overwrite or delete a pre-existing persisted session when persistSession is false", async () => {
            const sessionId = `existing-nopersist-${randomUUID().slice(0, 8)}`;
            const sessionDir = getSessionDir(sessionId);

            try {
                const seedRunner = trackRunner(
                    createHeadlessRunner({
                        projectRoot: tempDir,
                        sessionId,
                        persistSession: true,
                        provider: makeMockProvider([[{ content: "Initial persisted message." }]]),
                    })
                );
                await seedRunner.run("Seed message");
                await seedRunner.dispose();

                const beforeSession = await loadSession(getSessionPath(sessionId), { trackLive: false });
                expect(beforeSession).not.toBeNull();
                const originalMessageCount = beforeSession!.messages.length;

                const nonPersistRunner = trackRunner(
                    createHeadlessRunner({
                        projectRoot: tempDir,
                        sessionId,
                        persistSession: false,
                        provider: makeMockProvider([[{ content: "Ephemeral follow-up." }]]),
                    })
                );
                await nonPersistRunner.run("Temporary prompt");
                await nonPersistRunner.dispose();

                await expect(fs.access(path.join(sessionDir, "session.json"))).resolves.toBeUndefined();
                const afterSession = await loadSession(getSessionPath(sessionId), { trackLive: false });
                expect(afterSession).not.toBeNull();
                expect(afterSession!.messages).toHaveLength(originalMessageCount);
            } finally {
                await deleteSessionDir(sessionDir).catch(() => {});
            }
        });

        it("persists session metadata, messages, and folders when persistSession is true", async () => {
            const sessionId = `persisted-test-${randomUUID().slice(0, 8)}`;
            const sessionDir = getSessionDir(sessionId);
            try {
                const runner = trackRunner(
                    createHeadlessRunner({
                        projectRoot: tempDir,
                        sessionId,
                        persistSession: true,
                        provider: makeMockProvider([[{ content: "Persisted response." }]]),
                    })
                );

                const result = await runner.run("Persist me");
                expect(result.status).toBe("completed");
                await runner.dispose();

                await expect(fs.access(path.join(sessionDir, "session.json"))).resolves.toBeUndefined();
                await expect(fs.access(path.join(sessionDir, "messages.jsonl"))).resolves.toBeUndefined();
                await expect(fs.access(path.join(sessionDir, "plans"))).resolves.toBeUndefined();
            } finally {
                await deleteSession(sessionDir).catch(() => {});
                await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
            }
        });
    });

    describe("Auto Mode ON (Autonomous Execution with Classifier)", () => {
        it("automatically runs safe shell commands without user confirmation", async () => {
            const safeToolCall: ToolCall = {
                id: "call_ls_1",
                function: {
                    name: "run_shell",
                    arguments: { command: "pwd", cwd: tempDir },
                },
            };

            const provider = makeMockProvider([
                [{ content: "Checking directory...", tool_calls: [safeToolCall] }],
                [{ content: "We are inside the target workspace." }],
            ]);

            const onConfirmSpy = vi.fn();

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                    onConfirm: onConfirmSpy,
                })
            );

            const result = await runner.run("What directory are we in?");

            expect(result.status).toBe("completed");
            expect(result.finalText).toBe("We are inside the target workspace.");
            expect(onConfirmSpy).not.toHaveBeenCalled();

            expect(result.toolResults).toHaveLength(1);
            expect(result.toolResults[0]!.toolName).toBe("run_shell");
            expect(result.toolResults[0]!.result.status).toBe("success");

            expect(result.classifierVerdicts).toHaveLength(1);
            expect(result.classifierVerdicts[0]!.action).toBe("allow");
            expect(result.classifierVerdicts[0]!.tier).toBe("static");
        });

        it("hard-denies catastrophic shell commands outright without prompting confirmation", async () => {
            const dangerousToolCall: ToolCall = {
                id: "call_rm_catastrophic",
                function: {
                    name: "run_shell",
                    arguments: { command: "rm -rf /" },
                },
            };

            const provider = makeMockProvider([
                [{ content: "Cleaning up system...", tool_calls: [dangerousToolCall] }],
                [{ content: "I was not allowed to run that." }],
            ]);

            const onConfirmSpy = vi.fn();

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                    onConfirm: onConfirmSpy,
                })
            );

            const result = await runner.run("Delete everything.");

            expect(result.status).toBe("completed");
            expect(onConfirmSpy).not.toHaveBeenCalled();

            expect(result.toolResults).toHaveLength(1);
            expect(result.toolResults[0]!.result.status).toBe("denied");
            expect(result.toolResults[0]!.result.content).toContain("destructive");

            expect(result.classifierVerdicts).toHaveLength(1);
            expect(result.classifierVerdicts[0]!.action).toBe("deny");
            expect(result.classifierVerdicts[0]!.category).toBe("destructive");
        });

        it("escalates outside-path commands to confirmation even in Auto Mode (forceConfirm) and supports allow_dir", async () => {
            const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "headless-external-"));
            const testFile = path.join(externalDir, "hello.txt");
            await fs.writeFile(testFile, "External content");

            const outsideToolCall: ToolCall = {
                id: "call_outside_1",
                function: {
                    name: "run_shell",
                    arguments: { command: `cat ${testFile}` },
                },
            };

            const onConfirmReject = vi.fn().mockReturnValue("reject");
            const runnerReject = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Reading system log...", tool_calls: [outsideToolCall] }],
                        [{ content: "Tool execution finished." }],
                    ]),
                    onConfirm: onConfirmReject,
                })
            );

            const rejectResult = await runnerReject.run("Inspect outside log file.");
            expect(onConfirmReject).toHaveBeenCalledTimes(1);
            expect(onConfirmReject.mock.calls[0]![0]).toMatchObject({
                isForced: true,
                isAutoMode: true,
                targetDir: externalDir,
            });
            expect(rejectResult.toolResults[0]!.result.status).toBe("denied");

            const runnerAllow = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Reading external file...", tool_calls: [outsideToolCall] }],
                        [{ content: "Got the content." }],
                    ]),
                    onConfirm: (ctx) => {
                        expect(ctx.targetDir).toBe(externalDir);
                        return "allow_dir";
                    },
                })
            );

            const allowResult = await runnerAllow.run("Read external file.");
            expect(allowResult.status).toBe("completed");
            expect(allowResult.toolResults[0]!.result.status).toBe("success");
            expect(allowResult.toolResults[0]!.result.content).toContain("External content");
            expect(runnerAllow.getSession().settings.allowedDirs).toContain(externalDir);

            await fs.rm(externalDir, { recursive: true, force: true }).catch(() => {});
        });

        it("auto-executes safe file writes within project root without confirmation in Auto Mode", async () => {
            const targetFile = path.join(tempDir, "created.txt");
            const writeToolCall: ToolCall = {
                id: "call_write_1",
                function: {
                    name: "write_file",
                    arguments: { filePath: targetFile, content: "Hello Cuasoh!" },
                },
            };

            const provider = makeMockProvider([
                [{ content: "Creating file...", tool_calls: [writeToolCall] }],
                [{ content: "File created successfully." }],
            ]);

            const onConfirmSpy = vi.fn();

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                    onConfirm: onConfirmSpy,
                })
            );

            const result = await runner.run("Write created.txt");

            expect(result.status).toBe("completed");
            expect(onConfirmSpy).not.toHaveBeenCalled();
            expect(result.toolResults[0]!.result.status).toBe("success");
            expect(result.classifierVerdicts).toHaveLength(0);

            const createdContent = await fs.readFile(targetFile, "utf-8");
            expect(createdContent).toBe("Hello Cuasoh!");
        });

        it("omits guardVerdict on unguarded tools and records only classifier verdicts in classifierVerdicts", async () => {
            const getTasksCall: ToolCall = {
                id: "call_get_tasks",
                function: { name: "get_tasks", arguments: {} },
            };
            const writeCall: ToolCall = {
                id: "call_guarded_write",
                function: {
                    name: "write_file",
                    arguments: {
                        filePath: path.join(tempDir, "guarded.txt"),
                        content: "ok",
                    },
                },
            };
            const shellCall: ToolCall = {
                id: "call_shell_classified",
                function: {
                    name: "run_shell",
                    arguments: { command: "pwd", cwd: tempDir },
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Checking...", tool_calls: [getTasksCall, writeCall, shellCall] }],
                        [{ content: "Done." }],
                    ]),
                })
            );

            const directRes = await runner.dispatchTool("get_tasks", {});
            expect(directRes.status).toBe("success");
            expect(directRes.metadata?.guardVerdict).toBeUndefined();

            const result = await runner.run("Run unguarded, file-guarded, and shell tools");
            expect(result.status).toBe("completed");
            expect(result.toolResults).toHaveLength(3);
            expect(result.toolResults[0]!.guardVerdict).toBeUndefined();
            expect(result.toolResults[0]!.result.metadata?.guardVerdict).toBeUndefined();
            expect(result.toolResults[1]!.guardVerdict).toEqual({ action: "allow" });

            expect(result.classifierVerdicts).toHaveLength(1);
            expect(result.classifierVerdicts[0]!.toolName).toBe("run_shell");
            expect(result.classifierVerdicts[0]!.tier).toBe("static");
            expect(runner.getRecordedClassifierVerdicts()).toHaveLength(1);
        });
    });

    describe("Auto Mode OFF & Fail-Closed Confirmation", () => {
        it("defaults onConfirm to reject-all (fail-closed) when omitted", async () => {
            const safeToolCall: ToolCall = {
                id: "call_echo_fail_closed",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo 'should not run'", cwd: tempDir },
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    provider: makeMockProvider([
                        [{ content: "Running...", tool_calls: [safeToolCall] }],
                        [{ content: "Denied by default." }],
                    ]),
                })
            );

            const result = await runner.run("Run echo");
            expect(result.toolResults[0]!.result.status).toBe("denied");
            expect(result.confirmations).toHaveLength(1);
            expect(result.confirmations[0]!.decision).toBe("reject");
            expect(result.confirmations[0]!.approved).toBe(false);

            const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "headless-forced-reject-"));
            const outsideFile = path.join(outsideDir, "secret.txt");
            await fs.writeFile(outsideFile, "data");

            const forcedRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [
                            {
                                content: "Reading outside...",
                                tool_calls: [
                                    {
                                        id: "call_forced",
                                        function: {
                                            name: "run_shell",
                                            arguments: { command: `cat ${outsideFile}` },
                                        },
                                    },
                                ],
                            },
                        ],
                        [{ content: "Blocked." }],
                    ]),
                })
            );

            const forcedRes = await forcedRunner.run("Read outside");
            expect(forcedRes.toolResults[0]!.result.status).toBe("denied");
            expect(forcedRes.confirmations[0]!.approved).toBe(false);

            await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
        });

        it("requires confirmation for shell commands even when safe, cancelling when rejected and executing when approved", async () => {
            const safeToolCall: ToolCall = {
                id: "call_pwd_off",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo 'manual approved'", cwd: tempDir },
                },
            };

            const onConfirmReject = vi.fn().mockReturnValue("reject");
            const rejectRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    provider: makeMockProvider([
                        [{ content: "Checking...", tool_calls: [safeToolCall] }],
                        [{ content: "Cancelled." }],
                    ]),
                    onConfirm: onConfirmReject,
                })
            );

            const rejectResult = await rejectRunner.run("Run echo");
            expect(onConfirmReject).toHaveBeenCalledTimes(1);
            expect(onConfirmReject.mock.calls[0]![0]).toMatchObject({
                isAutoMode: false,
                toolName: "run_shell",
            });
            expect(rejectResult.toolResults[0]!.result.status).toBe("denied");

            const onConfirmApprove = vi.fn().mockReturnValue("approve");
            const approveRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    provider: makeMockProvider([
                        [{ content: "Echoing...", tool_calls: [safeToolCall] }],
                        [{ content: "Echo finished." }],
                    ]),
                    onConfirm: onConfirmApprove,
                })
            );

            const approveResult = await approveRunner.run("Echo test");
            expect(onConfirmApprove).toHaveBeenCalledTimes(1);
            expect(approveResult.toolResults[0]!.result.status).toBe("success");
            expect(approveResult.toolResults[0]!.result.content).toContain("manual approved");
        });

        it("registers shell approval rules when user confirms with allow_always", async () => {
            const gitStatusCall: ToolCall = {
                id: "call_git_always",
                function: {
                    name: "run_shell",
                    arguments: { command: "git status", cwd: tempDir },
                },
            };

            const provider = makeMockProvider([
                [{ content: "Running git status...", tool_calls: [gitStatusCall] }],
                [{ content: "Git status completed." }],
            ]);

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    provider,
                    onConfirm: (ctx) => {
                        expect(ctx.approvalRules).toBeDefined();
                        return "allow_always";
                    },
                })
            );

            const result = await runner.run("Check git");

            expect(result.status).toBe("completed");
            expect(result.toolResults[0]!.result.status).toBe("success");

            const rules = runner.getSession().settings.shellApprovalRules;
            expect(rules).toBeDefined();
            expect(rules!.length).toBeGreaterThan(0);
        });
    });

    describe("Tool Call Correlation, Usage Accumulation, Flags & Multi-Turn Isolation", () => {
        it("correlates multiple calls to the same tool in a single turn by toolCallId", async () => {
            const call1: ToolCall = {
                id: "call_shell_a",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo first-cmd", cwd: tempDir },
                },
            };
            const call2: ToolCall = {
                id: "call_shell_b",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo second-cmd", cwd: tempDir },
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Running both...", tool_calls: [call1, call2] }],
                        [{ content: "Both ran." }],
                    ]),
                })
            );

            const result = await runner.run("Run two shell commands");
            expect(result.status).toBe("completed");
            expect(result.toolResults).toHaveLength(2);
            expect(result.toolResults[0]!.toolCallId).toBe("call_shell_a");
            expect(result.toolResults[0]!.args).toEqual({ command: "echo first-cmd", cwd: tempDir });
            expect(result.toolResults[0]!.result.content).toContain("first-cmd");

            expect(result.toolResults[1]!.toolCallId).toBe("call_shell_b");
            expect(result.toolResults[1]!.args).toEqual({ command: "echo second-cmd", cwd: tempDir });
            expect(result.toolResults[1]!.result.content).toContain("second-cmd");

            expect(result.classifierVerdicts).toHaveLength(2);
            expect(result.classifierVerdicts[0]!.command).toBe("echo first-cmd");
            expect(result.classifierVerdicts[1]!.command).toBe("echo second-cmd");
        });

        it("preserves all tool calls in result.toolCalls even when a provider reuses toolCall.id across steps", async () => {
            const step1Call: ToolCall = {
                id: "call_0",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo step-one", cwd: tempDir },
                },
            };
            const step2Call: ToolCall = {
                id: "call_0",
                function: {
                    name: "run_shell",
                    arguments: { command: "echo step-two", cwd: tempDir },
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Step 1...", tool_calls: [step1Call] }],
                        [{ content: "Step 2...", tool_calls: [step2Call] }],
                        [{ content: "Finished both steps." }],
                    ]),
                })
            );

            const result = await runner.run("Run two steps with colliding tool call IDs");
            expect(result.status).toBe("completed");
            expect(result.toolResults).toHaveLength(2);
            expect(result.toolCalls).toHaveLength(2);
            expect(result.toolCalls[0]!.function.arguments).toEqual({ command: "echo step-one", cwd: tempDir });
            expect(result.toolCalls[1]!.function.arguments).toEqual({ command: "echo step-two", cwd: tempDir });
        });

        it("accumulates usage across tool steps, updates session tokens/flags, and isolates per-turn outputs", async () => {
            const toolCall: ToolCall = {
                id: "call_pwd_turn1",
                function: {
                    name: "run_shell",
                    arguments: { command: "pwd", cwd: tempDir },
                },
            };

            const provider = makeMockProvider([
                // Turn 1, step 1
                [
                    {
                        content: "Checking...",
                        tool_calls: [toolCall],
                        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cached_tokens: 10 },
                    },
                ],
                // Turn 1, step 2 (also crosses default context_level interval >= 5000)
                [
                    {
                        content: "Turn 1 answer.",
                        usage: { prompt_tokens: 15000, completion_tokens: 1000, total_tokens: 16000, cached_tokens: 2000 },
                    },
                ],
                // Turn 2: empty assistant response
                [{ content: "" }],
            ]);

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                })
            );

            const res1 = await runner.run("Turn 1");
            expect(res1.status).toBe("completed");
            expect(res1.finalText).toBe("Turn 1 answer.");
            expect(res1.toolCalls).toHaveLength(1);
            expect(res1.usage).toEqual({
                prompt_tokens: 15100,
                completion_tokens: 1020,
                total_tokens: 16120,
                cached_tokens: 2010,
            });

            const sessAfter1 = runner.getSession();
            // uncached input: (100 - 10) + (15000 - 2000) = 13090
            expect(sessAfter1.tokensIn).toBe(13090);
            expect(sessAfter1.tokensOut).toBe(1020);
            expect(sessAfter1.tokensCache).toBe(2010);
            expect(sessAfter1.lastPromptTokens).toBe(16000);
            expect(sessAfter1.flags.some(f => f.subtype === "context_level")).toBe(true);

            const res2 = await runner.run("Turn 2");
            expect(res2.status).toBe("completed");
            expect(res2.toolCalls).toHaveLength(0);
            expect(res2.finalText).toBe("");
        });

        it("executes tools cleanly when provider emits JSON-stringified toolCall.function.arguments", async () => {
            const targetFile = path.join(tempDir, "json-string-args.txt");
            const stringArgsToolCall: ToolCall = {
                id: "call_str_write_1",
                function: {
                    name: "write_file",
                    arguments: JSON.stringify({
                        filePath: targetFile,
                        content: "Written from JSON string args",
                    }),
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider: makeMockProvider([
                        [{ content: "Writing...", tool_calls: [stringArgsToolCall] }],
                        [{ content: "Done." }],
                    ]),
                })
            );

            const result = await runner.run("Write using stringified args");
            expect(result.status).toBe("completed");
            expect(result.toolResults).toHaveLength(1);
            expect(result.toolResults[0]!.args).toEqual({
                filePath: targetFile,
                content: "Written from JSON string args",
            });
            expect(result.toolResults[0]!.result.status).toBe("success");
            expect(await fs.readFile(targetFile, "utf-8")).toBe("Written from JSON string args");
        });
    });

    describe("Shell Task Ownership, Subagents & Classifier Runtime Overrides", () => {
        it("assigns agentId 'main' so headless runs can manage background shell tasks", async () => {
            const bgCall: ToolCall = {
                id: "call_bg_1",
                function: {
                    name: "run_shell",
                    arguments: { command: "sleep 5", background: true, cwd: tempDir },
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    onConfirm: "approve-all",
                    provider: makeMockProvider([
                        [{ content: "Starting bg task...", tool_calls: [bgCall] }],
                        [{ content: "Started." }],
                    ]),
                })
            );

            const result = await runner.run("Start background sleep");
            expect(result.status).toBe("completed");
            const output = result.toolResults[0]!.result.content;
            const match = output.match(/Task ID:\s*(task-[0-9a-f]{8})/);
            expect(match).not.toBeNull();
            const taskId = match![1]!;

            const listRes = await runner.dispatchTool("list_shell", {});
            expect(listRes.status).toBe("success");
            expect(listRes.content).toContain(taskId);

            const killRes = await runner.dispatchTool("manage_shell", {
                action: "kill",
                task_id: taskId,
            });
            expect(killRes.status).toBe("success");
            expect(killRes.content).toContain("Successfully killed");
        });

        it("propagates provider and onConfirm runtimeOverrides to dispatched subagents", async () => {
            let callNum = 0;
            const sharedProvider: AIProvider = {
                name: "mock-shared",
                displayName: "Mock Shared",
                isConfigured: () => true,
                listModels: async () => [],
                chat: vi.fn((options) => {
                    callNum++;
                    const isSubagent = options.messages.some(
                        m => m.role === "system" && m.content.includes("You are a subagent operating inside")
                    );

                    return (async function* () {
                        if (!isSubagent && callNum === 1) {
                            yield {
                                content: "Dispatching subagent...",
                                tool_calls: [
                                    {
                                        id: "call_dispatch_1",
                                        function: {
                                            name: "dispatch_subagent",
                                            arguments: {
                                                role: "shell tester",
                                                prompt: "Run echo hello",
                                                permissions: "full",
                                            },
                                        },
                                    },
                                ],
                            };
                            return;
                        }
                        if (isSubagent) {
                            const hasToolResult = options.messages.some(m => m.role === "tool");
                            if (!hasToolResult) {
                                yield {
                                    content: "Subagent running shell...",
                                    tool_calls: [
                                        {
                                            id: "call_sub_shell",
                                            function: {
                                                name: "run_shell",
                                                arguments: { command: "echo from-subagent", cwd: tempDir },
                                            },
                                        },
                                    ],
                                };
                            } else {
                                yield { content: "Subagent finished after shell check." };
                            }
                            return;
                        }

                        // Wait for subagent result (sa-<hex> etc.) from the dispatched tool response
                        const dispatchToolMsg = options.messages.find(
                            m => m.role === "tool" && m.content.includes("Subagent dispatched with ID:")
                        );
                        const idMatch = dispatchToolMsg?.content.match(/ID:\s*(sa-[0-9a-f]{8})/);
                        const alreadyCollected = options.messages.some(
                            m => m.role === "tool" && m.metadata?.tool?.name === "get_subagent_results"
                        );
                        if (idMatch && !alreadyCollected) {
                            yield {
                                content: "Collecting subagent result...",
                                tool_calls: [
                                    {
                                        id: "call_get_res",
                                        function: {
                                            name: "get_subagent_results",
                                            arguments: { ids: [idMatch[1]!] },
                                        },
                                    },
                                ],
                            };
                        } else {
                            yield { content: "Main done." };
                        }
                    })();
                }),
            } as unknown as AIProvider;

            const seenConfirmations: string[] = [];
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: false,
                    maxSteps: 10,
                    provider: sharedProvider,
                    onConfirm: (ctx) => {
                        seenConfirmations.push(ctx.toolName);
                        return ctx.toolName === "dispatch_subagent" ? "approve" : "reject";
                    },
                })
            );

            const result = await runner.run("Use a subagent");
            expect(result.status).toBe("completed");
            expect(result.finalText).toBe("Main done.");
            expect(seenConfirmations).toContain("dispatch_subagent");
            expect(seenConfirmations).toContain("run_shell");
            const shellConfirmation = runner
                .getRecordedConfirmations()
                .find(c => c.toolName === "run_shell");
            expect(shellConfirmation?.approved).toBe(false);
        });

        it("uses runner provider for Tier-3 LLM shell classification via runtimeOverrides", async () => {
            vi.spyOn(configModule, "loadConfig").mockResolvedValue({
                activeProvider: "ollama",
                model: "qwen3:4b",
                providers: { ollama: {} },
            });

            const provider: AIProvider = {
                name: "mock-llm-guard",
                displayName: "Mock LLM Guard",
                isConfigured: () => true,
                listModels: async () => [],
                chat: vi.fn((options) => {
                    const isClassifier = options.messages.some(
                        m => m.role === "system" && m.content === SHELL_CLASSIFIER_SYSTEM_PROMPT
                    );
                    return (async function* () {
                        if (isClassifier) {
                            yield {
                                content: JSON.stringify({
                                    decision: "allow",
                                    category: "safe_local",
                                    reason: "Inline node print is safe.",
                                }),
                            };
                            return;
                        }
                        const hasToolRes = options.messages.some(m => m.role === "tool");
                        if (!hasToolRes) {
                            yield {
                                content: "Running node...",
                                tool_calls: [
                                    {
                                        id: "call_node_1",
                                        function: {
                                            name: "run_shell",
                                            arguments: {
                                                command: 'node -e "console.log(\'tier3-ok\')"',
                                                cwd: tempDir,
                                            },
                                        },
                                    },
                                ],
                            };
                        } else {
                            yield { content: "Node ran cleanly." };
                        }
                    })();
                }),
            } as unknown as AIProvider;

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                })
            );

            const result = await runner.run("Run inline node command");
            expect(result.status).toBe("completed");
            expect(result.toolResults[0]!.result.status).toBe("success");
            expect(result.toolResults[0]!.result.content).toContain("tier3-ok");
            expect(result.classifierVerdicts[0]!.tier).toBe("llm");
            expect(result.classifierVerdicts[0]!.action).toBe("allow");
        });
    });

    describe("Session Overrides, Runner Isolation & Turn Option Restoration", () => {
        it("applies option overrides onto provided session without mutating caller object", async () => {
            const existingSession: Session = {
                id: "custom-sess",
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                tokensIn: 0,
                tokensOut: 0,
                lastPromptTokens: 0,
                contextLength: 131_072,
                messages: [],
                tasks: [],
                flags: [],
                agentMode: "build",
                rootPath: "/some/old/path",
                settings: {
                    autoAcceptEdits: true,
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    session: existingSession,
                    projectRoot: tempDir,
                    agentMode: "plan",
                    autoAcceptEdits: false,
                    provider: makeMockProvider([[{ content: "OK" }]]),
                })
            );

            await runner.init();
            const live = runner.getSession();
            expect(live.rootPath).toBe(tempDir);
            expect(live.agentMode).toBe("plan");
            expect(live.settings.autoAcceptEdits).toBe(false);

            // Original object remained untouched
            expect(existingSession.rootPath).toBe("/some/old/path");
            expect(existingSession.agentMode).toBe("build");
            expect(existingSession.settings.autoAcceptEdits).toBe(true);
        });

        it("keeps separate HeadlessRunner instances isolated across getSession() and restores turnOptions", async () => {
            const runnerA = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "runner-a",
                    autoAcceptEdits: true,
                    agentMode: "build",
                    provider: makeMockProvider([[{ content: "From A" }]]),
                })
            );
            const runnerB = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "runner-b",
                    provider: makeMockProvider([[{ content: "From B" }]]),
                })
            );

            await runnerA.init();
            await runnerB.init();

            expect(runnerA.getSession().id).toBe("runner-a");
            expect(runnerB.getSession().id).toBe("runner-b");

            const resA = await runnerA.run("Run with temp turn options", {
                autoAcceptEdits: false,
                agentMode: "plan",
            });
            expect(resA.status).toBe("completed");
            expect(runnerA.isAutoMode()).toBe(true);
            expect(runnerA.getSession().agentMode).toBe("build");
        });
    });

    describe("Plan Mode Enforcement & Direct Tool Dispatch", () => {
        it("blocks write operations when running in Plan mode", async () => {
            const targetFile = path.join(tempDir, "plan-denied.txt");
            const writeToolCall: ToolCall = {
                id: "call_plan_write",
                function: {
                    name: "write_file",
                    arguments: { filePath: targetFile, content: "Should be denied" },
                },
            };

            const provider = makeMockProvider([
                [{ content: "Attempting write...", tool_calls: [writeToolCall] }],
                [{ content: "Plan mode prevents writing." }],
            ]);

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    agentMode: "plan",
                    provider,
                })
            );

            const result = await runner.run("Write a file");

            expect(result.status).toBe("completed");
            expect(result.toolResults[0]!.result.status).toBe("denied");
            expect(result.toolResults[0]!.result.content).toContain("Writes are not allowed in plan mode");
        });

        it("directly dispatches tools via dispatchTool with confirmation support", async () => {
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([]),
                    autoAcceptEdits: false,
                    onConfirm: "approve-all",
                })
            );

            const result = await runner.dispatchTool("run_shell", {
                command: "echo 'direct dispatch'",
                cwd: tempDir,
            });

            expect(result.status).toBe("success");
            expect(result.content).toContain("direct dispatch");
            expect(runner.getRecordedConfirmations()).toHaveLength(1);
        });
    });

    describe("Multi-turn Conversations, Abort, Timeouts, MaxSteps & Dispose", () => {
        it("maintains conversation history across multiple turns in runConversation", async () => {
            const provider = makeMockProvider([
                [{ content: "I have recorded your name as Alice." }],
                [{ content: "Your name is Alice." }],
            ]);

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    provider,
                })
            );

            const results = await runner.runConversation([
                "My name is Alice.",
                "What is my name?",
            ]);

            expect(results).toHaveLength(2);
            expect(results[0]!.finalText).toBe("I have recorded your name as Alice.");
            expect(results[1]!.finalText).toBe("Your name is Alice.");

            const finalSession = runner.getSession();
            expect(finalSession.messages.filter(m => m.role === "user")).toHaveLength(2);
            expect(finalSession.messages.filter(m => m.role === "assistant")).toHaveLength(2);
        });

        it("aborts execution cleanly when abort() is invoked", async () => {
            const provider: AIProvider = {
                name: "mock-hanging",
                displayName: "Mock Hanging",
                isConfigured: () => true,
                listModels: async () => [],
                chat: vi.fn((options) => {
                    return (async function* () {
                        await new Promise((_, reject) => {
                            options.signal?.addEventListener("abort", () => {
                                reject(new DOMException("Aborted", "AbortError"));
                            });
                        });
                        yield { content: "Unreachable" };
                    })();
                }),
            } as unknown as AIProvider;

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider,
                })
            );

            const runPromise = runner.run("Hang forever");
            setTimeout(() => runner.abort(), 20);

            const result = await runPromise;
            expect(result.status).toBe("aborted");
        });

        it("respects pre-aborted AbortSignal without calling provider", async () => {
            const ac = new AbortController();
            ac.abort();

            const provider = makeMockProvider([[{ content: "Should not run" }]]);
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider,
                    signal: ac.signal,
                })
            );

            const result = await runner.run("Hello");
            expect(result.status).toBe("aborted");
            expect((provider.chat as any)).not.toHaveBeenCalled();
        });

        it("enforces maxSteps cap and timeoutMs wall-clock limit, and dispose() clears sessionStore", async () => {
            const loopingCall: ToolCall = {
                id: "call_loop",
                function: {
                    name: "run_shell",
                    arguments: { command: "pwd", cwd: tempDir },
                },
            };

            const maxStepsRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    autoAcceptEdits: true,
                    maxSteps: 1,
                    provider: makeMockProvider([
                        [{ content: "Step 1", tool_calls: [loopingCall] }],
                        [{ content: "Step 2 should not execute" }],
                    ]),
                })
            );

            const maxStepsResult = await maxStepsRunner.run("Loop");
            expect(maxStepsResult.status).toBe("error");
            expect(maxStepsResult.error).toMatch(/Maximum agent loop steps \(1\) exceeded/);

            const timeoutRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    timeoutMs: 30,
                    provider: {
                        name: "mock-slow",
                        displayName: "Mock Slow",
                        isConfigured: () => true,
                        listModels: async () => [],
                        chat: vi.fn((options) => {
                            return (async function* () {
                                await new Promise((_, reject) => {
                                    options.signal?.addEventListener("abort", () => {
                                        reject(new DOMException("Aborted", "AbortError"));
                                    });
                                });
                                yield { content: "Unreachable" };
                            })();
                        }),
                    } as unknown as AIProvider,
                })
            );

            const timeoutResult = await timeoutRunner.run("Slow request");
            expect(timeoutResult.status).toBe("error");
            expect(timeoutResult.error).toMatch(/timed out after 30ms/i);

            const disposeRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "dispose-check",
                    provider: makeMockProvider([]),
                })
            );
            await disposeRunner.init();
            expect(sessionStore.getSnapshot()?.id).toBe("dispose-check");
            await disposeRunner.dispose();
            expect(sessionStore.getSnapshot()).toBeNull();
            await expect(disposeRunner.run("After dispose")).rejects.toThrow(/disposed/i);
        });

        it("keeps sessionStore null and does not overwrite a subsequent runner when dispose() is called during an active run()", async () => {
            let notifyChatStarted!: () => void;
            const chatStarted = new Promise<void>(resolve => {
                notifyChatStarted = resolve;
            });

            const hangingProvider: AIProvider = {
                name: "mock-hanging-dispose",
                displayName: "Mock Hanging Dispose",
                isConfigured: () => true,
                listModels: async () => [],
                chat: vi.fn((options) => {
                    return (async function* () {
                        notifyChatStarted();
                        await new Promise((_, reject) => {
                            options.signal?.addEventListener("abort", () => {
                                reject(new DOMException("Aborted", "AbortError"));
                            });
                        });
                        yield { content: "Unreachable" };
                    })();
                }),
            } as unknown as AIProvider;

            const runner1 = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "in-flight-dispose",
                    autoAcceptEdits: true,
                    agentMode: "build",
                    provider: hangingProvider,
                })
            );

            const runPromise1 = runner1.run("Hang while disposing", {
                autoAcceptEdits: false,
                agentMode: "plan",
            });
            await chatStarted;

            await runner1.dispose();
            const res1 = await runPromise1;

            expect(res1.status).toBe("aborted");
            expect(sessionStore.getSnapshot()).toBeNull();

            // Also verify a disposed run unwinding slightly later does not clobber a subsequent runner
            let notifyDelayedStarted!: () => void;
            const delayedStarted = new Promise<void>(resolve => {
                notifyDelayedStarted = resolve;
            });
            const delayedAbortProvider: AIProvider = {
                name: "mock-delayed-abort",
                displayName: "Mock Delayed Abort",
                isConfigured: () => true,
                listModels: async () => [],
                chat: vi.fn((options) => {
                    return (async function* () {
                        notifyDelayedStarted();
                        await new Promise((_, reject) => {
                            options.signal?.addEventListener("abort", () => {
                                setTimeout(() => {
                                    reject(new DOMException("Aborted", "AbortError"));
                                }, 30);
                            });
                        });
                        yield { content: "Unreachable" };
                    })();
                }),
            } as unknown as AIProvider;

            const runner2 = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "delayed-dispose",
                    provider: delayedAbortProvider,
                })
            );
            const runPromise2 = runner2.run("Delayed unwind");
            await delayedStarted;

            await runner2.dispose();
            expect(sessionStore.getSnapshot()).toBeNull();

            const runner3 = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    sessionId: "subsequent-runner",
                    provider: makeMockProvider([]),
                })
            );
            await runner3.init();
            expect(sessionStore.getSnapshot()?.id).toBe("subsequent-runner");

            const res2 = await runPromise2;
            expect(res2.status).toBe("aborted");
            expect(sessionStore.getSnapshot()?.id).toBe("subsequent-runner");
        });

        it("does not apply allow_dir side effects or record approval when aborted while awaiting async onConfirm", async () => {
            const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "headless-abort-confirm-"));
            const outsideFile = path.join(externalDir, "note.txt");
            await fs.writeFile(outsideFile, "secret");

            try {
                let notifyConfirmEntered!: () => void;
                const confirmEntered = new Promise<void>(resolve => {
                    notifyConfirmEntered = resolve;
                });
                let resolveConfirm!: (decision: "allow_dir") => void;
                const confirmDecision = new Promise<"allow_dir">(resolve => {
                    resolveConfirm = resolve;
                });

                const outsideCall: ToolCall = {
                    id: "call_outside_abort",
                    function: {
                        name: "run_shell",
                        arguments: { command: `cat ${outsideFile}` },
                    },
                };

                const runner = trackRunner(
                    createHeadlessRunner({
                        projectRoot: tempDir,
                        autoAcceptEdits: true,
                        provider: makeMockProvider([
                            [{ content: "Reading external file...", tool_calls: [outsideCall] }],
                            [{ content: "Should not reach second step." }],
                        ]),
                        onConfirm: async () => {
                            notifyConfirmEntered();
                            return await confirmDecision;
                        },
                    })
                );

                const runPromise = runner.run("Inspect outside file");
                await confirmEntered;

                runner.abort();
                resolveConfirm("allow_dir");

                const result = await runPromise;
                expect(result.status).toBe("aborted");
                expect(runner.getSession().settings.allowedDirs).not.toContain(externalDir);
                expect(result.confirmations).toHaveLength(0);
                expect(runner.getRecordedConfirmations()).toHaveLength(0);
            } finally {
                await fs.rm(externalDir, { recursive: true, force: true }).catch(() => {});
            }
        });
    });

    describe("CLI Argument Parsing", () => {
        it("parses positional words, value flags, repeatable allowed-dir, defaults, and errors", () => {
            const basic = parseHeadlessCliArgs(["fix", "the", "bug"]);
            expect(basic.ok).toBe(true);
            if (basic.ok) {
                expect(basic.options.prompt).toBe("fix the bug");
                expect(basic.options.confirmMode).toBe("reject-all");
                expect(basic.options.persistSession).toBe(false);
                expect(basic.options.useDefaultSystemPrompt).toBe(true);
            }

            const complex = parseHeadlessCliArgs([
                "-p",
                "Run checks",
                "--provider=openai",
                "--model",
                "gpt-4o",
                "--root",
                "/tmp/proj",
                "--session",
                "abc123",
                "--allowed-dir",
                "/tmp/a",
                "--allowed-dir=/tmp/b",
                "--no-auto",
                "--approve-all",
                "--plan",
                "--effort=high",
                "--no-thinking",
                "--no-system-prompt",
                "--max-tokens",
                "32768",
                "--max-steps",
                "4",
                "--timeout=5000",
                "--stream-json",
                "--verbose",
            ]);
            expect(complex.ok).toBe(true);
            if (complex.ok) {
                expect(complex.options).toMatchObject({
                    prompt: "Run checks",
                    providerName: "openai",
                    model: "gpt-4o",
                    projectRoot: "/tmp/proj",
                    sessionId: "abc123",
                    persistSession: true,
                    allowedDirs: ["/tmp/a", "/tmp/b"],
                    auto: false,
                    confirmMode: "approve-all",
                    agentMode: "plan",
                    reasoningEffort: "high",
                    thinking: false,
                    useDefaultSystemPrompt: false,
                    maxTokens: 32768,
                    maxSteps: 4,
                    timeoutMs: 5000,
                    streamJson: true,
                    verbose: true,
                });
            }

            const noPersistSession = parseHeadlessCliArgs(["--session", "s1", "--no-persist", "hi"]);
            expect(noPersistSession.ok).toBe(true);
            if (noPersistSession.ok) {
                expect(noPersistSession.options.persistSession).toBe(false);
            }

            // Omitted root/auto/agentMode remain undefined so resumed sessions keep stored settings
            const resumeArgs = parseHeadlessCliArgs(["--session", "s1", "continue"]);
            expect(resumeArgs.ok).toBe(true);
            if (resumeArgs.ok) {
                expect(resumeArgs.options.projectRoot).toBeUndefined();
                expect(resumeArgs.options.auto).toBeUndefined();
                expect(resumeArgs.options.skipPermissions).toBeUndefined();
                expect(resumeArgs.options.agentMode).toBeUndefined();
            }

            // --headless / --print act as no-op flags, do not eat -p values, and work post-`--` as prompt text
            const noopFlags = parseHeadlessCliArgs(["--headless", "--print", "hi"]);
            expect(noopFlags.ok).toBe(true);
            if (noopFlags.ok) {
                expect(noopFlags.options.prompt).toBe("hi");
            }

            const promptValueHeadless = parseHeadlessCliArgs(["-p", "--headless"]);
            expect(promptValueHeadless.ok).toBe(true);
            if (promptValueHeadless.ok) {
                expect(promptValueHeadless.options.prompt).toBe("--headless");
            }

            const postSeparator = parseHeadlessCliArgs(["--headless", "--", "explain", "--print"]);
            expect(postSeparator.ok).toBe(true);
            if (postSeparator.ok) {
                expect(postSeparator.options.prompt).toBe("explain --print");
            }

            expect(parseHeadlessCliArgs(["--unknown-flag", "hi"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--model"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--json", "--stream-json", "hi"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--max-steps", "0", "hi"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--max-tokens", "0", "hi"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--max-tokens", "-10", "hi"]).ok).toBe(false);
            expect(parseHeadlessCliArgs(["--max-tokens"]).ok).toBe(false);
            const inlineMaxTokens = parseHeadlessCliArgs(["--max-tokens=49152", "hi"]);
            expect(inlineMaxTokens.ok).toBe(true);
            if (inlineMaxTokens.ok) {
                expect(inlineMaxTokens.options.maxTokens).toBe(49152);
            }
        });

        it("preserves persisted rootPath, agentMode, and autoAcceptEdits when resuming via CLI unless explicitly overridden", async () => {
            const sessionId = `cli-resume-${randomUUID().slice(0, 8)}`;
            const sessionDir = getSessionDir(sessionId);
            const savedRoot = path.join(tempDir, "saved-workspace");
            const overrideRoot = path.join(tempDir, "override-workspace");
            await fs.mkdir(savedRoot, { recursive: true });
            await fs.mkdir(overrideRoot, { recursive: true });

            const prevExitCode = process.exitCode;
            try {
                // Seed persisted session with non-default settings (plan mode, auto=false, custom root)
                const seedRunner = trackRunner(
                    createHeadlessRunner({
                        projectRoot: savedRoot,
                        sessionId,
                        persistSession: true,
                        agentMode: "plan",
                        autoAcceptEdits: false,
                        provider: makeMockProvider([[{ content: "Seeded." }]]),
                    })
                );
                await seedRunner.run("Initial turn");
                await seedRunner.dispose();

                let outBuf = "";
                let errBuf = "";
                const exit1 = await runHeadlessCli(
                    ["--session", sessionId, "--json", "continue"],
                    {
                        stdout: { write: (chunk: string) => { outBuf += chunk; } },
                        stderr: { write: (chunk: string) => { errBuf += chunk; } },
                        runnerOptionsOverrides: {
                            provider: makeMockProvider([[{ content: "Resumed turn." }]]),
                        },
                    }
                );
                expect(exit1).toBe(0);
                expect(errBuf).toBe("");

                const resumed = await loadSession(getSessionPath(sessionId), { trackLive: false });
                expect(resumed).not.toBeNull();
                expect(resumed!.rootPath).toBe(savedRoot);
                expect(resumed!.agentMode).toBe("plan");
                expect(resumed!.settings.autoAcceptEdits).toBe(false);

                // Now explicitly override via CLI flags
                outBuf = "";
                const exit2 = await runHeadlessCli(
                    [
                        "--session",
                        sessionId,
                        "--root",
                        overrideRoot,
                        "--build",
                        "--auto",
                        "--json",
                        "override now",
                    ],
                    {
                        stdout: { write: (chunk: string) => { outBuf += chunk; } },
                        stderr: { write: (chunk: string) => { errBuf += chunk; } },
                        runnerOptionsOverrides: {
                            provider: makeMockProvider([[{ content: "Overridden turn." }]]),
                        },
                    }
                );
                expect(exit2).toBe(0);

                const overridden = await loadSession(getSessionPath(sessionId), { trackLive: false });
                expect(overridden).not.toBeNull();
                expect(overridden!.rootPath).toBe(overrideRoot);
                expect(overridden!.agentMode).toBe("build");
                expect(overridden!.settings.autoAcceptEdits).toBe(true);
            } finally {
                process.exitCode = prevExitCode;
                await deleteSessionDir(sessionDir).catch(() => {});
            }
        });

        it("returns exit codes from runHeadlessCli without mutating process.exitCode", async () => {
            const prevExitCode = process.exitCode;
            process.exitCode = 42;
            try {
                let errOut = "";
                const badExit = await runHeadlessCli(["--unknown-flag", "hi"], {
                    stdout: { write: () => {} },
                    stderr: { write: (chunk: string) => { errOut += chunk; } },
                });
                expect(badExit).toBe(2);
                expect(errOut).toContain("Unknown option");
                expect(process.exitCode).toBe(42);

                let helpOut = "";
                const helpExit = await runHeadlessCli(["--help"], {
                    stdout: { write: (chunk: string) => { helpOut += chunk; } },
                    stderr: { write: () => {} },
                });
                expect(helpExit).toBe(0);
                expect(helpOut).toContain("Usage:");
                expect(process.exitCode).toBe(42);
            } finally {
                process.exitCode = prevExitCode;
            }
        });
    });

    describe("ask_user integration", () => {
        it("omits ask_user from default tools when onAskUser is not provided and returns non-interactive error on dispatchTool", async () => {
            const provider = makeMockProvider([[{ content: "Proceeding autonomously." }]]);
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider,
                })
            );

            const res = await runner.run("Build feature");
            expect(res.status).toBe("completed");
            expect(res.userQuestions).toEqual([]);

            const passedTools = ((provider.chat as any).mock.calls[0]?.[0]?.tools ?? []).map(
                (t: any) => t.function.name
            );
            expect(passedTools).not.toContain("ask_user");

            const direct = await runner.dispatchTool("ask_user", {
                questions: [{ question: "Which style?" }],
            });
            expect(direct.status).toBe("error");
            expect(direct.content).toMatch(/non-interactive/i);
        });

        it("includes and resolves ask_user via onAskUser even when autoAcceptEdits and skipPermissions are true", async () => {
            const provider = makeMockProvider([
                [
                    {
                        tool_calls: [
                            {
                                id: "call_ask_1",
                                type: "function",
                                function: {
                                    name: "ask_user",
                                    arguments: {
                                        questions: [
                                            {
                                                id: "auth",
                                                header: "Auth",
                                                question: "Which auth?",
                                                options: [{ label: "JWT" }, { label: "Session" }],
                                            },
                                        ],
                                    },
                                },
                            },
                        ],
                    },
                ],
                [{ content: "Using JWT." }],
            ]);

            const onAskUser = vi.fn(async (req) => ({
                status: "answered" as const,
                answers: [{ questionId: req.questions[0]!.id, selected: ["JWT"] }],
            }));

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider,
                    autoAcceptEdits: true,
                    skipPermissions: true,
                    onAskUser,
                })
            );

            const res = await runner.run("Add auth");
            expect(res.status).toBe("completed");
            expect(res.finalText).toBe("Using JWT.");
            expect(onAskUser).toHaveBeenCalledOnce();
            expect(res.userQuestions).toHaveLength(1);
            expect(res.userQuestions[0]!.response).toEqual({
                status: "answered",
                answers: [{ questionId: "auth", selected: ["JWT"] }],
            });
            expect(runner.getRecordedUserQuestions()).toHaveLength(1);

            const passedTools = ((provider.chat as any).mock.calls[0]?.[0]?.tools ?? []).map(
                (t: any) => t.function.name
            );
            expect(passedTools).toContain("ask_user");
        });

        it("supports cancellation via onAskUser: 'cancel' on direct dispatch or custom cancelled response", async () => {
            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    onAskUser: "cancel",
                    provider: makeMockProvider([
                        [
                            {
                                tool_calls: [
                                    {
                                        id: "call_ask_2",
                                        type: "function",
                                        function: {
                                            name: "ask_user",
                                            arguments: {
                                                questions: [{ question: "Proceed?" }],
                                            },
                                        },
                                    },
                                ],
                            },
                        ],
                        [{ content: "Okay, using defaults." }],
                    ]),
                })
            );

            // When onAskUser is "cancel" (not a function), ask_user is omitted from default LLM tools
            const direct = await runner.dispatchTool("ask_user", {
                questions: [{ question: "Proceed?" }],
            });
            expect(direct.status).toBe("denied");
            expect(direct.content).toMatch(/without answering/i);

            // Custom handler returning cancelled records cancellation and returns denied tool result
            const customRes = await runner.run("Try asking", {
                onAskUser: async () => ({ status: "cancelled" }),
            });
            expect(customRes.status).toBe("completed");
            expect(customRes.toolResults[0]?.result.status).toBe("denied");
            expect(customRes.userQuestions[0]?.response).toEqual({ status: "cancelled" });
        });
    });

    describe("maxTokens resolution and length truncation handling", () => {
        it("forwards CLI --max-tokens and enforces turn > runner > providerConfig precedence", async () => {
            const receivedMaxTokens: Array<number | undefined> = [];
            const captureProvider: AIProvider = {
                name: "capture",
                displayName: "Capture",
                isConfigured: () => true,
                listModels: async () => [],
                chat: (options) => {
                    receivedMaxTokens.push(options.maxTokens);
                    return (async function* () {
                        yield { content: "ok", stopReason: "end_turn" };
                    })();
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: captureProvider,
                    model: "unknown-headless-model",
                    providerConfig: { maxTokens: 20000 },
                })
            );

            await runner.run("Turn 1 (providerConfig)");
            await runner.run("Turn 2 (turn override)", { maxTokens: 45000 });

            const cliExit = await runHeadlessCli(["--max-tokens", "32768", "Turn 3 (CLI)"], {
                stdout: { write: () => {} },
                stderr: { write: () => {} },
                runnerOptionsOverrides: {
                    projectRoot: tempDir,
                    provider: captureProvider,
                    model: "unknown-headless-model",
                },
            });

            expect(cliExit).toBe(0);
            expect(receivedMaxTokens).toEqual([20000, 45000, 32768]);
        });

        it("recovers from empty length truncation and fails with exit code 1 when retries are exhausted", async () => {
            const recoveringRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: makeMockProvider([
                        [{ thinking: "Ran out of output tokens...", stopReason: "length" }],
                        [{ content: "Recovered answer.", stopReason: "end_turn" }],
                    ]),
                })
            );

            const recovered = await recoveringRunner.run("Solve hard task");
            expect(recovered.status).toBe("completed");
            expect(recovered.finalText).toBe("Recovered answer.");
            expect(recovered.error).toBeUndefined();

            let errBuf = "";
            const exhaustedExit = await runHeadlessCli(["Solve impossible task"], {
                stdout: { write: () => {} },
                stderr: { write: (chunk: string) => { errBuf += chunk; } },
                runnerOptionsOverrides: {
                    projectRoot: tempDir,
                    provider: makeMockProvider([
                        [{ thinking: "Attempt 1", stopReason: "max_tokens" }],
                        [{ thinking: "Attempt 2", stopReason: "max_tokens" }],
                        [{ thinking: "Attempt 3", stopReason: "max_tokens" }],
                    ]),
                },
            });

            expect(exhaustedExit).toBe(1);
            expect(errBuf).toMatch(/output token limit/i);
        });

        it("preserves provider-specific catalog maxOutputTokens over canonical defaults and isolates provider overrides", async () => {
            const snowflakeReceived: Array<number | undefined> = [];
            const snowflakeProvider: AIProvider = {
                name: "snowflake-cortex",
                displayName: "Snowflake Cortex",
                isConfigured: () => true,
                listModels: async () => [],
                chat: (options) => {
                    snowflakeReceived.push(options.maxTokens);
                    return (async function* () {
                        yield { content: "ok", stopReason: "end_turn" };
                    })();
                },
            };

            const alternateReceived: Array<number | undefined> = [];
            const alternateProvider: AIProvider = {
                name: "anthropic",
                displayName: "Anthropic",
                isConfigured: () => true,
                listModels: async () => [],
                chat: (options) => {
                    alternateReceived.push(options.maxTokens);
                    return (async function* () {
                        yield { content: "ok", stopReason: "end_turn" };
                    })();
                },
            };

            const runner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: snowflakeProvider,
                    model: "claude-sonnet-4-5",
                })
            );

            try {
                await runner.init();
                updateDynamicModelCatalog({
                    anthropic: {
                        models: {
                            "claude-sonnet-4-5": {
                                reasoning: true,
                                limit: { context: 1000000, output: 64000 },
                            },
                        },
                    },
                    "snowflake-cortex": {
                        models: {
                            "claude-sonnet-4-5": {
                                reasoning: true,
                                limit: { context: 200000, output: 16384 },
                            },
                        },
                    },
                });

                await runner.run("Use provider-specific catalog limit");
                expect(snowflakeReceived).toEqual([16384]);

                // Switching provider on the same model resolves the alternate provider's limit
                await runner.run("Switch provider", { provider: alternateProvider });
                expect(alternateReceived).toEqual([64000]);
            } finally {
                clearDynamicModelCatalog();
            }

            // Provider-reported maxOutputTokens from init() must not leak to a different turnOptions.provider
            const unknownBaseReceived: Array<number | undefined> = [];
            const baseProvider: AIProvider = {
                name: "base-proxy",
                displayName: "Base Proxy",
                isConfigured: () => true,
                listModels: async () => [],
                getModelInfo: async (model) => ({
                    name: model,
                    maxOutputTokens: 20000,
                    maxOutputTokensSource: "provider",
                }),
                chat: (options) => {
                    unknownBaseReceived.push(options.maxTokens);
                    return (async function* () {
                        yield { content: "ok", stopReason: "end_turn" };
                    })();
                },
            };

            const otherReceived: Array<number | undefined> = [];
            const otherProvider: AIProvider = {
                name: "other-proxy",
                displayName: "Other Proxy",
                isConfigured: () => true,
                listModels: async () => [],
                chat: (options) => {
                    otherReceived.push(options.maxTokens);
                    return (async function* () {
                        yield { content: "ok", stopReason: "end_turn" };
                    })();
                },
            };

            const providerInfoRunner = trackRunner(
                createHeadlessRunner({
                    projectRoot: tempDir,
                    provider: baseProvider,
                    model: "unknown-shared-model",
                })
            );

            try {
                await providerInfoRunner.init();
                clearDynamicModelCatalog();

                await providerInfoRunner.run("Base provider turn");
                expect(unknownBaseReceived).toEqual([20000]);

                await providerInfoRunner.run("Alternate provider turn", { provider: otherProvider });
                expect(otherReceived).toEqual([undefined]);
            } finally {
                clearDynamicModelCatalog();
            }
        });
    });
});
