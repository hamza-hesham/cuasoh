import type { ChatMessage, AIProvider, ProviderConnectionConfig } from "./providers/types.js";
import { sessionStore } from "./state/SessionProvider.js";
import { getCompactPrompt } from "./constants/compactPromts.js";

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
    providerConfig: ProviderConnectionConfig | undefined,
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
        const session = sessionStore.getSnapshot();
        if (!session?.messages.length || session.messages.length < 2) {
            return { type: "error", message: "No messages to compact." };
        }

        const messagesToCompact = session.messages.filter(
            (m) => m.role !== "command"
        );

        if (messagesToCompact.length < 2) {
            return { type: "error", message: "No conversation history to compact." };
        }

        const conversationText = messagesToCompact
            .map((m) => `${m.role}: ${m.content}`)
            .join("\n");

        const prompt = await getCompactPrompt(conversationText);

        try {
            const stream = await provider.chat({
                model: model,
                messages: [
                    {
                        role: "user",
                        content: prompt,
                    },
                ],
                ...(providerConfig ? { config: providerConfig } : {}),
            });

            let fullResponse = "";
            for await (const chunk of stream) {
                if (chunk.content) {
                    fullResponse += chunk.content;
                }
            }

            if (!fullResponse.trim()) {
                return { type: "error", message: "Failed to generate a compact summary: empty response from provider." };
            }

            // Find the original system message to keep it.
            const systemMessage = session.messages.find((m) => m.role === "system") || session.messages[0];
            if (!systemMessage) {
                return { type: "error", message: "Failed to locate system message." };
            }

            // Create the new compacted summary system message.
            const summaryMessage: ChatMessage = {
                role: "tool",
                content: `[CONVERSATION HISTORY COMPACTED]\nHere is a summary of the conversation history so far to help you continue:\n\n${fullResponse}`,
                metadata: {
                    time: new Date().toISOString(),
                    model: model
                }
            };

            const newMessages = [systemMessage, summaryMessage];

            sessionStore.updateSession((prev) => ({
                ...prev!,
                messages: newMessages,
                updatedAt: new Date().toISOString()
            }));

            return {
                type: "success",
                message: `Conversation history compacted successfully.`
            };

        } catch (error: any) {
            return { type: "error", message: `Failed to compact conversation: ${error.message}` };
        }
    }

    return { type: "error", message: `Unknown command: ${command}. Type /help for available commands.` };
}
