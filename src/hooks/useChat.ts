import { useState, useCallback, useRef } from 'react';
import type { ChatMessage, ProviderConnectionConfig, ReasoningEffortLevel, TokenUsage } from '../providers/types.js';
import type { AIProvider } from '../providers/types.js';
import { toolRegistry } from '../tools/registry.js';
import { useUI } from '../state/UIProvider.js';
import { sessionStore } from '../state/SessionProvider.js';
import { runAgentLoop } from '../core/agentLoop.js';
import { buildModeContext, DEFAULT_AGENT_MODE, type AgentMode } from '../core/modes.js';
import { buildEffectiveMessages, isCompactingSession } from '../core/compaction.js';
import { generateSessionTitle, shouldGenerateTitle } from '../core/titleAgent.js';
import { getSessionPath, loadSession, saveSession } from '../state/sessions.js';
import { getResolvedSettings } from '../helpers/settings.js';

interface RunningTool {
    toolName: string;
    callId?: string;
}

export interface UsageReport {
    usage: TokenUsage;
    durationMs?: number | undefined;
    ttftMs?: number | undefined;
    stopReason?: string | undefined;
    model?: string | undefined;
    provider?: string | undefined;
}

interface UseChatOptions {
    provider: AIProvider;
    providerConfig?: ProviderConnectionConfig;
    model: string;
    messages: ChatMessage[];
    onMessagesChange: (messages: ChatMessage[]) => void;
    agentMode?: AgentMode;
    thinking?: boolean;
    reasoningEffort?: ReasoningEffortLevel | undefined;
    onTokenUsage?: (report: UsageReport) => void;
}

