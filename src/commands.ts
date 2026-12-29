import type { AIProvider, ProviderConnectionConfig } from "./providers/types.js";
import { sessionStore } from "./state/sessionStore.js";
import { createSession, getSessionDir } from "./state/sessions.js";
import { compactSession } from "./core/compaction.js";
import { getResolvedSettings } from "./helpers/settings.js";
import { toolRegistry } from "./tools/registry.js";
import {
    addAllowedDir,
    clearAllowedDirs,
    getUserAllowedDirs,
    normalizeAllowedDirInput,
    removeAllowedDir,
} from "./tools/guards/path-safety.js";

export interface CommandResult {
    type: "success" | "error" | "info" | "exit";
    message: string;
}

export const commands = [
    { name: "/exit", description: "Exit the application" },
    { name: "/model", description: "Set the active model across configured providers" },
    { name: "/effort", description: "Set the reasoning effort level" },
    { name: "/provider", description: "Switch active provider" },
    { name: "/providers", description: "Open provider manager (view/edit all providers)" },
    { name: "/systemone", description: "Select provider and decision model for System One" },
    { name: "/sessions", description: "Open sessions manager (resume/new/delete sessions)" },
    { name: "/stats", description: "View usage statistics and token/cost breakdown" },
    { name: "/usage", description: "Alias of /stats" },
    { name: "/settings", description: "Open settings" },
    { name: "/dirs", description: "Open allowed directories manager (view/add/remove dirs)" },
    { name: "/auto", description: "Toggle auto accept edits" },
    { name: "/skip-permissions", description: "Toggle skip permissions setting (run without classifier or confirmation)" },
    { name: "/clear", description: "Starts a new session" },
    { name: "/new", description: "Starts a new session (alias of /clear)" },
    { name: "/compact", description: "Summarize and compress conversation history" },
];

function stripQuotes(input: string): string {
    return input.trim().replace(/^["']|["']$/g, "").trim();
}

function formatAllowedDirsList(): string {
    const session = sessionStore.getSnapshot();
    const rootPath = session?.rootPath || process.cwd();
    const sessionDir = session?.id ? getSessionDir(session.id) : undefined;
    const userDirs = getUserAllowedDirs();

    const lines: string[] = [
        "Allowed Directories:",
        `  • Project Root: ${rootPath} (default)`,
    ];
    if (sessionDir) {
        lines.push(`  • Session Data: ${sessionDir} (default)`);
    }

    if (userDirs.length === 0) {
        lines.push("  • Additional Allowed Directories: (none)");
    } else {
        lines.push("  • Additional Allowed Directories:");
        userDirs.forEach((dir, idx) => {
            lines.push(`    ${idx + 1}. ${dir}`);
        });
    }

    lines.push(
        "",
        "Usage:",
        "  /dirs add <path>       Add an allowed directory",
        "  /dirs remove <path|#>  Remove an allowed directory by path or number",
        "  /dirs clear            Clear all additional allowed directories"
    );

    return lines.join("\n");
}

function handleAddDirInput(rawArg: string): CommandResult {
    const cleaned = stripQuotes(rawArg);
    if (!cleaned) {
        return {
            type: "error",
            message: "Usage: /dirs add <path>",
        };
    }

    const existing = getUserAllowedDirs();
    const normalized = normalizeAllowedDirInput(cleaned);
    if (existing.includes(normalized)) {
        return {
            type: "info",
            message: `Directory is already in allowed directories: ${normalized}`,
        };
    }

    const added = addAllowedDir(cleaned);
    return {
        type: "success",
        message: `Added allowed directory: ${added}`,
    };
}

export async function handleCommand(
    command: string,
    provider: AIProvider,
    model: string,
    providerConfig: ProviderConnectionConfig | undefined,
    options?: {
        onStatus?: ((status: string) => void) | undefined;
        onStreamingChange?: ((isStreaming: boolean) => void) | undefined;
    }
): Promise<CommandResult> {
    const trimmed = command.trim();

    if (trimmed === "/exit" || trimmed === "/quit") {
        return { type: "exit", message: "" };
    }

    if (trimmed === "/auto") {
        const current = sessionStore.getSnapshot();
        const nextAuto = !getResolvedSettings(current?.settings).autoAcceptEdits;
        sessionStore.updateSession(
            (prev) => ({ ...prev!, settings: { ...prev!.settings, autoAcceptEdits: nextAuto } })
        );
        return { type: "success", message: `Auto accept edits ${nextAuto ? "enabled" : "disabled"}.` };
    }

    if (trimmed === "/skip-permissions") {
        const current = sessionStore.getSnapshot();
        const nextState = !getResolvedSettings(current?.settings).skipPermissions;
        sessionStore.updateSession((prev) => ({
            ...prev!,
            settings: {
                ...prev!.settings,
                skipPermissions: nextState,
            },
        }));
        return {
            type: "success",
            message: `Skip permissions setting ${nextState ? "enabled" : "disabled"}.`,
        };
    }

    if (trimmed === "/dirs" || trimmed === "/dirs list") {
        return { type: "info", message: formatAllowedDirsList() };
    }

    if (trimmed.startsWith("/dirs ")) {
        const rest = trimmed.slice("/dirs".length).trim();
        const firstSpace = rest.indexOf(" ");
        const sub = (firstSpace === -1 ? rest : rest.slice(0, firstSpace)).toLowerCase();
        const subArg = firstSpace === -1 ? "" : rest.slice(firstSpace + 1).trim();

        if (sub === "list") {
            return { type: "info", message: formatAllowedDirsList() };
        }
        if (sub === "clear") {
            clearAllowedDirs();
            return { type: "success", message: "Cleared all additional allowed directories." };
        }
        if (sub === "remove" || sub === "rm" || sub === "delete") {
            const target = stripQuotes(subArg);
            if (!target) {
                return { type: "error", message: "Usage: /dirs remove <path|number>" };
            }
            const res = removeAllowedDir(target);
            if (!res.removed) {
                return { type: "error", message: `Directory not found in allowed list: ${target}` };
            }
            return { type: "success", message: `Removed allowed directory: ${res.path}` };
        }
        if (sub === "add") {
            return handleAddDirInput(subArg);
        }
        // Shorthand: `/dirs <path>` adds `<path>`
        return handleAddDirInput(rest);
    }

    if (trimmed === "/clear" || trimmed === "/new") {
        const currentRoot = sessionStore.getSnapshot()?.rootPath || process.cwd();
        const created = await createSession(currentRoot);
        if (!created) {
            return { type: "error", message: "Failed to create a new session." };
        }
        sessionStore._setSession(created);
        return { type: "success", message: "New session started." };
    }

    if (trimmed === "/compact") {
        const resolvedSettings = getResolvedSettings(sessionStore.getSnapshot()?.settings);
        const result = await compactSession({
            provider,
            model,
            providerConfig,
            keepRecentCount: 10,
            tools: toolRegistry.getDefinitions(),
            compactionBudget: resolvedSettings.compactionBudget,
            ...(options?.onStatus ? { onStatus: options.onStatus } : {}),
            ...(options?.onStreamingChange ? { onStreamingChange: options.onStreamingChange } : {}),
        });

        if (!result.success) {
            return { type: "error", message: result.error || "Failed to compact conversation." };
        }

        return {
            type: "success",
            message: result.message || `Conversation history compacted successfully.`
        };
    }

    return { type: "error", message: `Unknown command: ${command}. Type / for available commands.` };
}
