#!/usr/bin/env node
// import { input } from "@inquirer/prompts";
import { Ollama } from "ollama";
import chalk from "chalk";
import ora from "ora";
import { readFile } from "./tools/file-tools.js";
import { appState } from "./state.js";
import readline from 'node:readline';
import { dispatchTool, tools } from "./tools/registry.js";
import handleCommand from "./commands.js";
import { createTerminal, indexedColor, terminalDraw, terminalResize, createSize } from "terminui";
import { Box, Column, terminalDrawJsx, Text, Panel, Cursor, Row, Label } from "terminui/jsx";
import { fillConstraint, lengthConstraint, Color } from "terminui";
import { stdin as input, stdout as output } from "node:process";
import { createBackend } from "./backend.js";
import { UserMessage, } from "./components/message.js";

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

const THEME = {
    accent: indexedColor(81),
    muted: indexedColor(244),
    success: indexedColor(84),
    user: indexedColor(111),
    assistant: indexedColor(222)
}

interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
}
interface AppState {
    messages: ChatMessage[];
    input: string;
    status: string;
    busy: boolean;
    scrollOffset: number;
}
const state: AppState = {
    messages: [{ role: 'assistant', content: 'Welcome. Type a message or /exit to quit.' }],
    input: '',
    status: 'Ready',
    busy: false,
    scrollOffset: 0,
};

function render(terminal: ReturnType<typeof createTerminal>) {
    const transcript = appState.conversationHistory
        .map((m) => `${m.role === 'user' ? 'You' : 'AI'}: ${m.content}`)
        .join('\n\n');

    terminalDrawJsx(terminal, (
        <Column constraints={[lengthConstraint(3), fillConstraint(1), lengthConstraint(4)]} gap={1}>
            {/* Status Bar */}
            <Panel title="lite-code" p={0} fg={THEME.accent}>
                <Row constraints={[lengthConstraint(12), fillConstraint(1), lengthConstraint(20)]}>
                    <Label text={state.busy ? 'BUSY' : 'READY'} fg={state.busy ? Color.LightYellow : Color.LightGreen} bold />
                    <Label text={state.status} align="center" fg={THEME.muted} />
                    <Label text={`model: ${appState.model}`} align="right" fg={THEME.muted} />
                </Row>
            </Panel>
            {/* Chat Area */}
            <Panel title="conversation" p={0} fg={THEME.accent}>
                {/* <Text text={transcript} wrap={{ trim: true }} scroll={[state.scrollOffset, 0]} /> */}
                {appState.conversationHistory.map((message, index) => (
                    <Box key={index}>
                        {message.role === 'user' ? <UserMessage content={message.content} /> : <AssistantMessage content={message.content} />}
                    </Box>
                ))}
            </Panel>
            {/* Input Bar */}
            <Panel title="input" p={0} fg={THEME.accent}>
                <Box>
                    <Text text={`> ${state.input}`} fg={Color.White} />
                    <Cursor x={2 + state.input.length} y={0} />
                </Box>
            </Panel>
        </Column>
    ));
}

