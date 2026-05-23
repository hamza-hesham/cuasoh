import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useUI } from '../state/UIProvider.js';

interface StatusBarProps {
    model: string;
    provider: string;
}

export function Footer({ model, provider }: StatusBarProps) {
    const { session } = useSession()
    const { isStreaming, status } = useUI();
    return (
        <Box width="100%">
            <Box paddingX={1} flexGrow={1}>
                <Text color={session.agentMode === "plan" ? "yellow" : "cyan"}>{session.agentMode}</Text>
                <Text color="gray"> · {process.cwd()}</Text>
            </Box>
            <Box gap={0.5} paddingX={1}>
                <Text color="gray">{session.id}</Text>
                <Text color="yellow" bold>↑ {session.tokensIn} </Text>
                <Text color="green" bold>↓ {session.tokensOut} </Text>
                <Text color="gray"> · {provider}</Text>
                <Text color="gray"> · {model}</Text>
            </Box>
        </Box>
    );
}
