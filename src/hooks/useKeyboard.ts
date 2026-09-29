import React, { useRef, useCallback } from 'react';
import { useInput } from 'ink';
import type { ScrollViewRef } from 'ink-scroll-view';
import { sessionStore } from '../state/SessionProvider.js';
import { useUI } from '../state/UIProvider.js';

export const keyboardState = { lastCtrlOTime: 0, lastCtrlTTime: 0, lastCtrlATime: 0, lastCtrlSTime: 0 };

export function useKeyboard(
    scrollRef: React.RefObject<ScrollViewRef>,
    isActive: boolean = true,
    abort: any,
    isRunning: boolean,
    onCycleEffort?: () => void
) {
    const { setIsToolDetailsExpanded, setActiveView, activeView } = useUI();

    const handleInput = useCallback((input: string, key: any) => {
        if (!isActive) return;
        if (key.escape) {
            if (activeView !== 'chat') {
                setActiveView('chat');
                return;
            }
            abort();
        }
        if (key.ctrl && input === 't') {
            keyboardState.lastCtrlTTime = Date.now();
            setActiveView(prev => prev === 'tasks' ? 'chat' : 'tasks');
            return;
        }
        if (key.ctrl && input === 'a') {
            keyboardState.lastCtrlATime = Date.now();
            setActiveView(prev => prev === 'subagents' ? 'chat' : 'subagents');
            return;
        }
        if (key.ctrl && input === 's') {
            keyboardState.lastCtrlSTime = Date.now();
            setActiveView(prev => prev === 'shell' ? 'chat' : 'shell');
            return;
        }
        if (key.ctrl && input === 'o') {
            keyboardState.lastCtrlOTime = Date.now();
            setIsToolDetailsExpanded(prev => !prev);
        }
        if (key.upArrow || key.pageUp) {
            scrollRef.current?.scrollBy(-1);
        }
        if (key.downArrow || key.pageDown) {
            scrollRef.current?.scrollBy(1);
        }
        if (key.tab) {
            if (isRunning) return;
            if (key.shift) {
                onCycleEffort?.();
                return;
            }
            sessionStore.updateSession(prev => {
                const newMode = prev!.agentMode === "plan" ? "build" : "plan";
                return {
                    ...prev!,
                    agentMode: newMode,
                    messages: [
                        ...prev!.messages,
                        {
                            role: "tool",
                            content: `Agent mode changed to ${newMode}`,
                            metadata: { time: new Date().toISOString() }
                        } as any
                    ]
                };
            });
        }
    }, [isActive, abort, isRunning, setIsToolDetailsExpanded, scrollRef, activeView, onCycleEffort]);

    useInput(handleInput);
}
