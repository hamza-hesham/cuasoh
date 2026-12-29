import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useResolvedSettings } from '../hooks/useSettings.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';

import { getModeColor } from './ui/modeColors.js';
import { formatCost } from '../helpers/pricing.js';
import { COLORS } from '../constants/theme.js';
import path from 'path';
import os from 'os';

interface StatusBarProps {
    model: string;
    provider: string;
    effort?: string | undefined;
    terminalWidth?: number | undefined;
}

export function formatTokenCount(count: number): string {
    if (!count || isNaN(count)) return '0';
    if (count >= 1_000_000) {
        const val = (count / 1_000_000).toFixed(1);
        return `${val.endsWith('.0') ? val.slice(0, -2) : val}M`;
    }
    if (count >= 1_000) {
        const val = (count / 1_000).toFixed(1);
        return `${val.endsWith('.0') ? val.slice(0, -2) : val}k`;
    }
    return `${count}`;
}

export function formatCwd(dir: string): string {
    const home = os.homedir();
    if (dir.startsWith(home)) {
        const relative = path.relative(home, dir);
        return relative ? `~/${relative}` : '~';
    }
    return path.basename(dir) || dir;
}

export function getEffortColor(effort: string): string {
    const normalized = effort.trim().toLowerCase();
    switch (normalized) {
        case 'none':
        case 'off':
        case '0':
            return COLORS.muted;
        case 'minimal':
        case 'min':
        case 'low':
            return COLORS.focus;
        case 'medium':
        case 'med':
            return COLORS.plan;
        case 'high':
            return COLORS.build;
        case 'xhigh':
        case 'extra-high':
        case 'extra_high':
        case 'very-high':
        case 'very_high':
            return COLORS.danger;
        case 'max':
        case 'maximum':
            return COLORS.meta;
        default: {
            const num = Number(normalized);
            if (!isNaN(num)) {
                if (num === 0) return COLORS.muted;
                if (num <= 2000) return COLORS.focus;
                if (num <= 8000) return COLORS.plan;
                if (num <= 32000) return COLORS.build;
                if (num <= 64000) return COLORS.danger;
                return COLORS.meta;
            }
            return COLORS.meta;
        }
    }
}

export function Footer({ model, provider, effort, terminalWidth }: StatusBarProps) {
    const { session } = useSession();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;

    const costUsd = session.costUsd || 0;
    const costDisplay = costUsd > 0 ? formatCost(costUsd, { compact: true }) : null;

    const ctxPercent = session.contextLength > 0
        ? (session.lastPromptTokens / session.contextLength * 100).toFixed(1)
        : '0.0';

    // Settings indicators: "auto" and "skip-permissions"
    const resolvedSettings = useResolvedSettings();
    const isAuto = resolvedSettings.autoAcceptEdits;
    const isSkip = resolvedSettings.skipPermissions;

    const leftMeta = `${session.agentMode}${isSkip ? ' · skip-permissions' : isAuto ? ' · auto' : ''}`;
    const leftTextLength = leftMeta.length + 2; // paddingX=1

    const baseCtxText = `${ctxPercent}% ctx`;
    const metricsLength =
        baseCtxText.length +
        (costDisplay ? ` · ${costDisplay}`.length : 0);
    const modelTextLength =
        `${provider} · ${model}`.length +
        (effort ? ` · ${effort}`.length : 0);
    const rightTextLength = metricsLength + ' · '.length + modelTextLength + 2; // paddingX=1

    const isDoubleLine = leftTextLength + rightTextLength + 2 > effectiveWidth;

    const leftModeContent = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color={COLORS.muted}> · auto</Text>}
            {isSkip && <Text color={COLORS.build} bold> · skip-permissions</Text>}
        </Text>
    );

    const renderMetricsContent = (includeCost: boolean) => (
        <>
            <Text color={COLORS.muted}>{baseCtxText}</Text>
            {includeCost && costDisplay && (
                <>
                    <Text color={COLORS.muted}> · </Text>
                    <Text color={COLORS.meta}>{costDisplay}</Text>
                </>
            )}
        </>
    );

    const modelMetricsContent = (
        <>
            <Text color={COLORS.muted}>{provider} · </Text>
            <Text>{model}</Text>
            {effort && (
                <Text color={COLORS.muted}> · <Text color={getEffortColor(effort)}>{effort}</Text></Text>
            )}
        </>
    );

    const rightSingleLineContent = (
        <Text wrap="truncate-end">
            {renderMetricsContent(true)}
            <Text color={COLORS.muted}> · </Text>
            {modelMetricsContent}
        </Text>
    );

    if (isDoubleLine) {
        const innerWidth = Math.max(20, effectiveWidth - 2); // paddingX=1 on outer row
        const availableRightRow1 = Math.max(0, innerWidth - leftMeta.length - 1);
        const showCompactCost = costDisplay !== null && metricsLength <= availableRightRow1;

        return (
            <Box width="100%" paddingX={1} flexShrink={0} flexDirection="column">
                <Box width="100%" flexDirection="row" justifyContent="space-between">
                    <Box flexShrink={0}>
                        {leftModeContent}
                    </Box>
                    <Box flexShrink={1} marginLeft={1}>
                        <Text wrap="truncate-end">
                            {renderMetricsContent(showCompactCost)}
                        </Text>
                    </Box>
                </Box>
                <Box width="100%" flexDirection="row" justifyContent="flex-end">
                    <Text wrap="truncate-end">
                        {modelMetricsContent}
                    </Text>
                </Box>
            </Box>
        );
    }

    return (
        <Box width="100%" flexShrink={0} justifyContent="space-between">
            <Box paddingX={1} flexShrink={0}>
                {leftModeContent}
            </Box>
            <Box paddingX={1} flexShrink={1}>
                {rightSingleLineContent}
            </Box>
        </Box>
    );
}
