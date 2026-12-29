import { Box, Text } from 'ink';
import { useSession } from '../state/SessionProvider.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { COLORS } from '../constants/theme.js';
import { formatCwd } from './Footer.js';
import { APP_NAME, APP_VERSION } from '../constants/defaults.js';

export interface HeaderProps {
    terminalWidth?: number | undefined;
}

export function Header({ terminalWidth }: HeaderProps) {
    const { session } = useSession();
    const { columns } = useTerminalSize();
    const effectiveWidth = terminalWidth ?? columns;

    const cwdDisplay = formatCwd(session.rootPath || process.cwd());
    const sessionLabel = session.title ? `${session.title} · ${session.id}` : session.id;

    // paddingX=1 on outer Box
    const innerWidth = Math.max(0, effectiveWidth - 2);
    const brandPrefixWidth = APP_NAME.length + 3;
    const minCwdWidth = Math.min(cwdDisplay.length, 20);
    const canShowFullSession =
        Boolean(session.title) && brandPrefixWidth + minCwdWidth + 1 + sessionLabel.length <= innerWidth;
    const rightText = canShowFullSession ? sessionLabel : session.id;

    return (
        <Box
            width="100%"
            flexShrink={0}
            flexDirection="row"
            justifyContent="space-between"
            paddingX={1}
            borderStyle="single"
            borderTop={false}
            borderLeft={false}
            borderRight={false}
            borderColor={COLORS.border}
        >
            <Box flexShrink={1} flexDirection="row" marginRight={1}>
                <Box flexShrink={0}>
                    <Text bold>{APP_NAME} {APP_VERSION}</Text>
                    <Text color={COLORS.muted}> · </Text>
                </Box>
                <Box flexShrink={1}>
                    <Text color={COLORS.muted} wrap="truncate-middle">
                        {cwdDisplay}
                    </Text>
                </Box>
            </Box>
            <Box flexShrink={rightText.length + 1 > innerWidth ? 1 : 0}>
                <Text color={COLORS.muted} wrap="truncate-end">
                    {rightText}
                </Text>
            </Box>
        </Box>
    );
}
