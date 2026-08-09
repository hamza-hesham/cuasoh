import type { AIProvider, ProviderConnectionConfig } from "./providers/types.js";
import { sessionStore } from "./state/SessionProvider.js";
import { compactSession } from "./helpers/compaction.js";

export interface CommandResult {
    type: "success" | "error" | "info" | "exit";
    message: string;
}

export const commands = [
    { name: "/exit", description: "Exit the application" },
    { name: "/model", description: "Set the active model" },
    { name: "/provider", description: "Switch active provider" },
    { name: "/config", description: "Re-run setup wizard" },
    { name: "/auto", description: "Toggle auto accept edits" },
    { name: "/clear", description: "Clears the current session" },
    { name: "/compact", description: "Summarize and compress conversation history" },
];

export async function handleCommand(
    command: string,
    provider: AIProvider,
    model: string,
    providerConfig: ProviderConnectionConfig | undefined
): Promise<CommandResult> {
    if (command === "/exit") {
        return { type: "exit", message: "Goodbye!" };
    }


    if (command === "/config") {
        return { type: "info", message: "Use the /config command from the main menu to re-run setup." };
    }
    if (command === "/auto") {
        const current = sessionStore.getSnapshot();
        sessionStore.updateSession(
            (prev) => ({ ...prev!, settings: { ...prev!.settings, autoAcceptEdits: !prev!.settings.autoAcceptEdits } })
        )
        return { type: "success", message: `Auto accept edits ${current?.settings?.autoAcceptEdits ? "disabled" : "enabled"}.` };

    }

    if (command === "/clear") {
        const messages = sessionStore.getSnapshot()?.messages
        if (messages && messages.length > 1) {
            messages.length = 1;
            sessionStore.updateSession((prev) => ({ ...prev!, messages }));
        }
        return { type: "success", message: "Chat history cleared." };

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

    return { type: "error", message: `Unknown command: ${command}. Type /help for available commands.` };
}

