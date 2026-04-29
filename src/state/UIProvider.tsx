import React, { createContext, useContext, useState, type ReactNode } from 'react';

export interface AppStatus {
    isStreaming: boolean;
    status: string;
}

interface UIContextValue extends AppStatus {
    setStatus: (status: string) => void;
    setIsStreaming: (isStreaming: boolean) => void;
}

const UIContext = createContext<UIContextValue | undefined>(undefined);

export function UIProvider({ children }: { children: ReactNode }) {
    const [status, setStatus] = useState('Ready');
    const [isStreaming, setIsStreaming] = useState(false);

    return (
        <UIContext.Provider value={{ status, isStreaming, setStatus, setIsStreaming }}>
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
