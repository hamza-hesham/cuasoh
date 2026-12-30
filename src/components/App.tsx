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
import {
    preloadModelsForAllProviders,
    withActiveModelConfig,
    withToggledPinnedModel,
} from '../helpers/modelSelection.js';
import {
    resolveAllProviderModelsPatch,
    useAllProviderModelsLoader,
} from '../hooks/useAllProviderModelsLoader.js';
import { ProviderManager } from './ProviderManager.js';
import { SessionsManager } from './SessionsManager.js';
import { StatsView } from './StatsView.js';
import { SettingsScreen } from './SettingsScreen.js';
import { getResolvedSettings } from '../helpers/settings.js';
import { useResolvedSettings } from '../hooks/useSettings.js';
import { COLORS, setThemePreference, themeStore } from '../constants/theme.js';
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

interface ModelPickerState {
    mode: 'chat' | 'systemOne';
    models: Model[];
    notice?: string | null;
    isRefreshing?: boolean;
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
    const modelSaveSeqRef = useRef(0);
    const pinSaveSeqRef = useRef(0);
    const configWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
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
    const [modelPicker, setModelPicker] = useState<ModelPickerState | null>(null);
    const [showEffortSelector, setShowEffortSelector] = useState(false);
    const [showProviderManager, setShowProviderManager] = useState(false);
    const [showSessionsManager, setShowSessionsManager] = useState(false);
    const [statsTimeframe, setStatsTimeframe] = useState<StatsTimeframe | null>(null);
    const [settingsScope, setSettingsScope] = useState<'global' | 'session' | null>(null);
    const [showDirsManager, setShowDirsManager] = useState(false);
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

    const [providerMaxOutputTokens, setProviderMaxOutputTokens] = useState<{ key: string; value: number } | null>(null);
    const catalogVersion = useSyncExternalStore(subscribeModelCatalog, getModelCatalogVersion, getModelCatalogVersion);
    const resolvedModel = useMemo(() => resolveModel(model), [model, catalogVersion]);
    const activeTargetKey = `${provider.name}:${model}`;
    const activeMaxOutputTokens =
        providerMaxOutputTokens?.key === activeTargetKey
            ? providerMaxOutputTokens.value
            : undefined;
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
        maxOutputTokens: activeMaxOutputTokens,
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


    const enqueueConfigWrite = useCallback((
        transform: (disk: AppConfig) => AppConfig,
        options?: { seq?: number; onSaved?: (saved: AppConfig) => void; onError?: (err: unknown) => void },
    ) => {
        configWriteQueueRef.current = configWriteQueueRef.current
            .then(async () => {
                const disk = await loadConfig();
                if (options?.seq !== undefined && modelSaveSeqRef.current !== options.seq) return;
                const next = transform(disk);
                await saveConfig(next);
                if (options?.seq !== undefined && modelSaveSeqRef.current !== options.seq) return;
                options?.onSaved?.(next);
            })
            .catch((err) => {
                if (options?.seq !== undefined && modelSaveSeqRef.current !== options.seq) return;
                options?.onError?.(err);
            });
    }, []);

