import { Box, Text, useApp, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import React, { useState, useCallback, useRef, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { AppConfig } from '../config.js';
import { getProvider } from '../providers/registry.js';
import type { AIProvider, ChatMessage, ProviderConnectionConfig } from '../providers/types.js';
import { commands, handleCommand } from '../commands.js';
import { Footer } from './Footer.js';
import { Header } from './Header.js';
import { ChatArea } from './ChatArea.js';
import { InputBar } from './InputBar.js';
import { CommandPanel, shouldShowCommandPanel } from './CommandPanel.js';
import { useKeyboard, keyboardState } from '../hooks/useKeyboard.js';
import { ModelSelector, type Model } from './ModelSelector.js';
import { EffortSelector } from './EffortSelector.js';
import { resolveModel, getNextEffort, reconcileEffort, getModelCatalogVersion, subscribeModelCatalog } from '../helpers/models.js';
import { fetchModelsForProvider } from '../helpers/modelSelection.js';
import { ProviderSelector } from './ProviderSelector.js';
import { ProviderManager } from './ProviderManager.js';
import { SessionsManager } from './SessionsManager.js';
import { StatsView } from './StatsView.js';
import { SettingsScreen } from './SettingsScreen.js';
import { getResolvedSettings } from '../helpers/settings.js';
import { useResolvedSettings } from '../hooks/useSettings.js';
import { setThemePreference, themeStore } from '../constants/theme.js';
import { withSystemOneProviderAndModel } from '../helpers/systemOne.js';
import { DirsManager } from './DirsManager.js';
import { loadConfig, saveConfig } from '../config.js';
import { useSession, sessionStore } from '../state/SessionProvider.js';
import { flushUsage, recordLlmUsage } from '../state/usageStore.js';
import type { StatsTimeframe } from '../helpers/usageStats.js';
import { useChat, type UsageReport } from '../hooks/useChat.js';
import { useUI } from '../state/UIProvider.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { useTerminalFocus } from '../hooks/useTerminalFocus.js';
import StatusBar from './StatusBar.js';
import { ConfirmationModal } from './ToolConfirmationModal.js';
import { AskUserModal } from './AskUserModal.js';
import { addAllowedDir } from '../tools/guards/path-safety.js';
import { addShellApprovalRules } from '../tools/guards/shell-classifier.js';
import { TasksView } from './TasksView.js';
import { SubAgentsView } from './SubAgentsView.js';
import { ShellTasksView } from './ShellTasksView.js';
import { taskManager } from '../tools/shell/ShellTaskManager.js';

interface AppProps {
    initialConfig: AppConfig;
    onExit?: (() => void) | undefined;
}

export function App({ initialConfig, onExit }: AppProps) {
    useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot, themeStore.getSnapshot);
    const { exit: exitInk } = useApp();
    const { columns: terminalWidth, rows: terminalHeight } = useTerminalSize();
    const resolvedSettings = useResolvedSettings();
    useEffect(() => {
        setThemePreference(resolvedSettings.theme);
    }, [resolvedSettings.theme]);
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

    const [showCommand, setShowCommandState] = useState(false);
    const showCommandRef = useRef(false);
    const setShowCommand = useCallback((next: boolean) => {
        showCommandRef.current = next;
        setShowCommandState(next);
    }, []);
    const [showModelSelector, setShowModelSelector] = useState(false);
    const [showEffortSelector, setShowEffortSelector] = useState(false);
    const [showProviderSelector, setShowProviderSelector] = useState(false);
    const [showProviderManager, setShowProviderManager] = useState(false);
    const [showSessionsManager, setShowSessionsManager] = useState(false);
    const [statsTimeframe, setStatsTimeframe] = useState<StatsTimeframe | null>(null);
    const [settingsScope, setSettingsScope] = useState<'global' | 'session' | null>(null);
    const [selectorPurpose, setSelectorPurpose] = useState<'active' | 'systemOne'>('active');
    const [systemOnePickerProvider, setSystemOnePickerProvider] = useState<string | null>(null);
    const [showDirsManager, setShowDirsManager] = useState(false);
    const [availableModels, setAvailableModels] = useState<Model[]>([]);
    const [availableProviders, setAvailableProviders] = useState<{ name: string; displayName: string }[]>([]);
    const [value, setValue] = useState('');

    const {
        isStreaming,
        status,
        setStatus,
        setIsStreaming,
        activeModal,
        pendingConfirmation,
        resolveConfirmation,
        pendingUserQuestion,
        resolveUserQuestion,
        activeView,
    } = useUI();
    const terminalFocused = useTerminalFocus();
    const [isConfirmationExpanded, setIsConfirmationExpanded] = useState(false);
    const [isAskUserExpanded, setIsAskUserExpanded] = useState(false);

    const catalogVersion = useSyncExternalStore(subscribeModelCatalog, getModelCatalogVersion, getModelCatalogVersion);
    const resolvedModel = useMemo(() => resolveModel(model), [model, catalogVersion]);
    const activeTargetRef = useRef({ provider, connConfig, model, providerContextKey: '' });
    activeTargetRef.current.provider = provider;
    activeTargetRef.current.connConfig = connConfig;
    activeTargetRef.current.model = model;

    // Reconcile contextLength and reasoningEffort once the deferred models-dev.json cache hydrates.
    useEffect(() => {
        if (catalogVersion === 0) return;
        const current = sessionStore.getSnapshot();
        if (!current) return;
        const hasOverride = getResolvedSettings(current.settings).contextWindow !== undefined;
        const hasProviderCtx = activeTargetRef.current.providerContextKey === `${current.id}:${provider.name}:${model}`;
        const nextCtx = !hasOverride && !hasProviderCtx && resolvedModel.contextLength && resolvedModel.contextLength !== current.contextLength
            ? resolvedModel.contextLength
            : undefined;
        const storedEffort = current.settings.reasoningEffort;
        const nextEffort = storedEffort === undefined
            ? resolvedModel.defaultEffort
            : reconcileEffort(resolvedModel.supportedEfforts, storedEffort);
        if (nextCtx === undefined && nextEffort === storedEffort) return;
        updateSession(prev => !prev || prev.id !== current.id ? prev! : {
            ...prev,
            ...(nextCtx !== undefined ? { contextLength: nextCtx } : {}),
            ...(nextEffort !== storedEffort ? { settings: { ...prev.settings, reasoningEffort: nextEffort } } : {}),
        });
    }, [catalogVersion, provider.name, model, resolvedModel, updateSession]);

    // Refine contextLength from the provider in the background without blocking first paint.
    useEffect(() => {
        const { provider: activeProvider, model: activeModel, connConfig: activeConn } = activeTargetRef.current;
        if (!activeProvider.getModelInfo || !activeModel) return;
        let cancelled = false;
        void activeProvider.getModelInfo(activeModel, activeConn).then((info) => {
            if (cancelled || info.contextLength === undefined) return;
            const current = sessionStore.getSnapshot();
            if (
                !current ||
                current.id !== session.id ||
                activeTargetRef.current.model !== activeModel ||
                activeTargetRef.current.provider.name !== activeProvider.name
            ) return;
            if (getResolvedSettings(current.settings).contextWindow !== undefined) return;
            if (info.contextLengthSource !== 'catalog') {
                activeTargetRef.current.providerContextKey = `${session.id}:${activeProvider.name}:${activeModel}`;
            }
            if (current.contextLength !== info.contextLength) {
                updateSession(prev => prev && prev.id === session.id ? { ...prev, contextLength: info.contextLength! } : prev!);
            }
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [session.id, updateSession]);

    // Called from every path that changes the active model so a stale effort
    // never survives into a request. buildChatParams would coerce it silently.
    const revalidateEffortForModel = useCallback((nextModelName: string) => {
        const current = sessionStore.getSnapshot();
        if (!current) return;
        const next = resolveModel(nextModelName);
        const stored = current.settings.reasoningEffort;
        const reconciled = reconcileEffort(next.supportedEfforts, stored);
        if (reconciled === stored) return;
        sessionStore.updateSession(prev => ({
            ...prev!,
            settings: { ...prev!.settings, reasoningEffort: reconciled },
        }));
    }, []);

    const activeScrollRef = activeView === 'chat' ? chatScrollRef : secondaryScrollRef;

    useEffect(() => {
        chatScrollRef.current?.scrollToBottom();
    }, [session.messages]);

    useEffect(() => {
        chatScrollRef.current?.remeasure();
        secondaryScrollRef.current?.remeasure();
        chatScrollRef.current?.scrollToBottom();
    }, [terminalHeight, terminalWidth]);

    // A stored effort from a previous model may not be valid for the current one
    // (or the current model may not support effort at all), so re-validate it
    // against the resolved spec instead of trusting the stored string.
    const activeEffort = reconcileEffort(resolvedModel.supportedEfforts, session.settings.reasoningEffort);

    const { messages, streamingMessage, runningTool, sendMessage, handleCommandResult, abort } = useChat({
        provider,
        providerConfig: connConfig as any,
        model,
        messages: session.messages,
        agentMode: session.agentMode,
        // Fall back to the model's own default when the session has no stored effort.
        thinking: resolvedModel.reasoning && activeEffort !== 'none',
        reasoningEffort: activeEffort,
        onTokenUsage: useCallback((report: UsageReport) => {
            const snap = sessionStore.getSnapshot();
            const recorded = recordLlmUsage({
                source: 'chat',
                provider: report.provider || provider.name || 'unknown',
                baseUrl: connConfig?.baseUrl,
                model: report.model || model,
                usage: report.usage,
                sessionId: snap?.id,
                projectPath: snap?.rootPath,
                agentId: 'main',
                agentMode: snap?.agentMode,
                durationMs: report.durationMs,
                ttftMs: report.ttftMs,
                stopReason: report.stopReason,
            });
            const promptTokens = Number(report.usage.prompt_tokens) || 0;
            const completionTokens = Number(report.usage.completion_tokens) || 0;
            updateSession(prev => ({
                ...prev!,
                tokensIn: (prev!.tokensIn || 0) + recorded.tokensIn,
                tokensOut: (prev!.tokensOut || 0) + recorded.tokensOut,
                tokensCache: (prev!.tokensCache || 0) + recorded.tokensCacheRead,
                tokensCacheWrite: (prev!.tokensCacheWrite || 0) + recorded.tokensCacheWrite,
                costUsd: (prev!.costUsd || 0) + (recorded.costUsd ?? 0),
                lastPromptTokens: promptTokens + completionTokens
            }));
        }, [updateSession, provider.name, connConfig?.baseUrl, model]),
        onMessagesChange: useCallback((newMessages: ChatMessage[]) => {
            updateSession(prev => ({ ...prev!, messages: newMessages }));
        }, [updateSession])
    });


    const handleSubmit = useCallback(async (submittedValue: string) => {
        if (isStreaming || !submittedValue.trim()) return;
        if (showCommandRef.current && shouldShowCommandPanel(submittedValue, commands)) return;
        setShowCommand(false);

        const trimmed = submittedValue.trim();
        setValue('');

        if (trimmed.startsWith('/')) {
            if (trimmed === '/model') {
                setStatus('Fetching models...');
                try {
                    const models = await provider.listModels(connConfig, { purpose: 'chat' });
                    // Duplicate ids break React keys and make rows vanish
                    const seen = new Set<string>();
                    const uniqueModels = models.filter(m => m.name && !seen.has(m.name) && seen.add(m.name));
                    if (uniqueModels.length === 0) {
                        handleCommandResult("No models available.", 'command', { commandType: 'warning', commandLabel: '/model' });
                    } else {
                        setSelectorPurpose('active');
                        setAvailableModels(uniqueModels);
                        setShowModelSelector(true);
                    }
                } catch (error: any) {
                    handleCommandResult(`Failed to fetch models: ${error.message}`, 'command', { commandType: 'error', commandLabel: '/model' });
                } finally {
                    setStatus('Ready');
                }
                return;
            }

            if (trimmed === '/effort') {
                if (resolvedModel.supportedEfforts.length === 0) {
                    handleCommandResult(`Model "${model}" does not support reasoning effort levels.`, 'command', { commandType: 'warning', commandLabel: '/effort' });
                    return;
                }
                setShowEffortSelector(true);
                return;
            }

            if (trimmed === '/provider' || trimmed === '/systemone') {
                const isSystemOne = trimmed === '/systemone';
                setStatus('Fetching providers...');
                try {
                    const { listProviders } = await import('../providers/registry.js');
                    // Filter out the generic `openai` entry: it's a placeholder used by the setup wizard to clone
                    // into a named custom provider. Surfacing it here would be confusing — the real "add new" flow
                    // lives inside the /providers manager (hotkey `n`).
                    const providers = listProviders().filter(p => p.name !== 'openai');
                    setSelectorPurpose(isSystemOne ? 'systemOne' : 'active');
                    setAvailableProviders(providers);
                    setShowProviderSelector(true);
                } catch (error: any) {
                    handleCommandResult(`Failed to fetch providers: ${error.message}`, 'command', { commandType: 'error', commandLabel: isSystemOne ? '/systemone' : '/provider' });
                } finally {
                    setStatus('Ready');
                }
                return;
            }

            if (trimmed === '/providers') {
                setShowProviderManager(true);
                return;
            }

            if (trimmed === '/sessions') {
                setShowSessionsManager(true);
                return;
            }

            const parts = trimmed.split(/\s+/);
            const cmdToken = parts[0]?.toLowerCase();
            if (cmdToken === '/stats' || cmdToken === '/usage') {
                const rawArg = parts.slice(1).join(' ');
                const arg = rawArg.toLowerCase();
                const cmdLabel = parts[0] || '/stats';
                if (!arg) {
                    setStatsTimeframe('7d');
                    return;
                }
                if (arg === 'session' || arg === 'today' || arg === '7d' || arg === '30d' || arg === 'all') {
                    setStatsTimeframe(arg);
                    return;
                }
                handleCommandResult(
                    `Unknown timeframe "${rawArg}". Use: session, today, 7d, 30d, or all.`,
                    'command',
                    { commandType: 'warning', commandLabel: cmdLabel }
                );
                return;
            }

            if (trimmed === '/settings') {
                setSettingsScope('global');
                return;
            }

            if (trimmed === '/dirs') {
                setShowDirsManager(true);
                return;
            }

            const result = await handleCommand(trimmed, provider, model, connConfig, {
                onStatus: setStatus,
                onStreamingChange: setIsStreaming,
            });
            if (result.type === 'exit') {
                abortRef.current = true;
                abort();
                if (onExit) {
                    onExit();
                    return;
                }
                taskManager.cleanup();
                await flushUsage().catch(() => {});
                exitInk();
                process.exit(0);
                return;
            }
            const commandLabel = trimmed.split(/\s+/)[0];
            handleCommandResult(result.message, 'command', {
                commandType: result.type,
                ...(commandLabel ? { commandLabel } : {}),
            });
            return;
        }

        await sendMessage(trimmed);
    }, [isStreaming, provider, model, connConfig, sendMessage, handleCommandResult, setStatus, setIsStreaming, setShowCommand, resolvedModel.supportedEfforts, abort, onExit, exitInk]);

    const onCommandSelect = useCallback((selected: string) => {
        if (!showCommandRef.current) return;
        setValue(selected);
        setShowCommand(false);
    }, [setShowCommand]);

    const onCommandClose = useCallback(() => {
        if (!showCommandRef.current) return;
        setShowCommand(false);
        setValue('');
    }, [setShowCommand]);

    const onInputChange = useCallback((newValue: string) => {
        setValue(newValue);
        setShowCommand(shouldShowCommandPanel(newValue, commands));
    }, [setShowCommand]);


    const handleCycleEffort = useCallback(() => {
        if (isStreaming) return;
        if (resolvedModel.supportedEfforts.length === 0) {
            handleCommandResult(`Model "${model}" does not support reasoning effort levels.`, 'command', { commandType: 'warning', commandLabel: '/effort' });
            return;
        }

        const nextEffort = getNextEffort(resolvedModel.supportedEfforts, activeEffort);
        if (!nextEffort) return;

        updateSession(prev => ({
            ...prev!,
            settings: { ...prev!.settings, reasoningEffort: nextEffort },
            messages: [
                ...prev!.messages,
                {
                    role: 'command',
                    content: `Reasoning effort set to "${nextEffort}".`,
                    metadata: { time: new Date().toISOString(), commandType: 'success', commandLabel: '/effort' }
                }
            ]
        }));
    }, [isStreaming, resolvedModel.supportedEfforts, activeEffort, model, handleCommandResult, updateSession]);

    const showConfirmationModal = Boolean(pendingConfirmation && activeModal !== 'question');
    const showAskUserModal = Boolean(pendingUserQuestion && activeModal === 'question');

    useKeyboard(
        activeScrollRef,
        !showModelSelector && !showEffortSelector && !showProviderSelector && !showProviderManager && !showSessionsManager && !showDirsManager && statsTimeframe === null && !showConfirmationModal && !showAskUserModal && !showCommand && settingsScope === null,
        abort,
        isStreaming,
        handleCycleEffort
    );

    if (showAskUserModal && pendingUserQuestion) {
        return (
            <Box flexDirection="row">
                <Box flexDirection="column" height={terminalHeight - 1} width={terminalWidth - 1}>
                    {!isAskUserExpanded && (
                        <ChatArea
                            messages={session.messages}
                            streamingMessage={streamingMessage}
                            scrollRef={chatScrollRef}
                            terminalHeight={terminalHeight}
                            terminalWidth={terminalWidth}
                            model={model}
                            provider={provider?.displayName || provider?.name}
                            runningTool={runningTool}
                        />
                    )}
                    <AskUserModal
                        request={pendingUserQuestion}
                        onSubmit={(response) => {
                            setIsAskUserExpanded(false);
                            resolveUserQuestion(response);
                        }}
                        isExpanded={isAskUserExpanded}
                        onToggleExpand={() => setIsAskUserExpanded(prev => !prev)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                </Box>
            </Box>
        );
    }

    if (showConfirmationModal && pendingConfirmation) {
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
                            runningTool={runningTool}
                        />
                    )}
                    <ConfirmationModal
                        toolName={pendingConfirmation.toolName}
                        preview={pendingConfirmation.preview}
                        reason={pendingConfirmation.reason}
                        targetDir={pendingConfirmation.targetDir}
                        approvalChoice={pendingConfirmation.approvalChoice}
                        onApprove={() => {
                            setIsConfirmationExpanded(false);
                            resolveConfirmation(true);
                        }}
                        onApproveAndAllowDir={(dir) => {
                            addAllowedDir(dir);
                            setIsConfirmationExpanded(false);
                            resolveConfirmation(true);
                        }}
                        onApproveSessionRule={(rules) => {
                            addShellApprovalRules(rules);
                            setIsConfirmationExpanded(false);
                            resolveConfirmation(true);
                        }}
                        onReject={() => {
                            setIsConfirmationExpanded(false);
                            resolveConfirmation(false);
                        }}
                        isExpanded={isConfirmationExpanded}
                        onToggleExpand={() => setIsConfirmationExpanded(prev => !prev)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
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
                            if (selectorPurpose === 'systemOne') {
                                try {
                                    const cfg = await loadConfig();
                                    setStatus('Fetching decision models...');
                                    const models = await fetchModelsForProvider(
                                        selected.name,
                                        cfg.providers?.[selected.name],
                                        'decision',
                                    );
                                    if (models.length === 0) {
                                        setSelectorPurpose('active');
                                        setSystemOnePickerProvider(null);
                                        handleCommandResult(`No decision models found for provider "${selected.name}".`, 'command', { commandType: 'warning', commandLabel: '/systemone' });
                                        return;
                                    }
                                    setSystemOnePickerProvider(selected.name);
                                    setAvailableModels(models);
                                    setShowModelSelector(true);
                                } catch (error: any) {
                                    setSelectorPurpose('active');
                                    setSystemOnePickerProvider(null);
                                    handleCommandResult(`Failed to fetch decision models: ${error.message}`, 'command', { commandType: 'error', commandLabel: '/systemone' });
                                } finally {
                                    setStatus('Ready');
                                }
                                return;
                            }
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
                                const models = await newProvider.listModels(newConnConfig, { purpose: 'chat' });
                                setAvailableModels(models);
                                setShowModelSelector(true);

                                updateSession(prev => ({
                                    ...prev!,
                                    messages: [...prev!.messages, { role: 'command', content: `Active provider set to "${newProvider.displayName}".`, metadata: { time: new Date().toISOString(), commandType: 'success', commandLabel: '/provider' } }]
                                }));
                            } catch (error: any) {
                                updateSession(prev => ({ ...prev!, messages: [...prev!.messages, { role: 'command', content: `Error switching provider: ${error.message}`, metadata: { time: new Date().toISOString(), commandType: 'error', commandLabel: '/provider' } }] }));
                            } finally {
                                setStatus('Ready');
                            }
                        }}
                        onCancel={() => {
                            setShowProviderSelector(false);
                            setSelectorPurpose('active');
                            setSystemOnePickerProvider(null);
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
                            revalidateEffortForModel(newConfig.model);
                        }}
                        onClose={() => setShowProviderManager(false)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : showSessionsManager ? (
                    <SessionsManager
                        activeSessionId={session.id}
                        rootPath={session.rootPath}
                        isStreaming={isStreaming}
                        onSessionChange={(next) => {
                            sessionStore._setSession(next);
                            setShowSessionsManager(false);
                        }}
                        onClose={() => setShowSessionsManager(false)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : statsTimeframe ? (
                    <StatsView
                        activeSessionId={session.id}
                        initialTimeframe={statsTimeframe}
                        onClose={() => setStatsTimeframe(null)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : settingsScope ? (
                    <SettingsScreen
                        scope={settingsScope}
                        initialConfig={config}
                        model={model}
                        onConfigChange={(newConfig) => {
                            setConfig(newConfig);
                            const providerChanged = newConfig.activeProvider !== provider.name;
                            const modelChanged = newConfig.model !== model;
                            if (providerChanged || modelChanged) {
                                let nextProvider = provider;
                                try {
                                    nextProvider = getProvider(newConfig.activeProvider);
                                    setProvider(nextProvider);
                                } catch {
                                    // Keep current provider if unknown to the registry.
                                }
                                setModel(newConfig.model);
                                const nextConnConfig = newConfig.providers?.[newConfig.activeProvider];
                                setConnConfig(nextConnConfig);
                                revalidateEffortForModel(newConfig.model);

                                if (nextProvider.getModelInfo && newConfig.model) {
                                    const targetSessionId = session.id;
                                    const targetProviderName = nextProvider.name;
                                    const targetModel = newConfig.model;
                                    void nextProvider.getModelInfo(targetModel, nextConnConfig)
                                        .then((info) => {
                                            const current = sessionStore.getSnapshot();
                                            if (
                                                !current ||
                                                current.id !== targetSessionId ||
                                                activeTargetRef.current.model !== targetModel ||
                                                activeTargetRef.current.provider.name !== targetProviderName
                                            ) return;
                                            if (
                                                info.contextLength !== undefined &&
                                                getResolvedSettings(current.settings).contextWindow === undefined
                                            ) {
                                                if (info.contextLengthSource !== 'catalog') {
                                                    activeTargetRef.current.providerContextKey = `${targetSessionId}:${targetProviderName}:${targetModel}`;
                                                }
                                                updateSession(prev => prev && prev.id === targetSessionId ? { ...prev, contextLength: info.contextLength! } : prev!);
                                            }
                                        })
                                        .catch(() => {});
                                }
                            }
                        }}
                        onClose={() => setSettingsScope(null)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : showDirsManager ? (
                    <DirsManager
                        onClose={() => setShowDirsManager(false)}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                    />
                ) : showModelSelector ? (
                    <ModelSelector
                        models={availableModels}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                        title={
                            selectorPurpose === 'systemOne' && systemOnePickerProvider
                                ? `Select System One decision model (${systemOnePickerProvider}):`
                                : 'Select a model:'
                        }
                        onSelect={async (selected) => {
                            if (selectorPurpose === 'systemOne' && systemOnePickerProvider) {
                                const pickedProvider = systemOnePickerProvider;
                                setShowModelSelector(false);
                                setSelectorPurpose('active');
                                setSystemOnePickerProvider(null);
                                setValue('');

                                try {
                                    const disk = await loadConfig();
                                    const nextConfig = withSystemOneProviderAndModel(disk, pickedProvider, selected.name);
                                    await saveConfig(nextConfig);
                                    setConfig(nextConfig);
                                    handleCommandResult(
                                        `System One decision model set to "${pickedProvider} / ${selected.name}".`,
                                        'command',
                                        { commandType: 'success', commandLabel: '/systemone' },
                                    );
                                } catch (error: any) {
                                    handleCommandResult(
                                        `Failed to save System One model: ${error?.message || String(error)}`,
                                        'command',
                                        { commandType: 'error', commandLabel: '/systemone' },
                                    );
                                }
                                return;
                            }

                            const prevEffort = activeEffort;
                            const targetSessionId = session.id;
                            const targetProviderName = provider.name;
                            const targetModel = selected.name;
                            setModel(selected.name);
                            revalidateEffortForModel(selected.name);
                            setShowModelSelector(false);
                            setValue('');
                            const config = await loadConfig();
                            config.model = selected.name;
                            await saveConfig(config);

                            let providerCtxLength: number | undefined;
                            let providerCtxSource: 'provider' | 'catalog' | undefined;
                            if (provider.getModelInfo) {
                                try {
                                    const modelInfo = await provider.getModelInfo(selected.name, connConfig);
                                    if (modelInfo.contextLength !== undefined) {
                                        providerCtxLength = modelInfo.contextLength;
                                        providerCtxSource = modelInfo.contextLengthSource;
                                    }
                                } catch (e) {}
                            }

                            const nextModel = resolveModel(selected.name ?? '');
                            const resolvedCtxLength = providerCtxLength ?? nextModel.contextLength;
                            const currentAfterFetch = sessionStore.getSnapshot();
                            if (
                                providerCtxLength !== undefined &&
                                providerCtxSource !== 'catalog' &&
                                currentAfterFetch?.id === targetSessionId &&
                                activeTargetRef.current.model === targetModel &&
                                activeTargetRef.current.provider.name === targetProviderName &&
                                getResolvedSettings(currentAfterFetch.settings).contextWindow === undefined
                            ) {
                                activeTargetRef.current.providerContextKey = `${targetSessionId}:${targetProviderName}:${targetModel}`;
                            }

                            const keptEffort = prevEffort !== undefined && nextModel.supportedEfforts.includes(prevEffort);
                            const effortNote = !nextModel.supportedEfforts.length
                                ? ''
                                : keptEffort
                                    ? ` Reasoning effort kept at "${prevEffort}".`
                                    : prevEffort !== undefined
                                        ? ` Reasoning effort reset to "${nextModel.defaultEffort}" (previous level "${prevEffort}" is not supported by this model).`
                                        : ` Reasoning effort set to "${nextModel.defaultEffort}".`;

                            updateSession(prev => {
                                const isSameTarget =
                                    prev?.id === targetSessionId &&
                                    activeTargetRef.current.model === targetModel &&
                                    activeTargetRef.current.provider.name === targetProviderName;
                                const hasOverride = getResolvedSettings(prev?.settings).contextWindow !== undefined;
                                const nextCtxLength = isSameTarget && !hasOverride && resolvedCtxLength !== undefined
                                    ? resolvedCtxLength
                                    : prev!.contextLength;
                                return {
                                    ...prev!,
                                    contextLength: nextCtxLength,
                                    messages: [...prev!.messages, { role: 'command', content: `Active model set to "${selected.name}".${effortNote}`, metadata: { time: new Date().toISOString(), commandType: 'success', commandLabel: '/model' } }]
                                };
                            });
                        }}
                        onCancel={() => {
                            setShowModelSelector(false);
                            setSelectorPurpose('active');
                            setSystemOnePickerProvider(null);
                            setValue('');
                        }}
                    />
                ) : showEffortSelector ? (
                    <EffortSelector
                        options={resolvedModel.supportedEfforts}
                        currentEffort={activeEffort}
                        terminalHeight={terminalHeight}
                        terminalWidth={terminalWidth}
                        onSelect={(effort) => {
                            setShowEffortSelector(false);
                            setValue('');
                            updateSession(prev => ({
                                ...prev!,
                                settings: { ...prev!.settings, reasoningEffort: effort },
                                messages: [...prev!.messages, { role: 'command', content: `Reasoning effort set to "${effort}".`, metadata: { time: new Date().toISOString(), commandType: 'success', commandLabel: '/effort' } }]
                            }));
                        }}
                        onCancel={() => {
                            setShowEffortSelector(false);
                            setValue('');
                        }}
                    />
                ) : (
                    <>
                        <Header terminalWidth={terminalWidth} />
                        <ChatArea
                            messages={session.messages}
                            streamingMessage={streamingMessage}
                            scrollRef={chatScrollRef}
                            terminalHeight={terminalHeight}
                            terminalWidth={terminalWidth}
                            model={model}
                            provider={provider?.displayName || provider?.name}
                            runningTool={runningTool}
                        />

                        {activeView === 'tasks' ? (
                            <TasksView terminalHeight={terminalHeight} terminalWidth={terminalWidth} scrollRef={secondaryScrollRef} />
                        ) : activeView === 'subagents' ? (
                            <SubAgentsView terminalHeight={terminalHeight} terminalWidth={terminalWidth} scrollRef={secondaryScrollRef} />
                        ) : activeView === 'shell' ? (
                            <ShellTasksView terminalHeight={terminalHeight} terminalWidth={terminalWidth} scrollRef={secondaryScrollRef} />
                        ) : (
                            <>
                                <StatusBar />
                                <InputBar
                                    value={value}
                                    onSubmit={handleSubmit}
                                    onChange={onInputChange}
                                    focus={terminalFocused}
                                    placeholder="Ask Cuasoh Code or type / for commands..."
                                />
                                <CommandPanel
                                    visible={showCommand}
                                    commands={commands}
                                    input={value}
                                    onInput={onCommandSelect}
                                    onClose={onCommandClose}
                                    terminalHeight={terminalHeight}
                                    terminalWidth={terminalWidth}
                                />
                                <Footer
                                    model={model}
                                    provider={provider.displayName}
                                    effort={resolvedModel.supportedEfforts.length > 0 ? activeEffort : undefined}
                                    terminalWidth={terminalWidth}
                                />
                            </>
                        )}
                    </>
                )}
            </Box>
        </Box>
    );
}
