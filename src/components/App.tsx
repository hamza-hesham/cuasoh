import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import React, { useState, useCallback, useRef, useEffect } from 'react';
import type { AppConfig } from '../config.js';
import { getProvider } from '../providers/registry.js';
import type { AIProvider, ChatMessage, ProviderConnectionConfig } from '../providers/types.js';
import { commands, handleCommand } from '../commands.js';
import { Footer } from './Footer.js';
import { ChatArea } from './ChatArea.js';
import { InputBar } from './InputBar.js';
import { CommandPanel } from './CommandPanel.js';
import { useKeyboard, keyboardState } from '../hooks/useKeyboard.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { ProviderSelector } from './ProviderSelector.js';
import { ProviderManager } from './ProviderManager.js';
import { loadConfig, saveConfig } from '../config.js';
import { useSession } from '../state/SessionProvider.js';
import { useChat } from '../hooks/useChat.js';
import { useUI } from '../state/UIProvider.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import StatusBar from './StatusBar.js';
import { ConfirmationModal } from './ToolConfirmationModal.js';
import { TasksView } from './TasksView.js';
import { SubAgentsView } from './SubAgentsView.js';
import { ShellTasksView } from './ShellTasksView.js';

interface AppProps {
    initialConfig: AppConfig;
}

export function App({ initialConfig }: AppProps) {
    const { columns: terminalWidth, rows: terminalHeight } = useTerminalSize();
    const chatScrollRef = useRef<ScrollViewRef>(null) as React.RefObject<ScrollViewRef>;
    const secondaryScrollRef = useRef<ScrollViewRef>(null) as React.RefObject<ScrollViewRef>;
    const abortRef = useRef(false);
    const { session, updateSession } = useSession();

    const [config, setConfig] = useState<AppConfig>(initialConfig);

    const [provider, setProvider] = useState<AIProvider>(() => getProvider(config.activeProvider));
    const [model, setModel] = useState(config.model);
    const [connConfig, setConnConfig] = useState<ProviderConnectionConfig | undefined>(() => {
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
    });

    const [showCommand, setShowCommand] = useState(false);
    const [showModelSelector, setShowModelSelector] = useState(false);
    const [showProviderSelector, setShowProviderSelector] = useState(false);
    const [showProviderManager, setShowProviderManager] = useState(false);
    const [availableModels, setAvailableModels] = useState<Model[]>([]);
    const [availableProviders, setAvailableProviders] = useState<{ name: string; displayName: string }[]>([]);
    const [value, setValue] = useState('');
    const [pastedTexts, setPastedTexts] = useState<{ id: number; token: string; content: string }[]>([]);
    const lastPasteTimeRef = useRef<number>(0);
    const lastPasteTokenIdRef = useRef<number>(0);
    const latestValueRef = useRef<string>(value);

    useEffect(() => {
        latestValueRef.current = value;
    }, [value]);

    const { isStreaming, status, setStatus, pendingConfirmation, resolveConfirmation, activeView } = useUI();
    const [isConfirmationExpanded, setIsConfirmationExpanded] = useState(false);

    const activeScrollRef = activeView === 'chat' ? chatScrollRef : secondaryScrollRef;

    useEffect(() => {
        chatScrollRef.current?.scrollToBottom();
    }, [session.messages]);

    useEffect(() => {
        chatScrollRef.current?.remeasure();
        secondaryScrollRef.current?.remeasure();
        chatScrollRef.current?.scrollToBottom();
    }, [terminalHeight, terminalWidth]);

    const { messages, streamingMessage, sendMessage, handleCommandResult, abort } = useChat({
        provider,
        providerConfig: connConfig as any,
        model,
        messages: session.messages,
        agentMode: session.agentMode,
        onTokenUsage: useCallback((usage) => {
            updateSession(prev => ({
                ...prev!,
                tokensIn: (prev!.tokensIn || 0) + usage.prompt_tokens,
                tokensOut: (prev!.tokensOut || 0) + usage.completion_tokens,
                lastPromptTokens: usage.prompt_tokens + usage.completion_tokens
            }));
        }, [updateSession]),
        onMessagesChange: useCallback((newMessages: ChatMessage[]) => {
            updateSession(prev => ({ ...prev!, messages: newMessages }));
        }, [updateSession])
    });


    const handleSubmit = useCallback(async (submittedValue: string) => {
        if (isStreaming || !submittedValue.trim()) return;
        if (showCommand) return;
        setShowCommand(false);

        let finalValue = submittedValue;
        for (const pt of pastedTexts) {
            finalValue = finalValue.replace(pt.token, pt.content);
        }

        const trimmed = finalValue.trim();
        setValue('');
        setPastedTexts([]);

        if (trimmed.startsWith('/')) {
            if (trimmed === '/model') {
                setStatus('Fetching models...');
                try {
                    const models = await provider.listModels(connConfig);
                    // Duplicate ids break React keys and make rows vanish
                    const seen = new Set<string>();
                    const uniqueModels = models.filter(m => m.name && !seen.has(m.name) && seen.add(m.name));
                    if (uniqueModels.length === 0) {
                        handleCommandResult("No models available.", 'command');
                    } else {
                        setAvailableModels(uniqueModels);
                        setShowModelSelector(true);
                    }
                } catch (error: any) {
                    handleCommandResult(`Failed to fetch models: ${error.message}`, 'command');
                } finally {
                    setStatus('Ready');
                }
                return;
            }

            if (trimmed === '/provider') {
                setStatus('Fetching providers...');
                try {
                    const { listProviders } = await import('../providers/registry.js');
                    // Filter out the generic `openai` entry: it's a placeholder used by the setup wizard to clone
                    // into a named custom provider. Surfacing it here would be confusing — the real "add new" flow
                    // lives inside the /providers manager (hotkey `n`).
                    const providers = listProviders().filter(p => p.name !== 'openai');
                    setAvailableProviders(providers);
                    setShowProviderSelector(true);
                } catch (error: any) {
                    handleCommandResult(`Failed to fetch providers: ${error.message}`, 'command');
                } finally {
                    setStatus('Ready');
                }
                return;
            }

            if (trimmed === '/providers') {
                setShowProviderManager(true);
                return;
            }

            const result = await handleCommand(trimmed, provider, model, connConfig);
            if (result.type === 'exit') {
                abortRef.current = true;
                process.exit(0);
            }
            handleCommandResult(result.message, 'command');
            return;
        }

        await sendMessage(trimmed);
    }, [isStreaming, provider, model, connConfig, sendMessage, handleCommandResult, setStatus, showCommand, pastedTexts]);

    const onCommandSelect = useCallback((value: string) => {
        setValue(value);
        setShowCommand(false);
    }, []);

    const onInputChange = useCallback((newValue: string) => {
        const oldLength = value.length;
        const newLength = newValue.length;

        if (newLength > oldLength) {
            // Insertion
            const insertedLength = newLength - oldLength;
            let start = 0;
            while (start < oldLength && value[start] === newValue[start]) start++;
            const insertedText = newValue.slice(start, start + insertedLength);

            // if (
            if (insertedText === 'o' && Date.now() - keyboardState.lastCtrlOTime < 50) {
                // Synchronously ignore the update to prevent the text from ever rendering
                return;
            }

            if (insertedText === 'a' && Date.now() - keyboardState.lastCtrlATime < 50) {
                // Synchronously ignore the update to prevent the text from ever rendering
                return;
            }

            if (insertedText === 't' && Date.now() - keyboardState.lastCtrlTTime < 50) {
                // Synchronously ignore the update to prevent the text from ever rendering
                return;
            }

            if (insertedText === 's' && Date.now() - keyboardState.lastCtrlSTime < 50) {
                // Synchronously ignore the update to prevent the text from ever rendering
                return;
            }

            const isPaste = insertedText.length > 15 || insertedText.includes('\n') || insertedText.includes('\r');
            const isContinuation = Date.now() - lastPasteTimeRef.current < 200 && lastPasteTokenIdRef.current !== 0;

            if (isPaste || isContinuation) {
                if (isContinuation) {
                    const activeTokenId = lastPasteTokenIdRef.current;
                    setPastedTexts(prev => prev.map(pt => pt.id === activeTokenId ? { ...pt, content: pt.content + insertedText } : pt));
                    lastPasteTimeRef.current = Date.now();
                    setValue(latestValueRef.current); // Use the synchronous latest value so the token doesn't disappear!
                    return;
                }

                // New paste
                const tokenId = pastedTexts.length + 1;
                const token = `[Pasted Text #${tokenId}]`;
                setPastedTexts(prev => [...prev, { id: tokenId, token, content: insertedText }]);
                const correctedValue = latestValueRef.current.slice(0, start) + token + latestValueRef.current.slice(start);

                lastPasteTimeRef.current = Date.now();
                lastPasteTokenIdRef.current = tokenId;
                latestValueRef.current = correctedValue;

                setValue(correctedValue);
                setShowCommand(correctedValue.startsWith('/'));
                return;
            }
        } else if (newLength < oldLength) {
            // Deletion
            let start = 0;
            while (start < newLength && value[start] === newValue[start]) start++;
            const deletionEnd = start + oldLength - newLength;

            for (const pt of pastedTexts) {
                const tokenStart = latestValueRef.current.indexOf(pt.token);
                if (tokenStart !== -1) {
                    const tokenEnd = tokenStart + pt.token.length;
                    if (start < tokenEnd && deletionEnd > tokenStart) {
                        // Deletion overlaps with this token, remove the token entirely
                        setPastedTexts(prev => prev.filter(p => p.id !== pt.id));
                        const correctedValue = latestValueRef.current.slice(0, tokenStart) + latestValueRef.current.slice(tokenEnd);
                        latestValueRef.current = correctedValue;
                        setValue(correctedValue);
                        setShowCommand(correctedValue.startsWith('/'));
                        return;
                    }
                }
            }
        }

        latestValueRef.current = newValue;
        setValue(newValue);
        setShowCommand(newValue.startsWith('/'));
    }, [value, pastedTexts]);


    useKeyboard(activeScrollRef, !showModelSelector && !showProviderSelector && !pendingConfirmation && !showCommand, abort, isStreaming);

    if (pendingConfirmation) {
        return (
            <Box flexDirection="row">
                <Box flexDirection="column" height={terminalHeight - 1} width={terminalWidth - 1}>
                    {!isConfirmationExpanded && (
                        <ChatArea
                            messages={session.messages}
                            streamingMessage={streamingMessage}
                            scrollRef={chatScrollRef}
                            terminalHeight={terminalHeight}
                            terminalWidth={terminalWidth}
                            model={model}
                            provider={provider?.displayName || provider?.name}
                        />
                    )}
                    <ConfirmationModal
                        toolName={pendingConfirmation.toolName}
                        preview={pendingConfirmation.preview}
                        onApprove={() => resolveConfirmation(true)}
                        onReject={() => resolveConfirmation(false)}
                        isExpanded={isConfirmationExpanded}
                        onToggleExpand={() => setIsConfirmationExpanded(prev => !prev)}
                        terminalHeight={terminalHeight}
                    />
                </Box>
            </Box>
        );
    }

    return (
        <Box flexDirection='row'>
            <Box flexDirection="column" height={terminalHeight - 1} width={terminalWidth - 1}>
                {showProviderSelector ? (
                    <ProviderSelector
                        providers={availableProviders}
                        terminalHeight={terminalHeight}
                        onSelect={async (selected) => {
                            setShowProviderSelector(false);
                            setValue('');
                            try {
                                const { getProvider } = await import('../providers/registry.js');
                                const newProvider = getProvider(selected.name);
                                setProvider(newProvider);

                                const config = await loadConfig();
                                config.activeProvider = selected.name;
                                const newConnConfig = config.providers?.[selected.name];
                                setConnConfig(newConnConfig);
                                await saveConfig(config);

                                setStatus('Fetching models...');
                                const models = await newProvider.listModels(newConnConfig);
                                setAvailableModels(models);
                                setShowModelSelector(true);

                                updateSession(prev => ({
                                    ...prev!,
                                    messages: [...prev!.messages, { role: 'command', content: `Active provider set to "${newProvider.displayName}".`, metadata: { time: new Date().toISOString() } }]
                                }));
                            } catch (error: any) {
                                updateSession(prev => ({ ...prev!, messages: [...prev!.messages, { role: 'command', content: `Error switching provider: ${error.message}`, metadata: { time: new Date().toISOString() } }] }));
                            } finally {
                                setStatus('Ready');
                            }
                        }}
                        onCancel={() => {
                            setShowProviderSelector(false);
                            setValue('');
                        }}
                    />
                ) : showProviderManager ? (
                    <ProviderManager
                        activeProvider={provider.name}
                        activeModel={model}
                        initialConfig={config}
                        onConfigChange={(newConfig) => {
                            setConfig(newConfig);
                            try {
                                setProvider(getProvider(newConfig.activeProvider));
                            } catch {
                                // Active provider unknown to the registry — keep the current one.
                            }
                            setModel(newConfig.model);
                            setConnConfig(newConfig.providers?.[newConfig.activeProvider]);
                        }}
                        onClose={() => setShowProviderManager(false)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : showModelSelector ? (
                    <ModelSelector
                        models={availableModels}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                        onSelect={async (selected) => {
                            setModel(selected.name);
                            setShowModelSelector(false);
                            setValue('');
                            const config = await loadConfig();
                            config.model = selected.name;
                            await saveConfig(config);

                            let newCtxLength = session.contextLength;
                            if (provider.getModelInfo) {
                                try {
                                    const modelInfo = await provider.getModelInfo(selected.name, connConfig);
                                    if (modelInfo.contextLength !== undefined) {
                                        newCtxLength = modelInfo.contextLength;
                                    }
                                } catch (e) {}
                            }

                            updateSession(prev => ({
                                ...prev!,
                                contextLength: newCtxLength,
                                messages: [...prev!.messages, { role: 'command', content: `Active model set to "${selected.name}".`, metadata: { time: new Date().toISOString() } }]
                            }));
                        }}
                        onCancel={() => {
                            setShowModelSelector(false);
                            setValue('');
                        }}
                    />
                ) : (
                    <>
                        <ChatArea
                            messages={session.messages}
                            streamingMessage={streamingMessage}
                            scrollRef={chatScrollRef}
                            terminalHeight={terminalHeight}
                            terminalWidth={terminalWidth}
                            model={model}
                            provider={provider?.displayName || provider?.name}
                        />

                        {activeView === 'tasks' ? (
                            <TasksView terminalHeight={terminalHeight} scrollRef={secondaryScrollRef} />
                        ) : activeView === 'subagents' ? (
                            <SubAgentsView terminalHeight={terminalHeight} scrollRef={secondaryScrollRef} />
                        ) : activeView === 'shell' ? (
                            <ShellTasksView terminalHeight={terminalHeight} scrollRef={secondaryScrollRef} />
                        ) : (
                            <>
                                <StatusBar />
                                <InputBar
                                    value={value}
                                    onSubmit={handleSubmit}
                                    onChange={onInputChange}
                                    placeholder="Type a message or / for commands..."
                                />
                                <CommandPanel
                                    visible={showCommand}
                                    commands={commands}
                                    input={value}
                                    onInput={onCommandSelect}
                                    onClose={() => {
                                        setShowCommand(false);
                                        setValue('');
                                    }}
                                    terminalHeight={terminalHeight}
                                    terminalWidth={terminalWidth}
                                />
                                <Footer
                                    model={model}
                                    provider={provider.displayName}
                                />
                            </>
                        )}
                    </>
                )}
            </Box>
        </Box>
    );
}
