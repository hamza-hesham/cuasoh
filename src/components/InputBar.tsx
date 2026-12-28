import { Box, Text } from 'ink';
import TextInput from './TextInput.js';
import { getModeColor } from './ui/modeColors.js';
import { useSession } from '../state/SessionProvider.js';
import { COLORS } from '../constants/theme.js';

interface InputBarProps {
    value: string;
    onSubmit: (value: string) => void;
    onChange: (value: string) => void;
    placeholder?: string;
    focus?: boolean;
}

export function InputBar({ value, onSubmit, onChange, placeholder, focus = true }: InputBarProps) {
    const { session } = useSession();
    return (
        <Box
            flexShrink={0}
            flexDirection="row"
            borderStyle="single"
            borderLeft={false}
            borderRight={false}
            borderColor={getModeColor(session?.agentMode)}
            width="100%"
            paddingX={1}
            alignItems='flex-start'
        >
            <Text color={COLORS.focus} bold>{'› '}</Text>
            <Box flexGrow={1}>
                <TextInput
                    value={value}
                    onChange={onChange}
                    onSubmit={onSubmit}
                    tokenizePaste={true}
                    focus={focus}
                    placeholder={placeholder ?? "Ask Cuasoh Code or type / for commands..."}
                />
            </Box>
        </Box>
    );
}
