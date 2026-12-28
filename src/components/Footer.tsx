import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useResolvedSettings } from '../hooks/useSettings.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';

import { getModeColor } from './ui/modeColors.js';
import { formatCost } from '../helpers/pricing.js';
import { BRAND } from '../constants/theme.js';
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
            return 'gray';
        case 'minimal':
        case 'min':
            return BRAND.butter;
        case 'low':
            return BRAND.gold;
        case 'medium':
        case 'med':
            return BRAND.baked;
        case 'high':
            return BRAND.buildAmber;
        case 'xhigh':
        case 'extra-high':
        case 'extra_high':
        case 'very-high':
        case 'very_high':
            return BRAND.danger;
        case 'max':
        case 'maximum':
            return BRAND.berry;
        default: {
            const num = Number(normalized);
            if (!isNaN(num)) {
                if (num === 0) return 'gray';
                if (num <= 2000) return BRAND.gold;
                if (num <= 8000) return BRAND.baked;
                if (num <= 32000) return BRAND.buildAmber;
                if (num <= 64000) return BRAND.danger;
                return BRAND.berry;
            }
            return BRAND.berry;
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
            {!isSkip && isAuto && <Text color={BRAND.baked} bold> · auto</Text>}
            {isSkip && <Text color={BRAND.buildAmber} bold> · skip-permissions</Text>}
        </Text>
    );

    const leftSingleLineContent = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color={BRAND.baked} bold> · auto</Text>}
            {isSkip && <Text color={BRAND.buildAmber} bold> · skip-permissions</Text>}
            <Text color="gray"> · {cwdDisplay}</Text>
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
            <Text color="gray">{ctxPercent}% ctx · </Text>
            <Text color={BRAND.butter} bold>↑ {tokensIn}</Text>
            {cacheSegment && (
                <Text color={BRAND.gold} bold>{cacheSegment}</Text>
            )}
            <Text color={BRAND.baked} bold> ↓ {tokensOut}</Text>
            {includeCost && costDisplay && (
                <>
                    <Text color="gray"> · </Text>
                    <Text color={BRAND.berry} bold>{costDisplay}</Text>
                </>
            )}
        </>
    );

    const modelMetricsContent = (
        <>
            <Text color="gray">{provider} · </Text>
            <Text>{model}</Text>
            {effort && (
                <Text color="gray"> · <Text color={getEffortColor(effort)}>{effort}</Text></Text>
            )}
        </>
    );

    const rightSingleLineContent = (
        <Text wrap="truncate-end">
            <Text color="gray">{sessionLabel} · </Text>
            {renderTokenMetricsContent(true)}
            <Text color="gray"> · </Text>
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
                    <Text color="gray" wrap="truncate-middle">{cwdDisplay}</Text>
                </Box>
                <Box flexDirection="column" alignItems="flex-end" flexShrink={1} marginLeft={1}>
                    <Text wrap="truncate-end">
                        {row1Session && <Text color="gray">{row1Session} · </Text>}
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
