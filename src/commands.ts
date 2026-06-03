import { loadConfig, saveConfig } from "./config.js";
import type { AIProvider, ProviderConnectionConfig, ChatMessage } from "./providers/types.js";
import type { Dispatch, SetStateAction } from "react";
import { sessionStore } from "./state/SessionProvider.js";
import { getDefaultSession } from "./state/appstate.js";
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
    setProvider: Dispatch<SetStateAction<AIProvider>>,
    setModel: Dispatch<SetStateAction<string>>,
    setProviderConnectionConfig: Dispatch<SetStateAction<ProviderConnectionConfig | undefined>>,
): Promise<CommandResult> {
    if (command === "/exit") {
        return { type: "exit", message: "Goodbye!" };
    }

    if (command.startsWith("/model")) {
        const modelName = command.slice(7).trim();
        if (!modelName) {
            return { type: "error", message: `Please use /model to open the selector or /model <name> to specify a model name.` };
        }
        try {
            const models = await provider.listModels(providerConfig);
            const found = models.find((m) => m.name === modelName);
            if (!found) {
                return { type: "error", message: `Model "${modelName}" not found. Use /models to see available models.` };
            }
            setModel(modelName);
            const config = await loadConfig();
            config.model = modelName;
            await saveConfig(config);
            return { type: "success", message: `Active model set to "${modelName}".` };
        } catch (error: any) {
            return { type: "error", message: `Failed to validate model: ${error.message}` };
        }
    }

    if (command.startsWith("/provider")) {
        const providerName = command.slice(10).trim();
        if (!providerName) {
            return { type: "error", message: `Please specify a provider name. Usage: /provider <name>` };
        }
        try {
            const { getProvider, listProviders } = await import("./providers/registry.js");
            const newProvider = getProvider(providerName);
            setProvider(newProvider);
            const config = await loadConfig();
            config.activeProvider = providerName;

            // set provider config from loaded AppConfig or clear it if not found
            const newConnConfig = config.providers[providerName];
            setProviderConnectionConfig(newConnConfig);

            await saveConfig(config);
            return { type: "success", message: `Active provider set to "${newProvider.displayName}".` };
        } catch (error: any) {
            return { type: "error", message: error.message };
        }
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
