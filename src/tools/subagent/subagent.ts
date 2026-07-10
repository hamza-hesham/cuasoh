import { type ChatMessage, type AIProvider, type ProviderConnectionConfig } from "../../providers/types.js"
import { type ToolDefinition, getTools } from "../registry.js"
import { runAgentLoop } from "../../helpers/agentLoop.js"
import { getScoutSystemPrompt, getScoutTools } from "./scout/index.js"
import { loadConfig } from "../../config.js"
import { sessionStore } from "../../state/SessionProvider.js"
import { getProvider } from "../../providers/registry.js"
import type { SubAgentState } from "../../state/UIProvider.js"
import * as fs from "fs/promises";
import os from "os"

type SubAgentType = "scout"

interface SubAgent {
    messages: ChatMessage[];
    tools: ToolDefinition[];
    model: string;
    provider: AIProvider;
    signal?: AbortSignal;
    config?: ProviderConnectionConfig;
    onMessage?: (message: ChatMessage) => void;
}

export async function runSubAgent(subAgentType: SubAgentType, prompt: string, options: {
    subAgentState?: (state: SubAgentState | ((prev: SubAgentState) => SubAgentState)) => void;
}) {
    const session = sessionStore.getSnapshot();
    const config = await loadConfig();
    const model = config.model
    const provider = getProvider(config.activeProvider);

    let toolsToUse: ToolDefinition[] = await getTools();
    const rootPath = sessionStore.getSnapshot()?.rootPath

    let newHistory: ChatMessage[] = [
        {
            role: "user" as const,
            content: prompt,
            metadata: { time: new Date().toISOString() }
        },
    ];

    switch (subAgentType) {
        case "scout":
            toolsToUse = await getScoutTools();
            newHistory.unshift({
                role: "system",
                content: getScoutSystemPrompt(rootPath || process.cwd(), "UI"),
                metadata: { time: new Date().toISOString() }
            });
            break;
    }

    if (options.subAgentState) {
        const startTime = Date.now();
        for (const msg of newHistory) {
            options.subAgentState({ isRunning: true, type: subAgentType, messages: msg, startTime });
        }
    }

    const controller = new AbortController();
    const signal = controller.signal;

    try {
        const generator = runAgentLoop({
            provider,
            providerConfig: config,
            model,
            messages: newHistory,
            tools: toolsToUse,
            signal
        });

        for await (const event of generator) {
            if (signal.aborted) break;

            switch (event.type) {
                case 'chunk':
                    options.subAgentState?.((prev: SubAgentState) => ({ ...prev, isRunning: true, messages: event.message }));
                    break;
                case 'history_update':
                    options.subAgentState?.((prev: SubAgentState) => ({ ...prev, isRunning: true, messages: event.messages[event.messages.length - 1]!, currentTool: null }));
                    newHistory = event.messages;
                    break;
                case 'tool_start':
                    options.subAgentState?.((prev: SubAgentState) => ({ ...prev, currentTool: event.toolName }));
                    break;
                case 'done':
                    newHistory = event.messages;
                    options.subAgentState?.((prev: SubAgentState) => ({ ...prev, isRunning: false, type: subAgentType }));
                    const subagentDir = `${os.homedir()}/.lite-code/${session?.id}/subagents`;
                    await fs.mkdir(subagentDir, { recursive: true }).catch(() => {});
                    await fs.writeFile(`${subagentDir}/${Date.now()}`, JSON.stringify(newHistory)).catch(console.error);
                    break;
                case 'error':
                    newHistory = event.messages;
                    options.subAgentState?.((prev: SubAgentState) => ({ ...prev, isRunning: false, messages: event.messages[event.messages.length - 1]! }));
                    break;
            }
        }
    } catch (error: any) {
        console.error("Subagent error:", error);
    } finally {
        options.subAgentState?.((prev: SubAgentState) => ({ ...prev, isRunning: false, type: subAgentType }));
    }

    return newHistory[newHistory.length - 1]?.content;
}