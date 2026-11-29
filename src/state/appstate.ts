import type { ChatMessage } from "../providers/types.js";
import { type Session } from "./sessions.js";
import { getSystemPrompt } from "../constants/prompts.js";
import { getProvider } from "../providers/registry.js";
import { loadConfig } from "../config.js";
import { resolveModel } from "../helpers/models.js";
import { getResolvedSettings } from "../helpers/settings.js";
import { ASCII_ART } from "../constants/asciiArt.js";

export const getDefaultSession = async (sessionId: string, sessionRootPath: string, title?: string): Promise<Session> => {
    const SystemMessage: ChatMessage = {
        role: "system",
        content: await getSystemPrompt(sessionId, sessionRootPath),
    };
    const AsciiArtMessage: ChatMessage = {
        role: "command",
        content: ASCII_ART,
        metadata: {
            isAsciiArt: true,
            time: new Date().toISOString(),
        },
    };
    const config = await loadConfig()
    let providerName = config.activeProvider!
    try {
        getProvider(providerName)
    } catch {
        // Config points at an unknown/deleted provider — fall back instead of crashing.
        providerName = Object.keys(config.providers ?? {}).find(n => {
            try { getProvider(n); return true; } catch { return false; }
        }) ?? 'ollama'
    }
    const provider = getProvider(providerName)
    const resolvedSettings = getResolvedSettings(undefined);
    let contextLength = resolvedSettings.contextWindow ?? 131_072;
    if (provider.getModelInfo) {
        try {
            const providerConfig = config.providers?.[provider.name];
            const modelInfo = await provider.getModelInfo(config.model!, providerConfig);
            if (resolvedSettings.contextWindow === undefined) {
                contextLength = modelInfo.contextLength ?? 131_072;
            }
        } catch (e) {
            // Keep default contextLength if resolution fails
        }
    }
    return {
        id: sessionId,
        ...(title ? { title } : {}),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [AsciiArtMessage, SystemMessage],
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
        contextLength: contextLength,
        settings: {
            reasoningEffort: resolveModel(config.model!).defaultEffort,
        },
    }
}
