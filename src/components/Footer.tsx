import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';


interface StatusBarProps {
    model: string;
    provider: string;
    effort?: string | undefined;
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
    const { session } = useSession()
    const tokensIn = session.tokensIn > 1000 ? `${(session.tokensIn / 1000).toFixed(1)} k` : `${session.tokensIn}`
    const tokensOut = session.tokensOut > 1000 ? `${(session.tokensOut / 1000).toFixed(1)} k` : `${session.tokensOut}`
    return (
        <Box width="100%" flexShrink={0}>
            <Box paddingX={1} flexGrow={1}>
                <Text color={session.agentMode === "plan" ? "yellow" : "cyan"}>{session.agentMode}</Text>
                <Text color="gray"> · {process.cwd()}</Text>
            </Box>
            <Box gap={0.5} paddingX={1}>
                <Text color="gray">{session.id}</Text>
                <Text color="gray"> · {(session.lastPromptTokens / session.contextLength * 100).toFixed(2)}% ctx</Text>
                <Text color="yellow" bold>↑ {tokensIn} </Text>
                <Text color="green" bold>↓ {tokensOut} </Text>
                <Text color="gray"> · {provider}</Text>
                <Text color="gray"> · {model}</Text>
                {effort && (
                    <Text color="gray">
                        {' '}· <Text color={getEffortColor(effort)}>{effort}</Text>
                    </Text>
                )}
            </Box>
        </Box>
    );
}
