import type { ChatMessage } from "../providers/types.js";
import { type Session } from "./sessions.js";
import { getSystemPrompt } from "../constants/prompts.js";
import { getProvider } from "../providers/registry.js";
import { loadConfig } from "../config.js";

export const getDefaultSession = async (sessionId: string, sessionRootPath: string): Promise<Session> => {
    const SystemMessage: ChatMessage = {
        role: "system",
        content: await getSystemPrompt(sessionId, sessionRootPath),
    }
    const config = await loadConfig()
    const provider = getProvider(config.activeProvider!)
    let contextLength = 4096;
    if (provider.getModelInfo && provider?.name === "ollama") {
        const modelInfo = await provider.getModelInfo(config.model!)
        contextLength = modelInfo.contextLength ?? 4096
    }
    return {
        id: sessionId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [SystemMessage],
        tasks: [],
        agentMode: "plan",
        rootPath: sessionRootPath,
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: contextLength,
        settings: {
            autoAcceptEdits: false,
            autoPlan: false,
            fullMode: false,
        },
    }
}