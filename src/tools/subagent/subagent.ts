import { type ChatMessage, type AIProvider, type ProviderConnectionConfig } from "../../providers/types.js"
import { type ToolDefinition, dispatchTool, getTools } from "../registry.js"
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
        for (const msg of newHistory) {
            options.subAgentState({ isRunning: true, type: subAgentType, messages: msg });
        }
    }

    const controller = new AbortController();
    const signal = controller.signal;

    try {
        let keepLooping = true;
        while (keepLooping && !signal.aborted) {
            const startTime = Date.now();
            const chatOptions: any = {
                model: model,
                messages: newHistory,
                tools: toolsToUse,
                config: config,
                signal: signal
            };
            const stream = provider.chat(chatOptions);

            let finalResponse = '';
            let toolCalls: { function: { name: string; arguments: any } }[] = [];

            let assistantMessage: ChatMessage = { role: 'assistant', content: '', metadata: { time: new Date().toISOString(), model: model } };
            newHistory.push(assistantMessage);

            if (options.subAgentState) options.subAgentState({ isRunning: true, type: subAgentType, messages: assistantMessage });

            let currentUsage: any = null;

            for await (const chunk of stream) {
                if (signal.aborted) break;

                if (chunk.usage) {
                    currentUsage = chunk.usage;
                }

                if (chunk.content) {
                    finalResponse += chunk.content;
                    assistantMessage = { ...assistantMessage, content: finalResponse };
                    newHistory[newHistory.length - 1] = assistantMessage;
                    if (options.subAgentState) options.subAgentState({ isRunning: true, type: subAgentType, messages: assistantMessage });
                }
                if (chunk.tool_calls) {
                    toolCalls.push(...chunk.tool_calls);
                }
            }

            if (toolCalls.length > 0) {
                assistantMessage = { ...assistantMessage, content: finalResponse, tool_calls: toolCalls, metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime } };
                newHistory[newHistory.length - 1] = assistantMessage;
                if (options.subAgentState) options.subAgentState({ isRunning: true, type: subAgentType, messages: assistantMessage });

                for (const toolCall of toolCalls) {
                    const result = await dispatchTool(
                        toolCall.function.name,
                        toolCall.function.arguments,
                        {}
                    );
                    const toolMessage: ChatMessage = { role: 'tool', content: result, metadata: { time: new Date().toISOString() } };
                    newHistory.push(toolMessage);
                    if (options.subAgentState) options.subAgentState({ isRunning: true, type: subAgentType, messages: toolMessage });
                }
            } else {
                if (!finalResponse.trim()) {
                    newHistory.pop();
                } else {
                    assistantMessage = { ...assistantMessage, content: finalResponse, metadata: { ...assistantMessage.metadata, duration: Date.now() - startTime } };
                    newHistory[newHistory.length - 1] = assistantMessage;
                }
                options.subAgentState?.((prev: SubAgentState) => {
                    return {
                        ...prev,
                        isRunning: false,
                        type: subAgentType,
                    }
                })
                const subagentDir = `${os.homedir()}/.lite-code/${session?.id}/subagents`;
                await fs.mkdir(subagentDir, { recursive: true }).catch(() => {});
                fs.writeFile(`${subagentDir}/${Date.now()}`, JSON.stringify(newHistory)).catch(console.error);
                keepLooping = false;
            }

            // if (currentUsage && options.onTokenUsage) {
            //     options.onTokenUsage(currentUsage);
            // }
        }
    } catch (error: any) {
        if (error.name === "AbortError") {
            console.log("request aborted")
        }
        const errorMessage: ChatMessage = {
            role: 'command',
            content: `Error: ${error.message}`,
            metadata: { time: new Date().toISOString() }
        };
        newHistory.push(errorMessage);
        if (options.subAgentState) options.subAgentState({ isRunning: false, type: subAgentType, messages: errorMessage });
    }
    options.subAgentState?.((prev: SubAgentState) => {
        return {
            ...prev,
            isRunning: false,
            type: subAgentType,
        }
    })

    return newHistory[newHistory.length - 1]?.content;
}