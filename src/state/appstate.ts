import type { ChatMessage } from "../providers/types.js";
import { type Session } from "./sessions.js";
import { getSystemPrompt } from "../constants/prompts.js";
import { loadConfig } from "../config.js";
import { resolveModel } from "../helpers/models.js";
import { getResolvedSettings } from "../helpers/settings.js";

export const getDefaultSession = async (sessionId: string, sessionRootPath: string, title?: string): Promise<Session> => {
    const [systemPromptContent, config] = await Promise.all([
        getSystemPrompt(sessionId, sessionRootPath),
        loadConfig(),
    ]);
    const SystemMessage: ChatMessage = {
        role: "system",
        content: systemPromptContent,
    };
    const resolvedSettings = getResolvedSettings(undefined);
    const resolvedModel = resolveModel(config.model ?? "");
    const contextLength = resolvedSettings.contextWindow ?? resolvedModel.contextLength ?? 131_072;
    return {
        id: sessionId,
        ...(title ? { title } : {}),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [SystemMessage],
        tasks: [],
        flags: [],
        agentMode: "plan",
        rootPath: sessionRootPath,
        tokensIn: 0,
        tokensOut: 0,
        tokensCache: 0,
        tokensCacheWrite: 0,
        costUsd: 0,
        lastPromptTokens: 0,
        contextLength,
        settings: {
            reasoningEffort: resolvedModel.defaultEffort,
        },
    };
};
