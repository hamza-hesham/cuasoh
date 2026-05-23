import { useRef } from 'react';
import { useInput } from 'ink';
import type { ScrollViewRef } from 'ink-scroll-view';
import { sessionStore } from '../state/SessionProvider.js';

export function useKeyboard(scrollRef: React.RefObject<ScrollViewRef>, isActive: boolean = true, abort: any, isRunning: boolean) {

    useInput((_input, key) => {
        if (!isActive) return;
        if (key.escape) {
            abort();
        }
        if (key.upArrow || key.pageUp) {
            scrollRef.current?.scrollBy(-1);
        }
        if (key.downArrow || key.pageDown) {
            scrollRef.current?.scrollBy(1);
        }
        if (key.tab) {
            if (isRunning) return;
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
    });
}
