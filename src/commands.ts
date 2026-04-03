import { appState } from "./state.js";
import { Ollama } from "ollama";

export interface CommandResult {
    type: "success" | "error" | "info" | "exit";
    message: string;
}

export const commands = [
    { name: "/exit", description: "Exit the application" },
    { name: "/help", description: "Show available commands" },
    { name: "/models", description: "List available models" },
    { name: "/model <name>", description: "Set the active model" },
];

export default async function handleCommand(command: string): Promise<CommandResult> {
    const ollama = new Ollama();

    if (command === "/exit") {
        return { type: "exit", message: "Goodbye!" };
    }

    if (command === "/help") {
        const helpText = commands.map((c) => `${c.name} - ${c.description}`).join("\n");
        return { type: "info", message: `Available commands:\n${helpText}` };
    }

    if (command === "/models") {
        const models = await ollama.list();
        if (models.models.length === 0) {
            return { type: "info", message: "No models available. Pull a model with `ollama pull <model>`." };
        }
        const modelList = models.models.map((m) => `  ${m.name}`).join("\n");
        return { type: "info", message: `Available models:\n${modelList}` };
    }

    if (command.startsWith("/model")) {
        const modelName = command.slice(7).trim();
        if (!modelName) {
            return { type: "error", message: `Please specify a model name. Usage: /model <name>` };
        }
        const models = await ollama.list();
        const found = models.models.find((m) => m.name === modelName);
        if (!found) {
            return { type: "error", message: `Model "${modelName}" not found. Use /models to see available models.` };
        }
        appState.model = modelName;
        return { type: "success", message: `Active model set to "${modelName}".` };
    }

    return { type: "error", message: `Unknown command: ${command}. Type /help for available commands.` };
}