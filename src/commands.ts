import type { AIProvider, ProviderConnectionConfig } from "./providers/types.js";
import { sessionStore } from "./state/SessionProvider.js";
import { createSession } from "./state/sessions.js";
import { compactSession } from "./helpers/compaction.js";

export interface CommandResult {
    type: "success" | "error" | "info" | "exit";
    message: string;
}

export const commands = [
    { name: "/exit", description: "Exit the application" },
    { name: "/model", description: "Set the active model" },
    { name: "/effort", description: "Set the reasoning effort level" },
    { name: "/provider", description: "Switch active provider" },
    { name: "/providers", description: "Open provider manager (view/edit all providers)" },
    { name: "/sessions", description: "Open sessions manager (resume/new/delete sessions)" },
    { name: "/auto", description: "Toggle auto accept edits" },
    { name: "/clear", description: "Starts a new session" },
    { name: "/new", description: "Starts a new session (alias of /clear)" },
    { name: "/compact", description: "Summarize and compress conversation history" },
];

export async function handleCommand(
    command: string,
    provider: AIProvider,
    model: string,
    providerConfig: ProviderConnectionConfig | undefined
): Promise<CommandResult> {

    if (command === "/auto") {
        const current = sessionStore.getSnapshot();
        sessionStore.updateSession(
            (prev) => ({ ...prev!, settings: { ...prev!.settings, autoAcceptEdits: !prev!.settings.autoAcceptEdits } })
        )
        return { type: "success", message: `Auto accept edits ${current?.settings?.autoAcceptEdits ? "disabled" : "enabled"}.` };

    }

    if (command === "/clear" || command === "/new") {
        const currentRoot = sessionStore.getSnapshot()?.rootPath || process.cwd();
        const created = await createSession(currentRoot);
        if (!created) {
            return { type: "error", message: "Failed to create a new session." };
        }
        sessionStore._setSession(created);
        return { type: "success", message: "New session started." };
    }

    if (command === "/compact") {
        const result = await compactSession({
            provider,
            model,
            providerConfig,
            keepRecentCount: 10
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
