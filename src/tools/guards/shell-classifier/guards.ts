import path from "path";

import { sessionStore } from "../../../state/SessionProvider.js";
import { getSessionDir } from "../../../state/paths.js";
import { getResolvedSettings } from "../../../helpers/settings.js";
import { taskManager } from "../../shell/ShellTaskManager.js";
import type { GuardVerdict, ToolContext } from "../../types.js";
import {
    getAllowedPaths,
    resolvePhysicalPath,
    resolveSessionPath,
    resolveTargetDirForApproval,
} from "../path-safety.js";
import { parseShellCommand } from "./ast.js";
import {
    bindShellApprovalRule,
    evaluateApprovalRules,
    proposeApprovalChoiceForCommand,
} from "./approval-rules.js";
import { extractSessionClassifierContext } from "./context.js";
import {
    checkHardBlocks,
    findOutsidePaths,
    getCommandPaths,
} from "./static-check.js";
import { classifyShellCommand } from "./tiers.js";
import {
    formatRiskyCommandDenial,
    type ShellApprovalRule,
    type StaticCheckContext,
} from "./types.js";

function ruleKey(rule: ShellApprovalRule): string {
    return JSON.stringify(
        rule.kind === "exact"
            ? [rule.kind, rule.match]
            : [rule.kind, rule.operation, rule.constraints]
    );
}

/** Reapproval replaces old bindings instead of retaining a stale content baseline. */
export function addShellApprovalRules(rules: ShellApprovalRule[]): ShellApprovalRule[] {
    if (!Array.isArray(rules) || !rules.length) {
        return [];
    }

    let updated: ShellApprovalRule[] = [];

    sessionStore.updateSession((session) => {
        if (!session) {
            return session!;
        }

        const byKey = new Map(
            (session.settings?.shellApprovalRules ?? []).map((rule) => [ruleKey(rule), rule])
        );

        for (const rule of rules) {
            if (!rule || !["exact", "semantic"].includes(rule.kind)) {
                continue;
            }

            const bound = bindShellApprovalRule(rule, session.rootPath || process.cwd());
            byKey.set(ruleKey(bound), bound);
        }

        updated = [...byKey.values()];

        return {
            ...session,
            settings: {
                ...session.settings,
                shellApprovalRules: updated,
            },
            updatedAt: new Date().toISOString(),
        };
    });

    return updated;
}

/** Removes a single session shell approval rule by index. */
export function removeShellApprovalRule(index: number): boolean {
    let removed = false;
    sessionStore.updateSession((session) => {
        if (!session) return session!;
        const existing = session.settings?.shellApprovalRules ?? [];
        if (index < 0 || index >= existing.length) return session;
        removed = true;
        const nextRules = existing.filter((_, i) => i !== index);
        return {
            ...session,
            settings: {
                ...session.settings,
                shellApprovalRules: nextRules,
            },
            updatedAt: new Date().toISOString(),
        };
    });
    return removed;
}

/** Clears all session-approved shell rules. */
export function clearShellApprovalRules(): void {
    sessionStore.updateSession((session) => {
        if (!session) return session!;
        return {
            ...session,
            settings: {
                ...session.settings,
                shellApprovalRules: [],
            },
            updatedAt: new Date().toISOString(),
        };
    });
}

