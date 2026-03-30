import chalk from "chalk";
import ollama from "ollama";
import { appState } from "./state.js";

export default async function handleCommand(command: string) {
    if (command === "/exit") {
        console.log(chalk.green("Goodbye!"));
        process.exit(0);
    } else if (command === "/help") {
        console.log(chalk.green("Available commands:"));
        console.log(chalk.yellow("/exit - Exit the application"));
        console.log(chalk.yellow("/help - Show this help message"));
        console.log(chalk.yellow("/models - List available models"));
        console.log(chalk.yellow("/model <name> - Set the active model"));
    } else if (command === "/models") {
        const models = await ollama.list();
        console.log(chalk.green("Available Models:"));
        models.models.forEach((model) => {
            console.log(chalk.yellow(`- ${model.name}`));
        });
    } else if (command.startsWith("/model")) {
        const modelName = command.slice(7).trim();
        if (!modelName) {
            console.log(chalk.red("Please specify a model name."));
            return;
        }
        const models = await ollama.list();
        if (!models.models.some((model) => model.name === modelName)) {
            console.log(chalk.red(`Model "${modelName}" not found. Use /models to see available models.`));
            return;
        }
        appState.model = modelName;
        console.log(chalk.green(`Active model set to "${modelName}".`));
    } else{
        console.log(chalk.red("Unknown command:", command));
    }

        
}