#!/usr/bin/env node
import { input } from "@inquirer/prompts";
import { Ollama } from "ollama";
import chalk from "chalk";
import ora from "ora";
import { readFile } from "./tools/file-tools.js";
import { appState } from "./state.js";
import { dispatchTool, tools } from "./tools/registry.js";
import handleCommand from "./commands.js";
import { Agent } from 'undici';
import type { Init } from "node:v8";

// const customFetch = (url: URL|RequestInfo, options: RequestInit) => {
//   return fetch(url, {
//     ...options,
//     dispatcher: new Agent({ 
//       headersTimeout: 0, // 0 means no timeout (infinite)
//       bodyTimeout: 0 
//     })
//   });
// };

const ollama = new Ollama();


async function main() {
    console.log(chalk.green("Welcome to the Ollama CLI!"));
    while (true) {
        const userInput = await input({
            message: chalk.blue(">"),
        });

        if (!userInput.trim()) {
            continue;
        }

        if (userInput.startsWith("/")) {
            await handleCommand(userInput);
            continue;
        }

        try {
            appState.conversationHistory.push({ role: "user", content: userInput });

            let keepLooping = true;
            while (keepLooping) {
                const response = await ollama.chat({
                    model: appState.model,
                    messages: [...appState.conversationHistory],
                    tools: tools,
                    stream: true,
                    think: false,
                });

                console.log(chalk.green(appState.model + ":"));

                let finalResponse = "";
                let toolCalls: Array<{ function: { name: string; arguments: any } }> = [];

                for await (const part of response) {
                    if (part.message.content) {
                        process.stdout.write(chalk.yellow(part.message.content));
                        finalResponse += part.message.content;
                    }
                    if (part.message.tool_calls) {
                        toolCalls.push(...part.message.tool_calls);
                    }
                }

                console.log();

                if (toolCalls.length > 0) {
                    appState.conversationHistory.push({
                        role: "assistant",
                        content: finalResponse,
                        tool_calls: toolCalls,
                    });
                    for (const toolCall of toolCalls) {
                        const toolName = toolCall.function.name;
                        const toolArgs = toolCall.function.arguments;
                        console.log(chalk.cyan(`[tool call: ${toolName}]`));
                        const toolResult = await dispatchTool(toolName, toolArgs);
                        appState.conversationHistory.push({ role: "tool", content: toolResult });
                    }
                    // continue looping so the model can respond to the tool result
                } else {
                    appState.conversationHistory.push({ role: "assistant", content: finalResponse });
                    keepLooping = false;
                }
            }
        } catch (error) {
            console.error(chalk.red("Error running command:"), error);
        }
}
}

main();