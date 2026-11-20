import React, { useRef, useCallback } from 'react';
import { useInput } from 'ink';
import type { ScrollViewRef } from 'ink-scroll-view';
import { sessionStore } from '../state/SessionProvider.js';
import { getResolvedSettings } from '../helpers/settings.js';
import { useUI } from '../state/UIProvider.js';
import { otherMode } from '../agents/modes.js';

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
        // Ctrl+Y: toggle auto-accept (independent of mode)
        if (key.ctrl && input === 'y') {
            const prev = sessionStore.getSnapshot();
            if (!prev) return;
            const auto = getResolvedSettings(prev.settings).autoAcceptEdits;
            sessionStore.updateSession(p => ({
                ...p!,
                settings: { ...p!.settings, autoAcceptEdits: !auto },
            }));
            return;
        }
        // Ctrl+B: toggle skip permissions setting
        if (key.ctrl && input === 'b') {
            const prev = sessionStore.getSnapshot();
            if (!prev) return;
            const nextSkip = !getResolvedSettings(prev.settings).skipPermissions;
            sessionStore.updateSession(p => ({
                ...p!,
                settings: {
                    ...p!.settings,
                    skipPermissions: nextSkip,
                },
            }));
            return;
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
            // Tab: toggle plan ↔ build mode
            sessionStore.updateSession(prev => ({ ...prev!, agentMode: otherMode(prev!.agentMode) }));
            return;
        }
    }, [isActive, abort, isRunning, setIsToolDetailsExpanded, scrollRef, activeView, onCycleEffort]);

    useInput(handleInput);
}
