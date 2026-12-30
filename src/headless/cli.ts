#!/usr/bin/env node
import * as fsSync from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { createHeadlessRunner } from "./runner.js";
import { createStreamJsonSerializer, formatStreamJsonResult } from "./streamJson.js";
import type { HeadlessRunnerOptions } from "./types.js";
import {
    formatVerboseConfirmation,
    formatVerboseFlag,
    formatVerboseRetry,
    formatVerboseRunSummary,
    formatVerboseRunnerStart,
    formatVerboseToolComplete,
    formatVerboseToolStart,
    formatVerboseUsage,
} from "./verbose.js";
import type { AgentMode } from "../core/modes.js";
import type { ReasoningEffortLevel } from "../providers/types.js";

export interface HeadlessCliOptions {
    prompt: string;
    auto?: boolean | undefined;
    skipPermissions?: boolean | undefined;
    agentMode?: AgentMode | undefined;
    confirmMode: "approve-all" | "reject-all";
    projectRoot?: string | undefined;
    providerName?: string | undefined;
    model?: string | undefined;
    sessionId?: string | undefined;
    persistSession: boolean;
    allowedDirs: string[];
    systemPrompt?: string | undefined;
    useDefaultSystemPrompt: boolean;
    reasoningEffort?: ReasoningEffortLevel | undefined;
    thinking?: boolean | undefined;
    maxTokens?: number | undefined;
    maxSteps?: number | undefined;
    timeoutMs?: number | undefined;
    json: boolean;
    streamJson: boolean;
    verbose: boolean;
    help: boolean;
}

export type HeadlessCliParseResult =
    | { ok: true; options: HeadlessCliOptions }
    | { ok: false; error: string };

export interface RunHeadlessCliDeps {
    runnerFactory?: typeof createHeadlessRunner | undefined;
    runnerOptionsOverrides?: Partial<HeadlessRunnerOptions> | undefined;
    stdout?: { write: (chunk: string) => unknown } | undefined;
    stderr?: { write: (chunk: string) => unknown } | undefined;
}

export function formatHeadlessUsage(): string {
    return [
        "Usage: lite-code --headless [options] <prompt>",
        "   or: tsx src/headless/cli.ts [options] <prompt>",
        "",
        "Options:",
        "  -p, --prompt <text>         Prompt text (can also be passed positionally or via stdin)",
        "      --provider <name>       Configured provider name",
        "      --model <id>            Target model identifier",
        "      --root, --cwd <path>    Workspace root directory (default: cwd)",
        "      --session <id>          Resume or create a specific session ID (implies --persist)",
        "      --persist               Persist session to ~/.lite-code/sessions",
        "      --no-persist            Do not persist session (default for one-shot runs)",
        "      --auto                  Enable Auto Mode (default)",
        "      --no-auto, --manual     Disable Auto Mode and require confirmation",
        "      --skip-permissions      Skip classifier and confirmation prompts",
        "      --dangerously-skip-permissions",
        "      --approve-all           Approve all confirmation prompts",
        "      --reject-all            Reject confirmation prompts (default)",
        "      --build                 Run in build mode (default)",
        "      --plan                  Run in plan mode",
        "      --allowed-dir <path>    Allow access to an extra directory (repeatable)",
        "      --system-prompt <text>  Override the system prompt",
        "      --no-system-prompt      Omit the default system prompt",
        "      --effort <level>        Set reasoning effort level",
        "      --thinking              Enable thinking/reasoning output",
        "      --no-thinking           Disable thinking/reasoning output",
        "      --max-tokens <n>        Maximum output tokens per model response",
        "      --max-steps <n>         Maximum LLM iterations per run",
        "      --timeout <ms>          Wall-clock timeout in milliseconds",
        "      --json                  Print final HeadlessRunResult as JSON",
        "      --stream-json           Stream NDJSON delta events plus final summary result",
        "      --verbose               Log detailed tool calls, arguments, results, and events to stderr",
        "  -h, --help                  Show this help message",
    ].join("\n");
}

function parsePositiveInt(raw: string, flagName: string): number | string {
    if (!/^\d+$/.test(raw.trim())) {
        return `Invalid value for ${flagName}: expected a positive integer, got "${raw}".`;
    }
    const val = Number(raw.trim());
    if (!Number.isSafeInteger(val) || val <= 0) {
        return `Invalid value for ${flagName}: expected a positive integer, got "${raw}".`;
    }
    return val;
}

