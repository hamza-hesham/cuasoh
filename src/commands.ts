import { loadConfig, saveConfig } from "./config.js";
import type { AIProvider, ProviderConnectionConfig } from "./providers/types.js";
import type { Dispatch, SetStateAction } from "react";
import { sessionStore } from "./state/SessionProvider.js";

export interface CommandResult {
    type: "success" | "error" | "info" | "exit";
    message: string;
}

export const commands = [
    { name: "/exit", description: "Exit the application" },
    { name: "/help", description: "Show available commands" },
    { name: "/models", description: "List available models" },
    { name: "/model", description: "Set the active model" },
    { name: "/providers", description: "List available providers" },
    { name: "/provider <name>", description: "Switch active provider" },
    { name: "/config", description: "Re-run setup wizard" },
    { name: "/auto", description: "Toggle auto accept edits" },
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

    if (command === "/help") {
        const helpText = commands.map((c) => `${c.name} - ${c.description}`).join("\n");
        return { type: "info", message: `Available commands:\n${helpText}` };
    }

    if (command === "/models") {
        try {
            const models = await provider.listModels(providerConfig);
            if (models.length === 0) {
                return { type: "info", message: "No models available." };
            }
            const modelList = models.map((m) => `  ${m.displayName || m.name}`).join("\n");
            return { type: "info", message: `Available models:\n${modelList}` };
        } catch (error: any) {
            return { type: "error", message: `Failed to list models: ${error.message}` };
        }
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

    if (command === "/providers") {
        const { listProviders } = await import("./providers/registry.js");
        const providers = listProviders().filter(p => p.name !== "openai");
        const providerList = providers.map((p) => `  ${p.displayName} (${p.name})`).join("\n");
        return { type: "info", message: `Available providers:\n${providerList}` };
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

    return { type: "error", message: `Unknown command: ${command}. Type /help for available commands.` };
}