async function main() {
    if (!input.isTTY || !output.isTTY) {
        console.error('Requires interactive TTY');
        process.exit(1);
    }
    const backend = createBackend();
    const terminal = createTerminal(backend);

    const requestRender = () => render(terminal);
    // Enter alternate screen
    output.write('\x1b[?1049h');
    output.write('\x1b[2J\x1b[H');
    output.write('\x1b[?25l');
    requestRender();

    // Keyboard input
    readline.emitKeypressEvents(input);
    input.setRawMode(true);
    input.resume();
    input.on('keypress', async (_str: string, key: readline.Key) => {
        if (key.ctrl && key.name === 'c') {
            cleanup();
            process.exit(0);
        }
        if (key.name === 'escape') {
            cleanup();
            process.exit(0);
        }
        if (key.name === 'up') {
            state.scrollOffset = Math.max(0, state.scrollOffset - 1);
            requestRender();
            return;
        }
        if (key.name === 'down') {
            state.scrollOffset += 1;
            requestRender();
            return;
        }
        if (key.name === 'backspace') {
            if (!state.busy && state.input.length > 0) {
                state.input = state.input.slice(0, -1);
                requestRender();
            }
            return;
        }
        if (key.name === 'enter' || key.name === 'return') {
            const msg = state.input.trim();
            state.input = '';
            requestRender()
            if (msg === '/exit') {
                cleanup();
                process.exit(0);
            }
            if (msg.length > 0 && !state.busy) {
                appState.conversationHistory.push({ role: "user", content: msg });
                const response = await ollama.chat({
                    model: appState.model,
                    messages: [...appState.conversationHistory],
                    tools: tools,
                    stream: true,
                    think: false,
                });
                let finalResponse = "";
                for await (const chunk of response) {
                    if (chunk.message?.content) {
                        finalResponse += chunk.message.content;
                    }
                }
                appState.conversationHistory.push({ role: "assistant", content: finalResponse });
                requestRender();
            }
            return;
        }
        if (!state.busy) {
            let char = _str ?? '';
            if (char.length === 0) {
                if (key.name === 'space') char = ' ';
                else if (typeof key.name === 'string' && key.name.length === 1) char = key.name;
            }
            const printable = char.replace(/[\x00-\x1F\x7F]/g, '');
            if (printable.length > 0) {
                state.input += printable;
                requestRender();
            }
        }
    });
    output.on('resize', () => {
        terminalResize(terminal, createSize(backend.size().width, backend.size().height));
        requestRender();
    });

    // console.log(chalk.green("Welcome to the Ollama CLI!"));
    // while (true) {
    //     const userInput = await input({
    //         message: chalk.blue(">"),
    //     });

    //     if (!userInput.trim()) {
    //         continue;
    //     }

    //     if (userInput.startsWith("/")) {
    //         await handleCommand(userInput);
    //         continue;
    //     }

    //     try {
    //         appState.conversationHistory.push({ role: "user", content: userInput });

    //         let keepLooping = true;
    //         while (keepLooping) {
    //             const response = await ollama.chat({
    //                 model: appState.model,
    //                 messages: [...appState.conversationHistory],
    //                 tools: tools,
    //                 stream: true,
    //                 think: false,
    //             });

    //             console.log(chalk.green(appState.model + ":"));

    //             let finalResponse = "";
    //             let toolCalls: Array<{ function: { name: string; arguments: any } }> = [];

    //             for await (const part of response) {
    //                 if (part.message.content) {
    //                     process.stdout.write(chalk.yellow(part.message.content));
    //                     finalResponse += part.message.content;
    //                 }
    //                 if (part.message.tool_calls) {
    //                     toolCalls.push(...part.message.tool_calls);
    //                 }
    //             }

    //             console.log();

    //             if (toolCalls.length > 0) {
    //                 appState.conversationHistory.push({
    //                     role: "assistant",
    //                     content: finalResponse,
    //                     tool_calls: toolCalls,
    //                 });
    //                 for (const toolCall of toolCalls) {
    //                     const toolName = toolCall.function.name;
    //                     const toolArgs = toolCall.function.arguments;
    //                     console.log(chalk.cyan(`[tool call: ${toolName}]`));
    //                     const toolResult = await dispatchTool(toolName, toolArgs);
    //                     appState.conversationHistory.push({ role: "tool", content: toolResult });
    //                 }
    //                 // continue looping so the model can respond to the tool result
    //             } else {
    //                 appState.conversationHistory.push({ role: "assistant", content: finalResponse });
    //                 keepLooping = false;
    //             }
    //         }
    //     } catch (error) {
    //         console.error(chalk.red("Error running command:"), error);
    //     }
    // }
}

main();

function cleanup() {
    output.write('\x1b[?1049l');
    output.write('\x1b[?25h');
}