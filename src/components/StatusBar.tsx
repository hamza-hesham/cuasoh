import { Box, Text } from "ink";
import { useUI, exitHintStore } from "../state/UIProvider.js";
import { useSession } from "../state/SessionProvider.js";
import { useEffect, useState, useSyncExternalStore } from "react";
import { CroissantStatus, resolveCroissantMode } from "./ui/CroissantStatus.js";
import { useSubAgents } from "../hooks/useSubAgents.js";
import { useShellTasks } from "../hooks/useShellTasks.js";
import { COLORS, formatBrandedStatus } from "../constants/theme.js";

export function formatDuration(totalSeconds: number): string {
    if (totalSeconds < 0 || isNaN(totalSeconds)) return '0s';
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) {
        return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
    }
    if (minutes > 0) {
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }
    return `${seconds}s`;
}

let lastKnownStreamStartTime: number | null = null;

export function resetStatusBarTimer() {
    lastKnownStreamStartTime = null;
}

export default function StatusBar() {
    const { isStreaming, status, streamStartTime } = useUI();
    const exitHint = useSyncExternalStore(exitHintStore.subscribe, exitHintStore.getSnapshot, exitHintStore.getSnapshot);
    const agents = useSubAgents();
    const shellTasks = useShellTasks();
    const { session } = useSession();
    if (isStreaming) {
        if (streamStartTime) {
            lastKnownStreamStartTime = streamStartTime;
        } else if (!lastKnownStreamStartTime) {
            lastKnownStreamStartTime = Date.now();
        }
    } else {
        lastKnownStreamStartTime = null;
    }

    const effectiveStartTime = streamStartTime ?? lastKnownStreamStartTime;

    const [duration, setDuration] = useState<number>(() => {
        if (isStreaming && effectiveStartTime) {
            return Math.max(0, Math.floor((Date.now() - effectiveStartTime) / 1000));
        }
        return 0;
    });
    const [phraseIndex, setPhraseIndex] = useState<number>(0);

    const activeTasksCount = session.tasks ? session.tasks.filter(t => t.status === "in-progress").length : 0;
    const activeSubAgentsCount = agents.filter(a => a.status === 'running').length;
    const activeShellTasksCount = shellTasks.filter(t => t.status === 'running').length;

    const activeCounters: string[] = [];
    if (activeTasksCount > 0) activeCounters.push(`Tasks: ${activeTasksCount} (Ctrl+T)`);
    if (activeShellTasksCount > 0) activeCounters.push(`Shell: ${activeShellTasksCount} (Ctrl+S)`);
    if (activeSubAgentsCount > 0) activeCounters.push(`Sub-Agents: ${activeSubAgentsCount} (Ctrl+A)`);

    useEffect(() => {
        if (!isStreaming || !effectiveStartTime) {
            setDuration(0);
            setPhraseIndex(0);
            return;
        }

        const updateDuration = () => {
            const elapsed = Math.max(0, Math.floor((Date.now() - effectiveStartTime) / 1000));
            setDuration(elapsed);
        };

        updateDuration();
        setPhraseIndex(0);

        const durationId = setInterval(updateDuration, 1000);
        const phraseId = setInterval(() => {
            setPhraseIndex((prev) => prev + 1);
        }, 3500);

        return () => {
            clearInterval(durationId);
            clearInterval(phraseId);
        };
    }, [isStreaming, effectiveStartTime]);

    const branded = formatBrandedStatus(status, phraseIndex);
    const displayStatus = exitHint ?? branded.label;
    const displayDuration = isStreaming && effectiveStartTime
        ? Math.max(duration, Math.floor((Date.now() - effectiveStartTime) / 1000))
        : duration;

    const { mode: croissantMode, animated: isCroissantAnimated } = resolveCroissantMode(branded.kind, isStreaming);

    const statusTextColor = exitHint
        ? COLORS.focus
        : branded.kind === 'aborted'
            ? COLORS.danger
            : branded.kind === 'retry'
                ? COLORS.focus
                : isStreaming
                    ? undefined
                    : COLORS.muted;
    const isProminentStatus = !exitHint && (branded.kind === 'aborted' || branded.kind === 'retry');

    return (
        <Box width="100%" flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <Box paddingX={1} gap={1}>
                <CroissantStatus mode={croissantMode} animated={isCroissantAnimated} />
                <Text {...(statusTextColor ? { color: statusTextColor } : {})} bold={isProminentStatus}>{displayStatus}</Text>
                {isStreaming && (
                    <>
                        <Text color={COLORS.muted}>
                            {formatDuration(displayDuration)}
                        </Text>
                        <Text color={COLORS.muted}>
                            Press Esc to Interrupt.
                        </Text>
                    </>
                )}
            </Box>
            {activeCounters.length > 0 && (
                <Box paddingX={1}>
                    <Text color={COLORS.muted}>
                        {activeCounters.join(' | ')}
                    </Text>
                </Box>
            )}
        </Box>
    );
}