    // Warm the multi-provider model cache after the TUI has mounted and initial catalog hydration starts.
    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void preloadModelsForAllProviders(initialConfig, { purpose: 'chat', signal: controller.signal });
        }, 80);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [initialConfig]);

    // Enrich active session contextLength and maxOutputTokens from provider.getModelInfo in the background.
    useEffect(() => {
        if (!provider.getModelInfo || !model) return;
        const targetSessionId = session.id;
        const targetProviderName = provider.name;
        const targetModel = model;
        const targetKey = `${targetProviderName}:${targetModel}`;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void provider.getModelInfo!(targetModel, connConfig, controller.signal).then((info) => {
                if (controller.signal.aborted || !info) return;
                const current = sessionStore.getSnapshot();
                if (
                    !current ||
                    current.id !== targetSessionId ||
                    activeTargetRef.current.model !== targetModel ||
                    activeTargetRef.current.provider.name !== targetProviderName
                ) return;
                if (info.maxOutputTokens !== undefined && info.maxOutputTokensSource !== 'catalog') {
                    setProviderMaxOutputTokens({ key: targetKey, value: info.maxOutputTokens });
                }
                if (
                    info.contextLength === undefined ||
                    getResolvedSettings(current.settings).contextWindow !== undefined
                ) return;
                if (info.contextLengthSource !== 'catalog') {
                    activeTargetRef.current.providerContextKey = `${targetSessionId}:${targetProviderName}:${targetModel}`;
                }
                if (current.contextLength !== info.contextLength) {
                    updateSession(prev => prev && prev.id === targetSessionId ? { ...prev, contextLength: info.contextLength! } : prev!);
                }
            }).catch(() => {});
        }, 0);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [session.id, provider, model, connConfig, updateSession]);

    const { load: loadAllModels, cancel: cancelAllModels } = useAllProviderModelsLoader({
        getConfig: loadConfig,
        emptyMessage: 'No models available.',
        formatError: (msg) => `Failed to fetch models: ${msg}`,
        formatRefreshError: (msg) => `Failed to refresh models: ${msg}`,
        onStart: (alreadyOpen) => {
            if (!alreadyOpen) setStatus('Fetching models...');
        },
        onApply: (patch, openedNow) => {
            setModelPicker((prev) => {
                const sameMode = prev?.mode === 'chat';
                if (!sameMode && !patch.models?.length && !openedNow) return prev;
                return {
                    mode: 'chat',
                    models: resolveAllProviderModelsPatch(sameMode ? prev.models : [], patch),
                    notice: patch.notice !== undefined ? patch.notice : (sameMode ? (prev.notice ?? null) : null),
                    isRefreshing: patch.isRefreshing,
                };
            });
            if (openedNow) setStatus('Ready');
        },
        onClosedError: (msg, isError) => {
            handleCommandResult(msg, 'command', {
                commandType: isError ? 'error' : 'warning',
                commandLabel: '/model',
            });
        },
        onFinally: () => setStatus('Ready'),
    });

    const { load: loadSystemOneModels, cancel: cancelSystemOneModels } = useAllProviderModelsLoader({
        getConfig: loadConfig,
        emptyMessage: 'No decision models found across configured providers.',
        formatError: (msg) => `Failed to fetch decision models: ${msg}`,
        formatRefreshError: (msg) => `Failed to refresh decision models: ${msg}`,
        onStart: (alreadyOpen) => {
            if (!alreadyOpen) setStatus('Fetching decision models...');
        },
        onApply: (patch, openedNow) => {
            setModelPicker((prev) => {
                const sameMode = prev?.mode === 'systemOne';
                if (!sameMode && !patch.models?.length && !openedNow) return prev;
                return {
                    mode: 'systemOne',
                    models: resolveAllProviderModelsPatch(sameMode ? prev.models : [], patch),
                    notice: patch.notice !== undefined ? patch.notice : (sameMode ? (prev.notice ?? null) : null),
                    isRefreshing: patch.isRefreshing,
                };
            });
            if (openedNow) setStatus('Ready');
        },
        onClosedError: (msg, isError) => {
            handleCommandResult(msg, 'command', {
                commandType: isError ? 'error' : 'warning',
                commandLabel: '/systemone',
            });
        },
        onFinally: () => setStatus('Ready'),
    });

    const cancelModelLoad = useCallback(() => {
        const wasChatLoading = cancelAllModels();
        const wasSystemOneLoading = cancelSystemOneModels();
        setModelPicker((prev) => (prev?.isRefreshing ? { ...prev, isRefreshing: false } : prev));
        if ((wasChatLoading || wasSystemOneLoading) && !isStreaming) setStatus('Ready');
    }, [cancelAllModels, cancelSystemOneModels, isStreaming, setStatus]);

    const handleSubmit = useCallback(async (submittedValue: string) => {
        if (isStreaming || !submittedValue.trim()) return;
        if (showCommandRef.current && shouldShowCommandPanel(submittedValue, commands)) return;
        setShowCommand(false);

        const trimmed = submittedValue.trim();
        setValue('');

        if (trimmed !== '/model' && trimmed !== '/systemone') {
            cancelModelLoad();
        }

        if (trimmed.startsWith('/')) {
            if (trimmed === '/model') {
                cancelSystemOneModels();
                await loadAllModels();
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

            if (trimmed === '/systemone') {
                cancelAllModels();
                await loadSystemOneModels({ purpose: 'decision' });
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
    }, [isStreaming, provider, model, connConfig, sendMessage, handleCommandResult, loadAllModels, cancelAllModels, loadSystemOneModels, cancelSystemOneModels, cancelModelLoad, setStatus, setIsStreaming, setShowCommand, resolvedModel.supportedEfforts, abort, onExit, exitInk]);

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
        !modelPicker && !showEffortSelector && !showProviderManager && !showSessionsManager && !showDirsManager && statsTimeframe === null && !showConfirmationModal && !showAskUserModal && !showCommand && settingsScope === null,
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
                {showProviderManager ? (
                    <ProviderManager
                        activeProvider={provider.name}
                        activeModel={model}
                        initialConfig={config}
                        onConfigChange={(newConfig) => {
                            modelSaveSeqRef.current += 1;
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
                        terminalWidth={Math.max(1, terminalWidth - 1)}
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
                        terminalWidth={Math.max(1, terminalWidth - 1)}
                    />
                ) : statsTimeframe ? (
                    <StatsView
                        activeSessionId={session.id}
                        initialTimeframe={statsTimeframe}
                        onClose={() => setStatsTimeframe(null)}
                        terminalHeight={terminalHeight}
                        terminalWidth={Math.max(1, terminalWidth - 1)}
                    />
                ) : settingsScope ? (
                    <SettingsScreen
                        scope={settingsScope}
                        initialConfig={config}
                        model={model}
                        onConfigChange={(newConfig) => {
                            setConfig(newConfig);
                        }}
                        onClose={() => setSettingsScope(null)}
                        terminalHeight={terminalHeight}
                        terminalWidth={Math.max(1, terminalWidth - 1)}
                    />
                ) : showDirsManager ? (
                    <DirsManager
                        onClose={() => setShowDirsManager(false)}
                        terminalHeight={terminalHeight}
                        terminalWidth={Math.max(1, terminalWidth - 1)}
                    />
                ) : modelPicker ? (
                    <ModelSelector
                        models={modelPicker.models}
                        activeModel={modelPicker.mode === 'systemOne' ? config.settings?.systemOne?.model : model}
                        activeProvider={modelPicker.mode === 'systemOne' ? config.settings?.systemOne?.provider : provider.name}
                        pinnedModels={modelPicker.mode === 'chat' ? config.settings?.pinnedModels : undefined}
                        recentModels={modelPicker.mode === 'chat' ? config.settings?.recentModels : undefined}
                        onTogglePin={modelPicker.mode === 'chat' ? (target) => {
                            const targetProv = target.provider || provider.name;
                            const pinSeq = ++pinSaveSeqRef.current;
                            setConfig((prev) => withToggledPinnedModel(prev, targetProv, target.name));
                            enqueueConfigWrite(
                                (disk) => withToggledPinnedModel(disk, targetProv, target.name),
                                {
                                    onSaved: (saved) => {
                                        if (pinSaveSeqRef.current !== pinSeq) return;
                                        setConfig((prev) => ({
                                            ...prev,
                                            settings: { ...(prev.settings ?? {}), pinnedModels: saved.settings?.pinnedModels },
                                        }));
                                    },
                                    onError: (error: any) => {
                                        if (pinSaveSeqRef.current === pinSeq) {
                                            void loadConfig().then((disk) => {
                                                if (pinSaveSeqRef.current !== pinSeq) return;
                                                setConfig((prev) => ({
                                                    ...prev,
                                                    settings: { ...(prev.settings ?? {}), pinnedModels: disk.settings?.pinnedModels },
                                                }));
                                            }).catch(() => {});
                                        }
                                        handleCommandResult(
                                            `Failed to save pinned model: ${error?.message || String(error)}`,
                                            'command',
                                            { commandType: 'error', commandLabel: '/model' },
                                        );
                                    },
                                },
                            );
                        } : undefined}
                        terminalHeight={terminalHeight}
                        terminalWidth={Math.max(1, terminalWidth - 1)}
                        isRefreshing={Boolean(modelPicker.isRefreshing)}
                        onRefresh={() => {
                            if (modelPicker.mode === 'systemOne') {
                                void loadSystemOneModels({ forceRefresh: true, purpose: 'decision' });
                            } else {
                                void loadAllModels({ forceRefresh: true });
                            }
                        }}
                        title={
                            modelPicker.mode === 'systemOne'
                                ? 'Select System One decision model'
                                : 'Select model'
                        }
                        subtitle={modelPicker.notice ? <Text color={COLORS.focus} wrap="truncate-end">{modelPicker.notice}</Text> : undefined}
                        onSelect={async (selected) => {
                            const pickedMode = modelPicker.mode;
                            cancelModelLoad();
                            setModelPicker(null);
                            setValue('');

                            if (pickedMode === 'systemOne') {
                                const pickedProvider = selected.provider;
                                enqueueConfigWrite(
                                    (disk) => withSystemOneProviderAndModel(disk, pickedProvider, selected.name),
                                    {
                                        onSaved: (saved) => {
                                            setConfig(saved);
                                            const label = pickedProvider ? `${pickedProvider} / ${selected.name}` : selected.name;
                                            handleCommandResult(
                                                `System One decision model set to "${label}".`,
                                                'command',
                                                { commandType: 'success', commandLabel: '/systemone' },
                                            );
                                        },
                                        onError: (error: any) => {
                                            handleCommandResult(
                                                `Failed to save System One model: ${error?.message || String(error)}`,
                                                'command',
                                                { commandType: 'error', commandLabel: '/systemone' },
                                            );
                                        },
                                    },
                                );
                                return;
                            }

                            const prevEffort = activeEffort;
                            const targetProviderName = selected.provider || provider.name;
                            const providerChanged = targetProviderName !== provider.name;

                            let nextProvider = provider;
                            if (providerChanged) {
                                try {
                                    nextProvider = getProvider(targetProviderName);
                                } catch (error: any) {
                                    handleCommandResult(
                                        `Failed to switch provider "${targetProviderName}": ${error?.message || String(error)}`,
                                        'command',
                                        { commandType: 'error', commandLabel: '/model' },
                                    );
                                    return;
                                }
                            }

                            const nextConnConfig = config.providers?.[targetProviderName] ?? (providerChanged ? undefined : connConfig);
                            if (providerChanged) {
                                setProvider(nextProvider);
                                setConnConfig(nextConnConfig);
                            }
                            setModel(selected.name);
                            setConfig((prev) => withActiveModelConfig(prev, targetProviderName, selected.name));
                            revalidateEffortForModel(selected.name);

                            const nextModel = resolveModel(selected.name ?? '');
                            const keptEffort = prevEffort !== undefined && nextModel.supportedEfforts.includes(prevEffort);
                            const effortNote = !nextModel.supportedEfforts.length
                                ? ''
                                : keptEffort
                                    ? ` Reasoning effort kept at "${prevEffort}".`
                                    : prevEffort !== undefined
                                        ? ` Reasoning effort reset to "${nextModel.defaultEffort}" (previous level "${prevEffort}" is not supported by this model).`
                                        : ` Reasoning effort set to "${nextModel.defaultEffort}".`;

                            const modelLabel = providerChanged
                                ? `${nextProvider.displayName || targetProviderName} / ${selected.name}`
                                : selected.name;

                            updateSession(prev => {
                                const hasOverride = getResolvedSettings(prev?.settings).contextWindow !== undefined;
                                return {
                                    ...prev!,
                                    contextLength: !hasOverride && nextModel.contextLength !== undefined
                                        ? nextModel.contextLength
                                        : prev!.contextLength,
                                    messages: [...prev!.messages, { role: 'command', content: `Active model set to "${modelLabel}".${effortNote}`, metadata: { time: new Date().toISOString(), commandType: 'success', commandLabel: '/model' } }]
                                };
                            });

                            const saveSeq = ++modelSaveSeqRef.current;
                            enqueueConfigWrite(
                                (disk) => withActiveModelConfig(disk, targetProviderName, selected.name),
                                {
                                    seq: saveSeq,
                                    onSaved: (saved) => {
                                        setConfig(saved);
                                        const diskConnConfig = saved.providers?.[targetProviderName];
                                        if (diskConnConfig !== undefined) {
                                            setConnConfig((prev) =>
                                                JSON.stringify(prev) === JSON.stringify(diskConnConfig) ? prev : diskConnConfig,
                                            );
                                        }
                                    },
                                    onError: (error: any) => handleCommandResult(
                                        `Failed to save model selection: ${error?.message || String(error)}`,
                                        'command',
                                        { commandType: 'error', commandLabel: '/model' },
                                    ),
                                },
                            );
                        }}
                        onCancel={() => {
                            cancelModelLoad();
                            setModelPicker(null);
                            setValue('');
                        }}
                    />
                ) : showEffortSelector ? (
                    <EffortSelector
                        options={resolvedModel.supportedEfforts}
                        currentEffort={activeEffort}
                        terminalHeight={terminalHeight}
                        terminalWidth={Math.max(1, terminalWidth - 1)}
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
