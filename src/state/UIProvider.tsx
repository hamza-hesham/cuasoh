import React, { createContext, useContext, useState, useRef, type ReactNode } from 'react';
import type { ChatMessage } from '../providers/types.js';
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

export interface SubAgentState {
    isRunning: boolean;
    type: string;
    messages: ChatMessage;
    startTime?: number;
    currentTool?: string | null;
}

interface UIContextValue extends AppStatus {
    activeView: "chat" | "tasks" | "subagents";
    setActiveView: React.Dispatch<React.SetStateAction<"chat" | "tasks" | "subagents">>;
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
    subAgent: SubAgentState | null;
    setSubAgent: (state: SubAgentState) => void;
}

const UIContext = createContext<UIContextValue | undefined>(undefined);

export function UIProvider({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState('Ready');
    const [isStreaming, setIsStreaming] = useState(false);
    const [activeView, setActiveView] = useState<"chat" | "tasks" | "subagents">('chat');
    const [isToolDetailsExpanded, setIsToolDetailsExpanded] = useState(false);
    const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
    const [subAgent, setSubAgent] = useState<SubAgentState | null>(null)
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
                subAgent,
                setSubAgent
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