async function runShellGuardPipeline(
    command: string,
    rawCwd: string | undefined,
    ctx: ToolContext,
    parentTaskCommand?: string
): Promise<GuardVerdict> {
    if (ctx?.signal?.aborted) {
        return { action: "deny", reason: "Tool execution cancelled by user" };
    }

    const session = sessionStore.getSnapshot();
    const resolvedSettings = getResolvedSettings(session?.settings);
    const isSkip = resolvedSettings.skipPermissions;
    if (isSkip) {
        return {
            action: "allow",
            tier: "skip-permission",
            category: "safe_local",
            reason: "Skip permissions setting enabled: running without classifier.",
        };
    }

    const projectRoot = resolvePhysicalPath(resolveSessionPath("."));
    const cwd = resolvePhysicalPath(rawCwd ?? ".", projectRoot);
    const sessionId = ctx?.sessionId ?? session?.id;
    const sessionDir = sessionId ? getSessionDir(sessionId) : undefined;
    const allowedPaths = getAllowedPaths(session?.settings?.allowedDirs, projectRoot, sessionId);

    const analysis = parseShellCommand(command, cwd);
    const history = extractSessionClassifierContext(ctx?.messages ?? session?.messages, projectRoot);

    const context: StaticCheckContext = {
        analysis,
        cwd,
        projectRoot,
        sessionDir,
        allowedPaths,
        allowedDirs: session?.settings?.allowedDirs,
        sessionCreatedFiles: history.sessionCreatedFiles,
        agentMode: session?.agentMode ?? "build",
    };

    const hardBlock = checkHardBlocks(analysis, context);
    if (hardBlock) {
        return {
            action: "deny",
            tier: "static",
            category: hardBlock.category,
            reason: formatRiskyCommandDenial(hardBlock.reason, hardBlock.category),
        };
    }

    const outside = findOutsidePaths(analysis, context)[0];
    if (outside) {
        const directoryTarget =
            outside === cwd ||
            analysis.commands.some(
                (cmd) =>
                    ["cd", "mkdir", "rmdir", "ls", "find", "git"].includes(cmd.executable) &&
                    getCommandPaths(cmd).some((value) => {
                        try {
                            return resolvePhysicalPath(value, cmd.cwd ?? cwd) === outside;
                        } catch {
                            return false;
                        }
                    })
            );

        return {
            action: "confirm",
            forceConfirm: true,
            tier: "static",
            category: "system_or_out_of_scope",
            reason: `Shell command accesses path outside allowed directories (${outside}). User approval is required.`,
            targetDir: resolveTargetDirForApproval(outside, directoryTarget),
        };
    }

    const rules = session?.settings?.shellApprovalRules;
    if (evaluateApprovalRules(analysis, rules, context)) {
        return {
            action: "allow",
            tier: "static",
            category: "safe_local",
            reason: "Command matches session-approved shell rules.",
        };
    }

    const approvalChoice = proposeApprovalChoiceForCommand(analysis, rules, context);
    const approval = approvalChoice
        ? { approvalChoice, approvalRules: approvalChoice.rules }
        : {};

    if (!resolvedSettings.autoAcceptEdits) {
        return {
            action: "confirm",
            reason: parentTaskCommand
                ? "Sending input to background shell task"
                : "Shell command execution",
            ...approval,
        };
    }

    const verdict = await classifyShellCommand({
        command,
        analysis,
        cwd,
        projectRoot,
        sessionId,
        allowedDirs: session?.settings?.allowedDirs,
        agentMode: context.agentMode,
        parentTaskCommand,
        ...history,
        ...(ctx?.runtimeOverrides?.provider
            ? {
                  llmDeps: {
                      provider: ctx.runtimeOverrides.provider,
                      ...(ctx.runtimeOverrides.providerConfig !== undefined
                          ? { providerConfig: ctx.runtimeOverrides.providerConfig }
                          : {}),
                      model: ctx.runtimeOverrides.model ?? "",
                  },
              }
            : {}),
        signal: ctx?.signal,
    });

    if (ctx?.signal?.aborted) {
        return { action: "deny", reason: "Tool execution cancelled by user" };
    }

    const details = {
        tier: verdict.tier,
        category: verdict.category,
        ...(verdict.probability === undefined ? {} : { probability: verdict.probability }),
    };

    if (verdict.decision === "allow") {
        return {
            action: "allow",
            ...details,
            reason: verdict.reason,
        };
    }

    return {
        action: verdict.tier === "static" ? "deny" : "confirm",
        ...details,
        ...(verdict.tier === "static" ? {} : { forceConfirm: true, ...approval }),
        reason: formatRiskyCommandDenial(verdict.reason, verdict.category),
    };
}

export async function shellSafetyGuard(
    args: Record<string, any>,
    ctx: ToolContext
): Promise<GuardVerdict> {
    if (ctx?.signal?.aborted) {
        return { action: "deny", reason: "Tool execution cancelled by user" };
    }

    const command = typeof args.command === "string" ? args.command.trim() : "";
    if (!command) {
        return { action: "deny", reason: "Command is required to run a shell task." };
    }

    const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : undefined;

    return runShellGuardPipeline(command, cwd, ctx);
}

export async function manageShellSafetyGuard(
    args: Record<string, any>,
    ctx: ToolContext
): Promise<GuardVerdict> {
    if (ctx?.signal?.aborted) {
        return { action: "deny", reason: "Tool execution cancelled by user" };
    }

    if (typeof args.action !== "string" || args.action.toLowerCase() !== "send_input") {
        return { action: "allow", tier: "static" };
    }

    const input = typeof args.input === "string" ? args.input.trim() : "";
    if (!input) {
        return { action: "allow", tier: "static" };
    }

    const task = typeof args.task_id === "string" ? taskManager.getTask(args.task_id) : undefined;

    return runShellGuardPipeline(input, task?.cwd, ctx, task?.command);
}
