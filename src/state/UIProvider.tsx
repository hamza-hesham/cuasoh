import React, { createContext, useCallback, useContext, useState, useRef, type ReactNode } from 'react';
import type { ToolPreview } from '../tools/utils/getToolPreview.js';
import type { ConfirmationCallback, GuardVerdict } from '../tools/types.js';
import type {
    ShellApprovalChoice,
    ShellApprovalRule,
} from '../tools/guards/shell-classifier/types.js';

export interface AppStatus {
    isStreaming: boolean;
    status: string;
    streamStartTime?: number | null;
}

export interface PendingConfirmation {
    toolName: string;
    args: Record<string, any>;
    preview: ToolPreview;
    reason?: string | undefined;
    targetDir?: string | undefined;
    approvalChoice?: ShellApprovalChoice | undefined;
    approvalRules?: ShellApprovalRule[] | undefined;
    category?: string | undefined;
}

interface QueuedConfirmation {
    confirmation: PendingConfirmation;
    resolve: (approved: boolean) => void;
    cleanup?: (() => void) | undefined;
}

interface UIContextValue extends AppStatus {
    streamStartTime: number | null;
    activeView: "chat" | "tasks" | "subagents" | "shell";
    setActiveView: React.Dispatch<React.SetStateAction<"chat" | "tasks" | "subagents" | "shell">>;
    setStatus: (status: string) => void;
    setIsStreaming: (isStreaming: boolean | ((prev: boolean) => boolean)) => void;
    isToolDetailsExpanded: boolean;
    setIsToolDetailsExpanded: React.Dispatch<React.SetStateAction<boolean>>;
    pendingConfirmation: PendingConfirmation | null;
    requestToolConfirmation: ConfirmationCallback;
    resolveConfirmation: (approved: boolean) => void;

}

const UIContext = createContext<UIContextValue | undefined>(undefined);

export let setGlobalStatus: (status: string) => void = () => {};
export let setGlobalIsStreaming: (is: boolean) => void = () => {};
export let globalRequestToolConfirmation: ConfirmationCallback | undefined = undefined;

/**
 * Transient hint shown in the status bar, e.g. "Press Ctrl+C again to exit".
 *
 * Lives outside the React context because the Ctrl+C guard is rendered as a
 * sibling of the provider tree and still needs to reach the status bar.
 */
type HintListener = () => void;
let exitHint: string | null = null;
const hintListeners = new Set<HintListener>();

export const exitHintStore = {
    getSnapshot: () => exitHint,
    subscribe: (listener: HintListener) => {
        hintListeners.add(listener);
        return () => hintListeners.delete(listener);
    },
    set: (hint: string | null) => {
        if (exitHint === hint) return;
        exitHint = hint;
        hintListeners.forEach(l => l());
    },
};

export function UIProvider({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState('Ready');
    const [streamingState, setStreamingState] = useState<{ isStreaming: boolean; streamStartTime: number | null }>({
        isStreaming: false,
        streamStartTime: null,
    });
    const isStreaming = streamingState.isStreaming;
    const streamStartTime = streamingState.streamStartTime;

    const [activeView, setActiveView] = useState<"chat" | "tasks" | "subagents" | "shell">('chat');
    const [isToolDetailsExpanded, setIsToolDetailsExpanded] = useState(false);
    const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);

    const handleSetIsStreaming = React.useCallback((next: boolean | ((prev: boolean) => boolean)) => {
        setStreamingState(prev => {
            const nextVal = typeof next === 'function' ? next(prev.isStreaming) : next;
            if (nextVal === prev.isStreaming) return prev;
            return {
                isStreaming: nextVal,
                streamStartTime: nextVal ? Date.now() : null,
            };
        });
    }, []);

    // FIFO queue of pending confirmation requests so overlapping requests never overwrite each other
    const queueRef = useRef<QueuedConfirmation[]>([]);

    const requestToolConfirmation = useCallback<ConfirmationCallback>((
        toolName: string,
        args: Record<string, any>,
        preview: ToolPreview,
        verdict?: Extract<GuardVerdict, { action: "confirm" }>,
        signal?: AbortSignal
    ): Promise<boolean> => {
        if (signal?.aborted) {
            return Promise.resolve(false);
        }

        return new Promise<boolean>((resolve) => {
            const confirmation: PendingConfirmation = {
                toolName,
                args,
                preview,
                reason: verdict?.reason,
                targetDir: verdict?.targetDir,
                approvalChoice: verdict?.approvalChoice,
                approvalRules: verdict?.approvalRules,
                category: verdict?.category,
            };

            const entry: QueuedConfirmation = {
                confirmation,
                resolve,
            };

            if (signal) {
                if (signal.aborted) {
                    resolve(false);
                    return;
                }

                const onAbort = () => {
                    const index = queueRef.current.indexOf(entry);
                    if (index === -1) return;
                    queueRef.current.splice(index, 1);
                    if (index === 0) {
                        setPendingConfirmation(queueRef.current[0]?.confirmation ?? null);
                    }
                    entry.resolve(false);
                };

                signal.addEventListener('abort', onAbort, { once: true });
                entry.cleanup = () => {
                    signal.removeEventListener('abort', onAbort);
                };
            }

            const wasEmpty = queueRef.current.length === 0;
            queueRef.current.push(entry);

            if (wasEmpty) {
                setPendingConfirmation(confirmation);
            }
        });
    }, []);

    React.useEffect(() => {
        setGlobalStatus = setStatus;
        setGlobalIsStreaming = handleSetIsStreaming;
        globalRequestToolConfirmation = requestToolConfirmation;
        return () => {
            if (globalRequestToolConfirmation === requestToolConfirmation) {
                globalRequestToolConfirmation = undefined;
            }
            while (queueRef.current.length > 0) {
                const pending = queueRef.current.shift();
                if (pending) {
                    pending.cleanup?.();
                    pending.resolve(false);
                }
            }
        };
    }, [requestToolConfirmation, handleSetIsStreaming]);

    const resolveConfirmation = useCallback((approved: boolean) => {
        const current = queueRef.current.shift();
        if (!current) {
            setPendingConfirmation(null);
            return;
        }

        current.cleanup?.();
        const next = queueRef.current[0];
        setPendingConfirmation(next ? next.confirmation : null);
        current.resolve(approved);
    }, []);

    return (
        <UIContext.Provider
            value={{
                activeView,
                setActiveView,
                status,
                isStreaming,
                streamStartTime,
                setStatus,
                setIsStreaming: handleSetIsStreaming,
                isToolDetailsExpanded,
                setIsToolDetailsExpanded,
                pendingConfirmation,
                requestToolConfirmation,
                resolveConfirmation,

            }}
        >
            {children}
        </UIContext.Provider>
    );
}

export function useUI() {
    const context = useContext(UIContext);
    if (!context) {
        throw new Error("useUI must be used within a UIProvider");
    }
    return context;
}