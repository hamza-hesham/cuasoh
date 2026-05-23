import type { ChatMessage } from "../providers/types.js";
import { type Session } from "./sessions.js";
import { getSystemPrompt } from "../constants/prompts.js";

export const getDefaultSession = async (sessionId: string, sessionRootPath: string): Promise<Session> => {
    const SystemMessage: ChatMessage = {
        role: "system",
        content: await getSystemPrompt(sessionId, sessionRootPath),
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
        settings: {
            autoAcceptEdits: false,
            autoPlan: false,
            fullMode: false,
        },
    }
}