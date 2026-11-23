import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useResolvedSettings } from '../hooks/useSettings.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';

import { getModeColor } from '../agents/modes.js';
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
            return 'blue';
        case 'low':
            return 'cyan';
        case 'medium':
        case 'med':
            return 'green';
        case 'high':
            return 'yellow';
        case 'xhigh':
        case 'extra-high':
        case 'extra_high':
        case 'very-high':
        case 'very_high':
            return 'red';
        case 'max':
        case 'maximum':
            return 'magenta';
        default: {
            const num = Number(normalized);
            if (!isNaN(num)) {
                if (num === 0) return 'gray';
                if (num <= 2000) return 'cyan';
                if (num <= 8000) return 'green';
                if (num <= 32000) return 'yellow';
                if (num <= 64000) return 'red';
                return 'magenta';
            }
            return 'magenta';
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

    const tokensIn = formatTokenCount(inCount);
    const tokensOut = formatTokenCount(outCount);
    const tokensCache = formatTokenCount(cacheCount);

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
        (cacheCount > 0 ? ` (C: ${tokensCache})`.length : 0) +
        ` ↓ ${tokensOut} · ${provider} · ${model}`.length +
        (effort ? ` · ${effort}`.length : 0) +
        2; // paddingX=1

    const isDoubleLine =
        effectiveWidth < COMPACT_FOOTER_WIDTH ||
        leftTextLength + rightTextLength + 2 > effectiveWidth;

    const leftModeLine = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color="green" bold> · auto</Text>}
            {isSkip && <Text color="yellow" bold> · skip-permissions</Text>}
        </Text>
    );

    const leftSingleLineContent = (
        <Text wrap="truncate-end">
            <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
            {!isSkip && isAuto && <Text color="green" bold> · auto</Text>}
            {isSkip && <Text color="yellow" bold> · skip-permissions</Text>}
            <Text color="gray"> · {cwdDisplay}</Text>
        </Text>
    );

    const tokenMetricsLength =
        `${ctxPercent}% ctx · ↑ ${tokensIn}`.length +
        (cacheCount > 0 ? ` (C: ${tokensCache})`.length : 0) +
        ` ↓ ${tokensOut}`.length;

    const tokenMetricsContent = (
        <>
            <Text color="gray">{ctxPercent}% ctx · </Text>
            <Text color="yellow" bold>↑ {tokensIn}</Text>
            {cacheCount > 0 && (
                <Text color="cyan" bold> (C: {tokensCache})</Text>
            )}
            <Text color="green" bold> ↓ {tokensOut}</Text>
        </>
    );

    const modelMetricsContent = (
        <>
            <Text color="gray">{provider} · {model}</Text>
            {effort && (
                <Text color="gray"> · <Text color={getEffortColor(effort)}>{effort}</Text></Text>
            )}
        </>
    );

    const rightSingleLineContent = (
        <Text wrap="truncate-end">
            <Text color="gray">{sessionLabel} · </Text>
            {tokenMetricsContent}
            <Text color="gray"> · </Text>
            {modelMetricsContent}
        </Text>
    );

    if (isDoubleLine) {
        const innerWidth = Math.max(20, effectiveWidth - 2); // paddingX=1 on outer row
        const reservedLeft = Math.max(leftMeta.length, Math.min(cwdDisplay.length, 24));
        const availableRightRow1 = Math.max(0, innerWidth - reservedLeft - 1);
        const canShowFullSession = sessionLabel.length + 3 + tokenMetricsLength <= availableRightRow1;
        const canShowIdOnly = session.id.length + 3 + tokenMetricsLength <= availableRightRow1;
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
                        {tokenMetricsContent}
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
