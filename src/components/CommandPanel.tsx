import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';

interface CommandPanelProps {
    visible: boolean;
    commands: { name: string; description: string }[];
    input: string;
    onInput: (input: string) => void;
    terminalHeight?: number;
}

export function CommandPanel({ visible, commands, input, onInput, terminalHeight = 24 }: CommandPanelProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const scrollViewRef = useRef<ScrollViewRef | null>(null)
    const filteredCommands = useMemo(() => commands.filter((cmd) => cmd.name.startsWith(input)), [input]);
    const safeIndex = Math.min(selectedIndex, filteredCommands.length - 1);
    useInput((_input, key) => {
        if (!visible) return;
        
        if (key.upArrow) {
            setSelectedIndex((prev) => {
                if (prev - 1 < 4 && prev - 1 >= 0) scrollViewRef.current?.scrollBy(-1);
                return Math.max(0, prev - 1)
            });
        }
        if (key.downArrow) {
            setSelectedIndex((prev) => {
                if (prev + 1 > 4 && prev + 1 < filteredCommands.length - 1) scrollViewRef.current?.scrollBy(1);
                return Math.min(filteredCommands.length - 1, prev + 1)
            });
        }
        if (key.return) {
            const cmd = filteredCommands[safeIndex];
            if (cmd) onInput(cmd.name);
        }
    });

    useEffect(() => {
        setSelectedIndex(0);
    }, [input]);

    const maxHeight = Math.max(4, terminalHeight - 4);
    const contentHeight = Math.min(filteredCommands.length + 4, maxHeight);

    if (!visible) return null;
    return (
        <ScrollView ref={scrollViewRef} height={contentHeight}>
            <Box flexDirection="column" width="100%" height={contentHeight} padding={1}>
                <Text color="green" bold>Available commands:</Text>
                {filteredCommands.map((cmd, index) => (
                    <Text key={cmd.name} backgroundColor={index === selectedIndex ? "#00CDCD" : ""} color={index === selectedIndex ? "white" : "yellow"}>{cmd.name} - {cmd.description}</Text>
                ))}
            </Box>
        </ScrollView>
    );
}
