import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { useSession } from '../state/SessionProvider.js';

interface InputBarProps {
    value: string;
    onSubmit: (value: string) => void;
    onChange: (value: string) => void;
    placeholder?: string;
}

export function InputBar({ value, onSubmit, onChange, placeholder }: InputBarProps) {
    const { session } = useSession();
    return (
        <Box
            flexShrink={0}
            flexDirection="row"
            backgroundColor="#1e1e1e"
            borderStyle="single"
            borderLeft={false}
            borderRight={false}
            borderColor={session?.agentMode === "plan" ? "yellow" : "cyan"}
            width="100%"
            paddingX={1}
            alignItems='center'
        >
            <Text color="green" bold>{'> '}</Text>
            <Box flexGrow={1}>
                <TextInput
                    value={value}
                    onChange={onChange}
                    onSubmit={onSubmit}
                    placeholder={placeholder ?? "Type a message or / for commands..."}
                />
            </Box>
        </Box>
    );
}
