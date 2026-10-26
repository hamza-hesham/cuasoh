import React, { createContext, useContext, useState, useRef, type ReactNode } from 'react';
import type { ToolPreview } from '../tools/utils/getToolPreview.js';

export interface AppStatus {
    isStreaming: boolean;
    status: string;
}

export interface PendingConfirmation {
    toolName: string;
    args: Record<string, string>;
    preview: ToolPreview;
}



interface UIContextValue extends AppStatus {
    activeView: "chat" | "tasks" | "subagents" | "shell";
    setActiveView: React.Dispatch<React.SetStateAction<"chat" | "tasks" | "subagents" | "shell">>;
    setStatus: (status: string) => void;
    setIsStreaming: (isStreaming: boolean) => void;
    isToolDetailsExpanded: boolean;
    setIsToolDetailsExpanded: React.Dispatch<React.SetStateAction<boolean>>;
    pendingConfirmation: PendingConfirmation | null;
    requestToolConfirmation: (
        toolName: string,
        args: Record<string, string>,
        preview: ToolPreview
    ) => Promise<boolean>;
    resolveConfirmation: (approved: boolean) => void;

}

const UIContext = createContext<UIContextValue | undefined>(undefined);

export let setGlobalStatus: (status: string) => void = () => {};
export let setGlobalIsStreaming: (is: boolean) => void = () => {};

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
    const [isStreaming, setIsStreaming] = useState(false);
    const [activeView, setActiveView] = useState<"chat" | "tasks" | "subagents" | "shell">('chat');
    const [isToolDetailsExpanded, setIsToolDetailsExpanded] = useState(false);
    const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);

    React.useEffect(() => {
        setGlobalStatus = setStatus;
        setGlobalIsStreaming = setIsStreaming;
    }, []);

    // Ref to store the resolve function from the Promise
    const resolveRef = useRef<((approved: boolean) => void) | null>(null);

    const requestToolConfirmation = (
        toolName: string,
        args: Record<string, string>,
        preview: ToolPreview
    ): Promise<boolean> => {
        return new Promise((resolve) => {
            // Store resolve function so we can call it later
            resolveRef.current = resolve;

            // Update React state to show modal
            setPendingConfirmation({
                toolName,
                args,
                preview,
            });
        });
    };

    const resolveConfirmation = (approved: boolean) => {
        setPendingConfirmation(null);

        // Unblock the Promise in requestToolConfirmation
        if (resolveRef.current) {
            resolveRef.current(approved);
            resolveRef.current = null;
        }
    };

    return (
        <UIContext.Provider
            value={{
                activeView,
                setActiveView,
                status,
                isStreaming,
                setStatus,
                setIsStreaming,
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