export function parseHeadlessCliArgs(argv: string[]): HeadlessCliParseResult {
    const positionals: string[] = [];
    let explicitPrompt: string | undefined = undefined;
    let auto: boolean | undefined = undefined;
    let skipPermissions: boolean | undefined = undefined;
    let agentMode: AgentMode | undefined = undefined;
    let confirmMode: "approve-all" | "reject-all" = "reject-all";
    let projectRoot: string | undefined = undefined;
    let providerName: string | undefined = undefined;
    let model: string | undefined = undefined;
    let sessionId: string | undefined = undefined;
    let persistExplicit: boolean | undefined = undefined;
    const allowedDirs: string[] = [];
    let systemPrompt: string | undefined = undefined;
    let useDefaultSystemPrompt = true;
    let reasoningEffort: ReasoningEffortLevel | undefined = undefined;
    let thinking: boolean | undefined = undefined;
    let maxTokens: number | undefined = undefined;
    let maxSteps: number | undefined = undefined;
    let timeoutMs: number | undefined = undefined;
    let json = false;
    let streamJson = false;
    let verbose = false;
    let help = false;
    let endOfFlags = false;

    const valueFlags = new Set([
        "-p",
        "--prompt",
        "--provider",
        "--model",
        "--root",
        "--cwd",
        "--session",
        "--allowed-dir",
        "--system-prompt",
        "--effort",
        "--max-tokens",
        "--max-steps",
        "--timeout",
    ]);

    for (let i = 0; i < argv.length; i++) {
        const token = argv[i]!;

        if (endOfFlags) {
            positionals.push(token);
            continue;
        }

        if (token === "--") {
            endOfFlags = true;
            continue;
        }

        if (token === "-") {
            positionals.push(token);
            continue;
        }

        if (!token.startsWith("-")) {
            positionals.push(token);
            continue;
        }

        let flag = token;
        let inlineValue: string | undefined = undefined;
        if (token.startsWith("--")) {
            const eqIdx = token.indexOf("=");
            if (eqIdx !== -1) {
                flag = token.slice(0, eqIdx);
                inlineValue = token.slice(eqIdx + 1);
            }
        }

        if (valueFlags.has(flag)) {
            let val: string;
            if (inlineValue !== undefined) {
                val = inlineValue;
            } else {
                if (i + 1 >= argv.length) {
                    return { ok: false, error: `Missing value for option ${flag}.` };
                }
                val = argv[++i]!;
            }

            switch (flag) {
                case "-p":
                case "--prompt":
                    explicitPrompt = val;
                    break;
                case "--provider":
                    providerName = val;
                    break;
                case "--model":
                    model = val;
                    break;
                case "--root":
                case "--cwd":
                    projectRoot = val;
                    break;
                case "--session":
                    sessionId = val;
                    break;
                case "--allowed-dir":
                    allowedDirs.push(val);
                    break;
                case "--system-prompt":
                    systemPrompt = val;
                    break;
                case "--effort":
                    reasoningEffort = val as ReasoningEffortLevel;
                    break;
                case "--max-tokens": {
                    const parsedInt = parsePositiveInt(val, flag);
                    if (typeof parsedInt === "string") {
                        return { ok: false, error: parsedInt };
                    }
                    maxTokens = parsedInt;
                    break;
                }
                case "--max-steps": {
                    const parsedInt = parsePositiveInt(val, flag);
                    if (typeof parsedInt === "string") {
                        return { ok: false, error: parsedInt };
                    }
                    maxSteps = parsedInt;
                    break;
                }
                case "--timeout": {
                    const parsedInt = parsePositiveInt(val, flag);
                    if (typeof parsedInt === "string") {
                        return { ok: false, error: parsedInt };
                    }
                    timeoutMs = parsedInt;
                    break;
                }
            }
            continue;
        }

        if (inlineValue !== undefined) {
            return { ok: false, error: `Option ${flag} does not accept a value.` };
        }

        switch (flag) {
            case "-h":
            case "--help":
                help = true;
                break;
            case "--headless":
            case "--print":
                break;
            case "--auto":
                auto = true;
                if (skipPermissions === true) {
                    skipPermissions = false;
                }
                break;
            case "--no-auto":
            case "--manual":
                auto = false;
                skipPermissions = false;
                break;
            case "--skip-permissions":
            case "--dangerously-skip-permissions":
                skipPermissions = true;
                auto = true;
                break;
            case "--approve-all":
                confirmMode = "approve-all";
                break;
            case "--reject-all":
                confirmMode = "reject-all";
                break;
            case "--plan":
                agentMode = "plan";
                break;
            case "--build":
                agentMode = "build";
                break;
            case "--persist":
                persistExplicit = true;
                break;
            case "--no-persist":
                persistExplicit = false;
                break;
            case "--no-system-prompt":
                useDefaultSystemPrompt = false;
                break;
            case "--thinking":
                thinking = true;
                break;
            case "--no-thinking":
                thinking = false;
                break;
            case "--json":
                json = true;
                break;
            case "--stream-json":
                streamJson = true;
                break;
            case "--verbose":
                verbose = true;
                break;
            default:
                return { ok: false, error: `Unknown option: ${flag}` };
        }
    }

    if (json && streamJson) {
        return { ok: false, error: "Cannot combine --json and --stream-json." };
    }

    const prompt = explicitPrompt !== undefined ? explicitPrompt : positionals.join(" ");
    const persistSession = persistExplicit ?? Boolean(sessionId);

    return {
        ok: true,
        options: {
            prompt,
            auto,
            skipPermissions,
            agentMode,
            confirmMode,
            projectRoot,
            providerName,
            model,
            sessionId,
            persistSession,
            allowedDirs,
            systemPrompt,
            useDefaultSystemPrompt,
            reasoningEffort,
            thinking,
            maxTokens,
            maxSteps,
            timeoutMs,
            json,
            streamJson,
            verbose,
            help,
        },
    };
}

