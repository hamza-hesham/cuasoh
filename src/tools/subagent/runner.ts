import type { AIProvider, ChatMessage, ProviderConnectionConfig, ToolDefinition } from "../../providers/types.js";
import type { ToolRuntimeOverrides } from "../types.js";
import type { SubAgentPermissions } from "./types.js";
import { subAgentManager } from "./manager.js";
import { buildSubAgentPrompt } from "./prompts.js";
import { getSkillsCatalog } from "../../skills/catalog.js";
import { runAgentLoop } from "../../core/agentLoop.js";
import { loadConfig } from "../../config.js";
import { getProvider } from "../../providers/registry.js";
import { sessionStore } from "../../state/sessionStore.js";
import { recordLlmUsage } from "../../state/usageStore.js";
import { getSessionDir } from "../../state/paths.js";
import { getGlobalSettings, getResolvedSettings, sanitizeSettings } from "../../helpers/settings.js";
import * as fs from "fs/promises";
import * as path from "path";
import os from "os";

const READ_ONLY_TOOLS = new Set([
    'read_file', 'list_directory', 'grep'
]);

const EXCLUDED_FROM_SUBAGENTS = new Set([
    'dispatch_subagent', 'get_subagent_results', 'abort_subagent',
    'switch_agent_mode', 'ask_user',
]);

export function filterTools(tools: ToolDefinition[], permissions: SubAgentPermissions): ToolDefinition[] {
    const filtered = tools.filter(t => !EXCLUDED_FROM_SUBAGENTS.has(t.function.name));
    if (permissions === 'read_only') {
        return filtered.filter(t => READ_ONLY_TOOLS.has(t.function.name));
    }
    return filtered;
}

