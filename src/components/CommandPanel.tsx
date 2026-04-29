import React from 'react';
import { Box, Text } from 'ink';

interface CommandPanelProps {
    visible: boolean;
    commands: { name: string; description: string }[];
    input: string;
}

export function CommandPanel({ visible, commands, input }: CommandPanelProps) {
    if (!visible) return null;

    return (
        <Box flexDirection="column" width="100%" paddingX={1}>
            <Text color="green" bold>Available commands:</Text>
            {commands.filter((cmd) => cmd.name.startsWith(input)).map((cmd) => (
                <Text key={cmd.name} color="yellow">{cmd.name} - {cmd.description}</Text>
            ))}
        </Box>
    );
}