async function readStdinIfAvailable(): Promise<string> {
    if (process.stdin.isTTY) return "";
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks).toString("utf-8").trim();
}

export async function runHeadlessCli(
    argv: string[] = process.argv.slice(2),
    deps?: RunHeadlessCliDeps
): Promise<number> {
    const stdout = deps?.stdout ?? process.stdout;
    const stderr = deps?.stderr ?? process.stderr;
    const createRunner = deps?.runnerFactory ?? createHeadlessRunner;

    const parsedResult = parseHeadlessCliArgs(argv);
    if (!parsedResult.ok) {
        stderr.write(`${parsedResult.error}\n\n${formatHeadlessUsage()}\n`);
        return 2;
    }

    const opts = parsedResult.options;
    if (opts.help) {
        stdout.write(`${formatHeadlessUsage()}\n`);
        return 0;
    }

    let prompt = opts.prompt;
    if ((!prompt || prompt === "-") && !process.stdin.isTTY) {
        const stdinText = await readStdinIfAvailable();
        if (stdinText) {
            prompt = stdinText;
        } else if (prompt === "-") {
            prompt = "";
        }
    }

    if (!prompt.trim()) {
        stderr.write(`${formatHeadlessUsage()}\n`);
        return 1;
    }

    let streamedLen = 0;
    let wroteAnyChunk = false;
    let endedWithNewline = true;
    let stepCount = 0;
    let pendingRetry = false;
    const runStartMs = Date.now();
    const streamJsonSerializer = opts.streamJson ? createStreamJsonSerializer() : null;

    const writeStdoutText = (text: string) => {
        if (!text) return;
        stdout.write(text);
        wroteAnyChunk = true;
        endedWithNewline = text.endsWith("\n");
    };

    const writeVerbose = (line: string) => {
        if (!opts.verbose || opts.streamJson) return;
        if (!opts.json && streamedLen > 0 && !endedWithNewline) {
            writeStdoutText("\n");
        }
        stderr.write(`${line}\n`);
    };

    const overrideOnConfirmation = deps?.runnerOptionsOverrides?.onConfirmation;
    const overrideOnEvent = deps?.runnerOptionsOverrides?.onEvent;

    const runner = createRunner({
        projectRoot: opts.projectRoot,
        providerName: opts.providerName,
        model: opts.model,
        sessionId: opts.sessionId,
        persistSession: opts.persistSession,
        autoAcceptEdits: opts.auto,
        skipPermissions: opts.skipPermissions,
        agentMode: opts.agentMode,
        allowedDirs: opts.allowedDirs.length > 0 ? opts.allowedDirs : undefined,
        systemPrompt: opts.systemPrompt,
        useDefaultSystemPrompt: opts.useDefaultSystemPrompt,
        reasoningEffort: opts.reasoningEffort,
        thinking: opts.thinking,
        maxTokens: opts.maxTokens,
        maxSteps: opts.maxSteps,
        timeoutMs: opts.timeoutMs,
        onConfirm: opts.confirmMode,
        ...deps?.runnerOptionsOverrides,
        onConfirmation: (confirmation) => {
            overrideOnConfirmation?.(confirmation);
            writeVerbose(formatVerboseConfirmation(confirmation));
        },
        onEvent: (event) => {
            overrideOnEvent?.(event);

            if (streamJsonSerializer) {
                const serialized = streamJsonSerializer.serializeEvent(event);
                if (serialized) {
                    stdout.write(JSON.stringify(serialized) + "\n");
                }
                return;
            }

            switch (event.type) {
                case "loading": {
                    streamedLen = 0;
                    if (!pendingRetry) {
                        stepCount++;
                    }
                    writeVerbose(
                        pendingRetry
                            ? `[step ${stepCount}] retrying model request...`
                            : `[step ${stepCount}] requesting model...`
                    );
                    pendingRetry = false;
                    break;
                }
                case "thinking":
                    writeVerbose(`[step ${stepCount}] thinking...`);
                    break;
                case "retry":
                    streamedLen = 0;
                    pendingRetry = true;
                    writeVerbose(
                        formatVerboseRetry(
                            event.attempt,
                            event.maxRetries,
                            event.delayMs,
                            event.error
                        )
                    );
                    break;
                case "chunk": {
                    if (opts.json) break;
                    if (event.delta !== undefined) {
                        if (event.delta.content) {
                            writeStdoutText(event.delta.content);
                        }
                        streamedLen =
                            event.message.content !== undefined
                                ? event.message.content.length
                                : streamedLen + (event.delta.content?.length ?? 0);
                    } else {
                        const content = event.message.content ?? "";
                        if (content.length > streamedLen) {
                            writeStdoutText(content.slice(streamedLen));
                            streamedLen = content.length;
                        }
                    }
                    break;
                }
                case "tool_start":
                    if (!opts.json && streamedLen > 0 && !endedWithNewline) {
                        writeStdoutText("\n");
                    }
                    streamedLen = 0;
                    writeVerbose(formatVerboseToolStart(event.toolName, event.args));
                    break;
                case "tool_complete":
                    writeVerbose(formatVerboseToolComplete(event.toolName, event.result));
                    break;
                case "usage":
                    writeVerbose(formatVerboseUsage(stepCount || 1, event.usage));
                    break;
                case "flag":
                    writeVerbose(formatVerboseFlag(event.flag));
                    break;
            }
        },
    });

    const onSignal = () => {
        runner.abort();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    let exitCode = 0;
    try {
        if (opts.verbose && !opts.streamJson) {
            await runner.init();
            writeVerbose(formatVerboseRunnerStart(runner.getRuntimeInfo()));
        }

        const result = await runner.run(prompt);

        if (opts.streamJson) {
            stdout.write(JSON.stringify(formatStreamJsonResult(result)) + "\n");
        } else if (opts.json) {
            stdout.write(JSON.stringify(result, null, 2) + "\n");
        } else {
            if (!wroteAnyChunk && result.finalText) {
                writeStdoutText(result.finalText);
            }
            if (wroteAnyChunk && !endedWithNewline) {
                stdout.write("\n");
            }
            if (result.error) {
                stderr.write(`Error: ${result.error}\n`);
            } else if (result.status === "aborted") {
                stderr.write("Aborted.\n");
            }
        }

        writeVerbose(
            formatVerboseRunSummary(result, {
                steps: stepCount,
                durationMs: Date.now() - runStartMs,
            })
        );

        if (result.status === "aborted") {
            exitCode = 130;
        } else if (result.status === "error") {
            exitCode = 1;
        } else {
            exitCode = 0;
        }
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        await runner.dispose();
    }

    return exitCode;
}

function isDirectExecution(): boolean {
    if ((globalThis as Record<string, unknown>).__LITE_CODE_VIA_INDEX__ === true) return false;
    const entry = process.argv[1];
    if (!entry) return false;
    try {
        return pathToFileURL(fsSync.realpathSync(entry)).href === import.meta.url;
    } catch {
        return pathToFileURL(path.resolve(entry)).href === import.meta.url;
    }
}

if (isDirectExecution()) {
    runHeadlessCli()
        .then(code => {
            process.exitCode = code;
        })
        .catch(err => {
            console.error(err);
            process.exitCode = 1;
        });
}
