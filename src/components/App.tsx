import { Box, Text, useStdout, useInput } from 'ink';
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
import { useKeyboard } from '../hooks/useKeyboard.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { ProviderSelector } from './ProviderSelector.js';
import { loadConfig, saveConfig } from '../config.js';
import { useSession } from '../state/SessionProvider.js';
import { useChat } from '../hooks/useChat.js';
import { useUI } from '../state/UIProvider.js';
import StatusBar from './StatusBar.js';
import { ConfirmationModal } from './ToolConfirmationModal.js';
import SubAgentPanel from './SubAgentPanel.js';


interface AppProps {
    initialConfig: AppConfig;
}

export function App({ initialConfig }: AppProps) {
    const { stdout } = useStdout();
    const terminalHeight = stdout.rows ?? 24;
    const terminalWidth = stdout.columns ?? 80;
    const scrollRef = useRef<ScrollViewRef>(null) as React.RefObject<ScrollViewRef>;
    const abortRef = useRef(false);
    const { session, updateSession } = useSession();

    const [provider, setProvider] = useState<AIProvider>(() => getProvider(initialConfig.activeProvider));
    const [model, setModel] = useState(initialConfig.model);
    const [connConfig, setConnConfig] = useState<ProviderConnectionConfig | undefined>(() => {
        if (initialConfig.providers?.[initialConfig.activeProvider]) {
            return initialConfig.providers?.[initialConfig.activeProvider];
        }
        if ((initialConfig as any).apiKey || (initialConfig as any).baseUrl) {
            const cfg: ProviderConnectionConfig = {};
            if ((initialConfig as any).apiKey) cfg.apiKey = (initialConfig as any).apiKey;
            if ((initialConfig as any).baseUrl) cfg.baseUrl = (initialConfig as any).baseUrl;
            return cfg;
        }
        return undefined;
    });

    const [resetKey, setResetKey] = useState(0);
    const [showCommand, setShowCommand] = useState(false);
    const [showModelSelector, setShowModelSelector] = useState(false);
    const [showProviderSelector, setShowProviderSelector] = useState(false);
    const [availableModels, setAvailableModels] = useState<Model[]>([]);
    const [availableProviders, setAvailableProviders] = useState<{ name: string; displayName: string }[]>([]);
    const [value, setValue] = useState('');

    // Synchronous seed for the next <TextInput> mount.
    // This ref is read at render time of the keyed TextInput and updated
    // synchronously before `setResetKey` is called.

    const initialInputValueRef = useRef<string>('');

    const { isStreaming, status, setStatus, pendingConfirmation, resolveConfirmation, subAgent } = useUI();
    const [isConfirmationExpanded, setIsConfirmationExpanded] = useState(false);

    useEffect(() => {
        if (!pendingConfirmation) {
            setIsConfirmationExpanded(false);
        }
    }, [pendingConfirmation]);

    useEffect(() => {
        scrollRef.current?.scrollToBottom();
    }, [session.messages]);

    const { messages, sendMessage, handleCommandResult, abort } = useChat({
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

    const handleSubmit = useCallback(async (value: string) => {
        if (isStreaming || !value.trim()) return;
        if (showCommand) return;
        initialInputValueRef.current = '';
        setResetKey((prev) => prev + 1);
        setShowCommand(false);

        const trimmed = value.trim();

        if (trimmed.startsWith('/')) {
            if (trimmed === '/model') {
                setStatus('Fetching models...');
                try {
                    const models = await provider.listModels(connConfig);
                    if (models.length === 0) {
                        handleCommandResult("No models available.", 'command');
                    } else {
                        setAvailableModels(models);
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

            const result = await handleCommand(trimmed, provider, model, connConfig, setProvider, setModel, setConnConfig);
            if (result.type === 'exit') {
                abortRef.current = true;
                process.exit(0);
            }
            handleCommandResult(result.message, 'command');
            setValue('');
            initialInputValueRef.current = '';
            setResetKey(prev => prev + 1);
            return;
        }

        await sendMessage(trimmed);
        setValue('');
        initialInputValueRef.current = '';
        setResetKey(prev => prev + 1);
    }, [isStreaming, provider, model, connConfig, sendMessage, handleCommandResult, setStatus, showCommand]);

    const onCommandSelect = useCallback((value: string) => {
        setValue(value);
        initialInputValueRef.current = value;
        setShowCommand(false);
        setResetKey((prev) => prev + 1);
    }, []);

    const onInputChange = useCallback((value: string) => {
        setValue(value);
        setShowCommand(value.startsWith('/'));
    }, []);


    useKeyboard(scrollRef, !showModelSelector && !showProviderSelector && !pendingConfirmation && !showCommand, abort, isStreaming);

    if (pendingConfirmation) {
        return (
            <Box flexDirection="row">
                <Box flexDirection="column" height={terminalHeight - 1} width={terminalWidth - 1}>
                    {!isConfirmationExpanded && (
                        <ChatArea messages={session.messages} scrollRef={scrollRef} terminalHeight={terminalHeight} />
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
                            initialInputValueRef.current = '';
                            setResetKey((prev) => prev + 1);
                            try {
                                const { getProvider } = await import('../providers/registry.js');
                                const newProvider = getProvider(selected.name);
                                setProvider(newProvider);

                                const config = await loadConfig();
                                config.activeProvider = selected.name;
                                const newConnConfig = config.providers?.[selected.name];
                                setConnConfig(newConnConfig);
                                await saveConfig(config);

                                updateSession(prev => ({ ...prev!, messages: [...prev!.messages, { role: 'command', content: `Active provider set to "${newProvider.displayName}".`, metadata: { time: new Date().toISOString() } }] }));
                            } catch (error: any) {
                                updateSession(prev => ({ ...prev!, messages: [...prev!.messages, { role: 'command', content: `Error switching provider: ${error.message}`, metadata: { time: new Date().toISOString() } }] }));
                            }
                        }}
                        onCancel={() => {
                            setShowProviderSelector(false);
                            setValue('');
                            initialInputValueRef.current = '';
                            setResetKey((prev) => prev + 1);
                        }}
                    />
                ) : showModelSelector ? (
                    <ModelSelector
                        models={availableModels}
                        terminalHeight={terminalHeight}
                        onSelect={async (selected) => {
                            setModel(selected.name);
                            setShowModelSelector(false);
                            setValue('');
                            initialInputValueRef.current = '';
                            setResetKey((prev) => prev + 1);
                            const config = await loadConfig();
                            config.model = selected.name;
                            await saveConfig(config);
                            updateSession(prev => ({ ...prev!, messages: [...prev!.messages, { role: 'command', content: `Active model set to "${selected.name}".`, metadata: { time: new Date().toISOString() } }] }));
                        }}
                        onCancel={() => {
                            setShowModelSelector(false);
                            setValue('');
                            initialInputValueRef.current = '';
                            setResetKey((prev) => prev + 1);
                        }}
                    />
                ) : (
                    <>
                        <ChatArea messages={session.messages} scrollRef={scrollRef} terminalHeight={terminalHeight} />
                        <SubAgentPanel subAgentState={subAgent} />
                        <StatusBar />
                        <InputBar
                            onSubmit={handleSubmit}
                            onChange={onInputChange}
                            resetKey={resetKey}
                            initialValue={initialInputValueRef.current}
                            placeholder="Type a message or /help..."
                        />
                        <CommandPanel visible={showCommand} commands={commands} input={value} onInput={onCommandSelect} terminalHeight={terminalHeight} />
                        <Footer
                            model={model}
                            provider={provider.displayName}
                        />
                    </>
                )}
            </Box>
        </Box>
    );
}
