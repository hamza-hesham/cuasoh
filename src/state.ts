import * as fs from "fs/promises";

interface message {
    role: "system" | "user" | "assistant" | "tool";
    content: string;
    tool_calls?: Array<{
        function: {
            name: string;
            arguments: any;
        }
    }>;
}


const loadSystemMessage = await fs.readFile("SYSTEM.md", "utf-8").catch(() => {
    console.warn("No SYSTEM.md file found, using empty system message.");
    return "";
});


const systemMessage: message = {
    role: "system",
    content: loadSystemMessage || "You are a helpful assistant that can execute tools to read and write files. Always use the provided tools for file operations and never attempt to read or write files directly. Always respond in a concise manner.",
};

export interface AppState {
    model: string;
    conversationHistory: Array<message>;
}


export const appState: AppState = {
  model: "qwen3:4b",
  conversationHistory: [systemMessage],
};