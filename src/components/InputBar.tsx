import { Box, Text } from 'ink';
import { TextInput } from '@inkjs/ui';
import { useSession } from '../state/SessionProvider.js';

interface InputBarProps {
    onSubmit: (value: string) => void;
    onChange: (value: string) => void;
    resetKey: number;
    initialValue: string;
    placeholder?: string;
}

export function InputBar({ onSubmit, onChange, resetKey, placeholder, initialValue }: InputBarProps) {
    const { session } = useSession();
    return (
        <Box borderStyle="round" borderColor={session?.agentMode === "plan" ? "yellow" : "cyan"} width="100%" padding={1}>
            <Text color="green" bold>{'> '}</Text>
            <TextInput
                key={resetKey}
                onSubmit={onSubmit}
                onChange={onChange}
                defaultValue={initialValue}
                placeholder={placeholder || "Type a message or /help..."}
            />
        </Box>
    );
}