export async function executeSubAgent(
    id: string,
    role: string,
    prompt: string,
    permissions: SubAgentPermissions,
    allTools: ToolDefinition[],
    runtimeOverrides?: ToolRuntimeOverrides
): Promise<void> {
    let provider: AIProvider;
    let resolvedProviderConfig: ProviderConnectionConfig | undefined;
    let model: string;

    if (runtimeOverrides?.provider) {
        provider = runtimeOverrides.provider;
        resolvedProviderConfig = runtimeOverrides.providerConfig;
        model = runtimeOverrides.model ?? "default-model";
    } else {
        const config = await loadConfig();
        provider = getProvider(config.activeProvider);
        resolvedProviderConfig = (() => {
            if (config.providers?.[config.activeProvider]) {
                return config.providers?.[config.activeProvider];
            }
            if ((config as any).apiKey || (config as any).baseUrl) {
                const cfg: ProviderConnectionConfig = {};
                if ((config as any).apiKey) cfg.apiKey = (config as any).apiKey;
                if ((config as any).baseUrl) cfg.baseUrl = (config as any).baseUrl;
                return cfg;
            }
            return undefined;
        })();
        model = runtimeOverrides?.model ?? config.model;
    }

    const session = sessionStore.getSnapshot();
    const resolvedSettings = getResolvedSettings(session?.settings);
    const sessionMaxTokens = sanitizeSettings(session?.settings).maxTokens;
    const globalMaxTokens = getGlobalSettings().maxTokens;
    const effectiveMaxTokens =
        sessionMaxTokens ??
        resolvedProviderConfig?.maxTokens ??
        globalMaxTokens;
    const rootPath = session?.rootPath ?? process.cwd();
    const confirmCallback = runtimeOverrides?.requestToolConfirmation;

    const skillsBlock = await getSkillsCatalog(rootPath);
    const systemPrompt = buildSubAgentPrompt(role, rootPath, skillsBlock);
    const tools = filterTools(allTools, permissions);

    const controller = new AbortController();
    subAgentManager.setAbortController(id, controller);

    const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt, metadata: { time: new Date().toISOString() } },
        { role: 'user', content: prompt, metadata: { time: new Date().toISOString() } },
    ];

    let history = [...messages];

    try {
        const generator = runAgentLoop({
            provider,
            providerConfig: resolvedProviderConfig,
            model,
            messages: history,
            tools,
            signal: controller.signal,
            compactionThreshold: resolvedSettings.compactionThreshold,
            compactionBudget: resolvedSettings.compactionBudget,
            autoCompact: resolvedSettings.autoCompact,
            contextWindow: resolvedSettings.contextWindow,
            maxTokens: effectiveMaxTokens,
            dispatchContext: {
                agentId: id,
                agentRole: role,
                sessionId: session?.id,
                ...(runtimeOverrides ? { runtimeOverrides } : {}),
            },
            ...(confirmCallback ? { requestToolConfirmation: confirmCallback } : {}),
        });

        for await (const event of generator) {
            if (controller.signal.aborted) break;

            switch (event.type) {
                case 'chunk':
                    if (event.message.content) {
                        subAgentManager.update(id, {
                            lastMessage: event.message.content.split('\n')[0]?.slice(0, 120) ?? ''
                        });
                    }
                    break;
                case 'tool_start':
                    subAgentManager.update(id, { currentTool: event.toolName });
                    break;
                case 'tool_complete':
                case 'loading':
                case 'thinking':
                case 'generating':
                    subAgentManager.update(id, { currentTool: null });
                    break;
                case 'retry':
                    subAgentManager.update(id, {
                        lastMessage: `Retrying (${event.attempt}/${event.maxRetries}): ${event.error.slice(0, 80)}`,
                        currentTool: null,
                    });
                    break;
                case 'usage': {
                    const recorded = recordLlmUsage({
                        source: 'subagent',
                        provider: event.provider || provider.name || 'unknown',
                        baseUrl: resolvedProviderConfig?.baseUrl,
                        model: event.model || model,
                        usage: event.usage,
                        sessionId: session?.id,
                        projectPath: rootPath,
                        agentId: id,
                        durationMs: event.durationMs,
                        ttftMs: event.ttftMs,
                        stopReason: event.stopReason,
                    });
                    subAgentManager.addUsage(id, {
                        prompt: Number(event.usage.prompt_tokens) || 0,
                        completion: Number(event.usage.completion_tokens) || 0,
                        cached: Number(event.usage.cached_tokens) || 0,
                        cacheWrite: Number(event.usage.cache_write_tokens) || 0,
                        costUsd: recorded.costUsd,
                    });
                    break;
                }
                case 'history_update':
                    history = event.messages;
                    subAgentManager.update(id, { currentTool: null });
                    break;
                case 'done':
                    history = event.messages;
                    const lastAssistant = [...history].reverse().find(m => m.role === 'assistant');
                    subAgentManager.update(id, {
                        status: 'done',
                        result: lastAssistant?.content ?? '',
                        endTime: Date.now(),
                        currentTool: null,
                    });
                    break;
                case 'error':
                    history = event.messages;
                    subAgentManager.update(id, {
                        status: 'error',
                        error: event.error,
                        endTime: Date.now(),
                        currentTool: null,
                    });
                    break;
            }
        }
    } catch (error: any) {
        if (error.name !== 'AbortError' && !controller.signal.aborted) {
            subAgentManager.update(id, {
                status: 'error',
                error: error.message,
                endTime: Date.now(),
            });
        }
    }

    // Save conversation log (skip when session persistence is disabled, e.g. ephemeral headless runs)
    if (sessionStore.isPersistenceEnabled()) {
        try {
            const logDir = session?.id ? path.join(getSessionDir(session.id), 'subagents') : path.join(os.tmpdir(), 'lite-code-subagents');
            if (session?.id) {
                await fs.access(getSessionDir(session.id));
            }
            await fs.mkdir(logDir, { recursive: true });
            await fs.writeFile(`${logDir}/${id}.json`, JSON.stringify(history, null, 2));
        } catch {
            // Non-critical, ignore (including when an ephemeral session directory was deleted on dispose)
        }
    }
}