export function useChat({ provider, providerConfig, model, messages, onMessagesChange, agentMode, thinking, reasoningEffort, onTokenUsage }: UseChatOptions) {
    const { isStreaming, status, setStatus, setIsStreaming, requestToolConfirmation, requestUserInput } = useUI();
    const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
    const [runningTool, setRunningTool] = useState<RunningTool | null>(null);
    const abortControllerRef = useRef<AbortController | null>(null)
    const abort = useCallback(() => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
            setStatus('Aborted');
            setIsStreaming(false);
            setStreamingMessage(null);
            setRunningTool(null);
        }
    }, [])

    const sendMessage = useCallback(async (content: string) => {
        if (isStreaming || !content.trim() || isCompactingSession()) return;

        setIsStreaming(true);
        setStatus('Loading...');

        const trimmedContent = content.trim();
        const sessionSnapshot = sessionStore.getSnapshot();
        const originSessionId = sessionSnapshot?.id;

        const controller = new AbortController();
        abortControllerRef.current = controller;

        const isCurrentTurn = () =>
            !controller.signal.aborted &&
            abortControllerRef.current === controller &&
            (!originSessionId || sessionStore.getSnapshot()?.id === originSessionId);

        const updateTurnMessages = (nextMessages: ChatMessage[]) => {
            if (!isCurrentTurn()) return;
            onMessagesChange(nextMessages);
        };

        if (shouldGenerateTitle(sessionSnapshot)) {
            const targetSessionId = sessionSnapshot!.id;
            generateSessionTitle({
                provider,
                providerConfig,
                model,
                userText: trimmedContent,
                signal: controller.signal,
                sessionId: targetSessionId,
                ...(sessionSnapshot?.rootPath ? { projectPath: sessionSnapshot.rootPath } : {}),
            }).then(title => {
                if (!title) return;
                if (sessionStore.getSnapshot()?.id === targetSessionId) {
                    sessionStore.updateSession(prev => {
                        if (!prev || prev.id !== targetSessionId || prev.title) return prev!;
                        return {
                            ...prev,
                            title,
                            updatedAt: new Date().toISOString(),
                        };
                    });
                } else {
                    const sessionFile = getSessionPath(targetSessionId);
                    loadSession(sessionFile).then(s => {
                        if (s && !s.title) {
                            saveSession({ ...s, title, updatedAt: new Date().toISOString() }, sessionFile, { immediate: true });
                        }
                    }).catch(() => {});
                }
            }).catch(() => {});
        }

        // Read the mode live (not from the render closure) so a Tab press is always reflected.
        const liveMode: AgentMode = sessionSnapshot?.agentMode ?? agentMode ?? DEFAULT_AGENT_MODE;
        // Decide against what the model will actually see, so instructions lost to compaction are re-sent.
        const visibleHistory = buildEffectiveMessages(messages, sessionSnapshot?.flags ?? []);
        const userMessage: ChatMessage = {
            role: 'user',
            content: trimmedContent,
            metadata: { time: new Date().toISOString(), modeContext: buildModeContext(liveMode, visibleHistory) }
        };
        const newHistory = [...messages, userMessage];
        onMessagesChange([...newHistory]);

        try {
            const tools = toolRegistry.getDefinitions();
            const sessionSnapshot = sessionStore.getSnapshot();
            const resolvedSettings = getResolvedSettings(sessionSnapshot?.settings);
            const generator = runAgentLoop({
                provider,
                providerConfig,
                model,
                messages: newHistory,
                flags: sessionSnapshot?.flags,
                lastUsageTokens: sessionSnapshot?.lastPromptTokens,
                contextLength: sessionSnapshot?.contextLength,
                compactionStrategy: resolvedSettings.compactionStrategy,
                compactionThreshold: resolvedSettings.compactionThreshold,
                compactionBudget: resolvedSettings.compactionBudget,
                autoCompact: resolvedSettings.autoCompact,
                contextWindow: resolvedSettings.contextWindow,
                tools,
                signal: controller.signal,
                agentMode: liveMode,
                thinking,
                reasoningEffort,
                dispatchContext: { agentId: 'main', agentRole: 'main', sessionId: sessionSnapshot?.id },
                requestToolConfirmation,
                requestUserInput,
                onStatus: (nextStatus) => {
                    if (isCurrentTurn()) setStatus(nextStatus);
                },
            });

            let lastUpdateTime = Date.now();

            for await (const event of generator) {
                if (!isCurrentTurn()) break;

                switch (event.type) {
                    case 'chunk': {
                        const now = Date.now();
                        if (now - lastUpdateTime > 100) {
                            setStreamingMessage(event.message);
                            lastUpdateTime = now;
                        }
                        break;
                    }
                    case 'usage':
                        if (onTokenUsage && isCurrentTurn()) {
                            onTokenUsage({
                                usage: event.usage,
                                durationMs: event.durationMs,
                                ttftMs: event.ttftMs,
                                stopReason: event.stopReason,
                                model: event.model,
                                provider: event.provider,
                            });
                        }
                        break;
                    case 'history_update':
                        setStreamingMessage(null);
                        updateTurnMessages(event.messages);
                        break;
                    case 'loading':
                        setStatus('Loading...');
                        break;
                    case 'thinking':
                        setStatus('Thinking...');
                        break;
                    case 'generating':
                        setStatus('Generating...');
                        break;
                    case 'tool_start':
                        setStatus(event.toolName === 'ask_user' ? 'Waiting for your answer...' : `Running: ${event.toolName}`);
                        setRunningTool({
                            toolName: event.toolName,
                            ...(event.toolCallId ? { callId: event.toolCallId } : {}),
                        });
                        break;
                    case 'tool_complete':
                        setRunningTool(null);
                        setStatus('Loading...');
                        break;
                    case 'retry':
                        setStreamingMessage(null);
                        setStatus(`Retrying (${event.attempt}/${event.maxRetries})...`);
                        break;
                    case 'done':
                        setStreamingMessage(null);
                        updateTurnMessages(event.messages);
                        setRunningTool(null);
                        break;
                    case 'error':
                        setStreamingMessage(null);
                        updateTurnMessages(event.messages);
                        setRunningTool(null);
                        break;
                    case 'flag':
                        sessionStore.updateSession((prev) => {
                            if (!prev) return prev!;
                            if (originSessionId && prev.id !== originSessionId) return prev;
                            const existing = prev.flags || [];
                            const isDuplicate = existing.some(f =>
                                (f.subtype === event.flag.subtype &&
                                 f.messageIndex === event.flag.messageIndex &&
                                 f.timestamp === event.flag.timestamp) ||
                                (f.subtype === 'compaction' &&
                                 event.flag.subtype === 'compaction' &&
                                 f.messageIndex === event.flag.messageIndex)
                            );
                            if (isDuplicate) return prev;
                            return {
                                ...prev,
                                flags: [...existing, event.flag],
                                ...(event.flag.subtype === 'compaction' && event.flag.tokens != null
                                    ? { lastPromptTokens: event.flag.tokens }
                                    : {}),
                                updatedAt: new Date().toISOString()
                            };
                        });
                        break;
                }
            }
        } catch (error: any) {
            console.error("useChat sendMessage error:", error);
            if (error.name !== "AbortError" && isCurrentTurn()) {
                const errorMessage: ChatMessage = {
                    role: 'command',
                    content: `Error: ${error.message}`,
                    metadata: { time: new Date().toISOString(), commandType: 'error' }
                };
                const latestMessages = sessionStore.getSnapshot()?.messages || newHistory;
                const updated = [...latestMessages, errorMessage];
                updateTurnMessages(updated);
            }
        } finally {
            if (abortControllerRef.current === controller) {
                setStreamingMessage(null);
                setIsStreaming(false);
                setStatus("Ready");
                setRunningTool(null);
                abortControllerRef.current = null;
            }
        }

    }, [isStreaming, messages, provider, model, providerConfig, agentMode, thinking, reasoningEffort, onTokenUsage, onMessagesChange, setIsStreaming, setStatus, requestToolConfirmation, requestUserInput]);

    const handleCommandResult = useCallback((
        content: string,
        role: "system" | "user" | "assistant" | "tool" | "command" = 'command',
        extraMetadata?: { commandType?: "info" | "success" | "warning" | "error"; commandLabel?: string }
    ) => {
        const msg: ChatMessage = {
            role,
            content,
            metadata: { time: new Date().toISOString(), ...extraMetadata }
        };
        const latestMessages = sessionStore.getSnapshot()?.messages || messages;
        const updated = [...latestMessages, msg];
        onMessagesChange(updated);
    }, [messages, onMessagesChange]);

    return { isStreaming, status, messages, streamingMessage, runningTool, abort, sendMessage, handleCommandResult };
}