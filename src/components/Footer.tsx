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

export const COMPACT_FOOTER_WIDTH = 95;

export function Footer({ model, provider, effort, terminalWidth }: StatusBarProps) {
    const { session } = useSession();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;

    const inCount = session.tokensIn || 0;
    const outCount = session.tokensOut || 0;
    const cacheCount = session.tokensCache || 0;
    const cacheWriteCount = session.tokensCacheWrite || 0;
    const costUsd = session.costUsd || 0;

    const tokensIn = formatTokenCount(inCount);
    const tokensOut = formatTokenCount(outCount);
    const tokensCache = formatTokenCount(cacheCount);
    const tokensCacheWrite = formatTokenCount(cacheWriteCount);
    const cacheSegment =
        cacheCount > 0 && cacheWriteCount > 0
            ? ` (C: ${tokensCache} / W: ${tokensCacheWrite})`
            : cacheCount > 0
                ? ` (C: ${tokensCache})`
                : cacheWriteCount > 0
                    ? ` (W: ${tokensCacheWrite})`
                    : '';
    const costDisplay = costUsd > 0 ? formatCost(costUsd, { compact: true }) : null;

    const ctxPercent = session.contextLength > 0
        ? (session.lastPromptTokens / session.contextLength * 100).toFixed(1)
        : '0.0';

    const cwdDisplay = formatCwd(session.rootPath || process.cwd());

    // Settings indicators: "auto" and "skip-permissions"
    const resolvedSettings = useResolvedSettings();
    const isAuto = resolvedSettings.autoAcceptEdits;
    const isSkip = resolvedSettings.skipPermissions;

    const leftMeta = `${session.agentMode}${isSkip ? ' · skip-permissions' : isAuto ? ' · auto' : ''}`;
    const leftTextLength = leftMeta.length + ' · '.length + cwdDisplay.length + 2; // paddingX=1

    const sessionLabel = session.title ? `${session.title} · ${session.id}` : session.id;
    const rightTextLength =
        `${sessionLabel} · ${ctxPercent}% ctx · ↑ ${tokensIn}`.length +
        cacheSegment.length +
        ` ↓ ${tokensOut}`.length +
        (costDisplay ? ` · ${costDisplay}`.length : 0) +
        ` · ${provider} · ${model}`.length +
        (effort ? ` · ${effort}`.length : 0) +
        2; // paddingX=1

    const isDoubleLine =
        effectiveWidth < COMPACT_FOOTER_WIDTH ||
        leftTextLength + rightTextLength + 2 > effectiveWidth;

    const leftModeLine = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color={COLORS.muted}> · auto</Text>}
            {isSkip && <Text color={COLORS.build} bold> · skip-permissions</Text>}
        </Text>
    );

    const leftSingleLineContent = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color={COLORS.muted}> · auto</Text>}
            {isSkip && <Text color={COLORS.build} bold> · skip-permissions</Text>}
            <Text color={COLORS.muted}> · {cwdDisplay}</Text>
        </Text>
    );

    const baseTokenMetricsLength =
        `${ctxPercent}% ctx · ↑ ${tokensIn}`.length +
        cacheSegment.length +
        ` ↓ ${tokensOut}`.length;

    const tokenMetricsLength =
        baseTokenMetricsLength +
        (costDisplay ? ` · ${costDisplay}`.length : 0);

    const renderTokenMetricsContent = (includeCost: boolean) => (
        <>
            <Text color={COLORS.muted}>{ctxPercent}% ctx · </Text>
            <Text color={COLORS.muted}>↑ {tokensIn}</Text>
            {cacheSegment && (
                <Text color={COLORS.muted}>{cacheSegment}</Text>
            )}
            <Text color={COLORS.muted}> ↓ {tokensOut}</Text>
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
            <Text color={COLORS.muted}>{sessionLabel} · </Text>
            {renderTokenMetricsContent(true)}
            <Text color={COLORS.muted}> · </Text>
            {modelMetricsContent}
        </Text>
    );

    if (isDoubleLine) {
        const innerWidth = Math.max(20, effectiveWidth - 2); // paddingX=1 on outer row
        const reservedLeft = Math.max(leftMeta.length, Math.min(cwdDisplay.length, 24));
        const availableRightRow1 = Math.max(0, innerWidth - reservedLeft - 1);
        const showCompactCost = costDisplay !== null && tokenMetricsLength <= availableRightRow1;
        const effectiveRow1TokensLen = showCompactCost ? tokenMetricsLength : baseTokenMetricsLength;
        const canShowFullSession = sessionLabel.length + 3 + effectiveRow1TokensLen <= availableRightRow1;
        const canShowIdOnly = session.id.length + 3 + effectiveRow1TokensLen <= availableRightRow1;
        const row1Session = canShowFullSession
            ? sessionLabel
            : canShowIdOnly
                ? session.id
                : null;

        return (
            <Box width="100%" paddingX={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
                <Box flexDirection="column" alignItems="flex-start" minWidth={leftMeta.length} flexShrink={1}>
                    {leftModeLine}
                    <Text color={COLORS.muted} wrap="truncate-middle">{cwdDisplay}</Text>
                </Box>
                <Box flexDirection="column" alignItems="flex-end" flexShrink={1} marginLeft={1}>
                    <Text wrap="truncate-end">
                        {row1Session && <Text color={COLORS.muted}>{row1Session} · </Text>}
                        {renderTokenMetricsContent(showCompactCost)}
                    </Text>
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
                {leftSingleLineContent}
            </Box>
            <Box paddingX={1} flexShrink={1}>
                {rightSingleLineContent}
            </Box>
        </Box>
    );
}
