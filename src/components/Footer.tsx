import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useResolvedSettings } from '../hooks/useSettings.js';


import { getModeColor } from '../agents/modes.js';
import path from 'path';
import os from 'os';

interface StatusBarProps {
    model: string;
    provider: string;
    effort?: string | undefined;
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

export function Footer({ model, provider, effort }: StatusBarProps) {
    const { session } = useSession();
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

    return (
        <Box width="100%" flexShrink={0} justifyContent="space-between">
            <Box paddingX={1} flexShrink={0}>
                <Text color={getModeColor(session.agentMode)}>{session.agentMode}</Text>
                {!isSkip && isAuto && <Text color="green" bold> · auto</Text>}
                {isSkip && <Text color="yellow" bold> · skip-permissions</Text>}
                <Text color="gray"> · {cwdDisplay}</Text>
            </Box>
            <Box paddingX={1} flexShrink={1}>
                <Text wrap="truncate-end">
                    <Text color="gray">{session.title ? `${session.title} · ` : ''}{session.id} · {ctxPercent}% ctx · </Text>
                    <Text color="yellow" bold>↑ {tokensIn}</Text>
                    {cacheCount > 0 && (
                        <Text color="cyan" bold> (C: {tokensCache})</Text>
                    )}
                    <Text color="green" bold> ↓ {tokensOut}</Text>
                    <Text color="gray"> · {provider} · {model}</Text>
                    {effort && (
                        <Text color="gray"> · <Text color={getEffortColor(effort)}>{effort}</Text></Text>
                    )}
                </Text>
            </Box>
        </Box>
    );
}
