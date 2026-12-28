import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import { ScrollView, type ScrollViewRef } from 'ink-scroll-view';
import { BRAND } from '../constants/theme.js';

export interface CommandItem {
    name: string;
    description: string;
}

export function filterCommands(commands: CommandItem[], input: string): CommandItem[] {
    if (!input.startsWith('/') || /\s/.test(input)) {
        return [];
    }
    const query = input.toLowerCase();
    return commands.filter((cmd) => cmd.name.toLowerCase().startsWith(query));
}

export function shouldShowCommandPanel(input: string, commands: CommandItem[]): boolean {
    return filterCommands(commands, input).length > 0;
}

export interface CommandPanelProps {
    visible: boolean;
    commands: CommandItem[];
    input: string;
    onInput: (input: string) => void;
    onClose?: () => void;
    terminalHeight?: number;
    terminalWidth?: number;
}

export function CommandPanel({
    visible,
    commands,
    input,
    onInput,
    onClose,
    terminalHeight = 24,
    terminalWidth = 80,
}: CommandPanelProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [scrollOffset, setScrollOffset] = useState(0);
    const scrollRef = useRef<ScrollViewRef | null>(null);

    const filteredCommands = useMemo(() => {
        return filterCommands(commands, input);
    }, [commands, input]);

    const safeIndex = filteredCommands.length === 0
        ? 0
        : Math.min(Math.max(0, selectedIndex), filteredCommands.length - 1);

    const VISIBLE_ROWS = 5;
    const listHeight = filteredCommands.length === 0 ? 1 : Math.min(filteredCommands.length, VISIBLE_ROWS);

    const canScrollUp = scrollOffset > 0;
    const canScrollDown = scrollOffset + listHeight < filteredCommands.length;
    const nameColWidth = Math.max(12, ...commands.map((c) => c.name.length));

    // Reset selection and scroll on input or visibility change
    useEffect(() => {
        setSelectedIndex(0);
        setScrollOffset(0);
        scrollRef.current?.scrollTo(0);
    }, [input, visible]);

    // Keep selected item in view
    useEffect(() => {
        const ref = scrollRef.current;
        if (!ref) return;

        if (safeIndex < scrollOffset) {
            ref.scrollTo(safeIndex);
            setScrollOffset(safeIndex);
        } else if (safeIndex >= scrollOffset + listHeight) {
            const nextOffset = safeIndex - listHeight + 1;
            ref.scrollTo(nextOffset);
            setScrollOffset(nextOffset);
        }
    }, [safeIndex, listHeight, scrollOffset]);

    // Keyboard navigation
    useInput((_input, key) => {
        if (!visible) return;

        if (key.upArrow) {
            setSelectedIndex((prev) => Math.max(0, prev - 1));
        } else if (key.downArrow) {
            setSelectedIndex((prev) => Math.min(Math.max(0, filteredCommands.length - 1), prev + 1));
        } else if (key.pageUp) {
            setSelectedIndex((prev) => Math.max(0, prev - listHeight));
        } else if (key.pageDown) {
            setSelectedIndex((prev) => Math.min(Math.max(0, filteredCommands.length - 1), prev + listHeight));
        } else if (key.return || key.tab) {
            const cmd = filteredCommands[safeIndex];
            if (cmd) onInput(cmd.name);
        } else if (key.escape) {
            onClose ? onClose() : onInput('');
        }
    });

    if (!visible) return null;

    return (
        <Box
            flexDirection="column"
            borderStyle="single"
            borderLeft={false}
            borderRight={false}
            borderColor={BRAND.amber}
            paddingX={1}
            flexShrink={0}
            width="100%"
        >
            <Box flexDirection="row" justifyContent="space-between">
                <Text bold color={BRAND.gold}>
                    Commands ({filteredCommands.length})
                </Text>
                <Box>
                    {canScrollUp && <Text color={BRAND.butter}>↑ </Text>}
                    {canScrollDown && <Text color={BRAND.butter}>↓ </Text>}
                </Box>
            </Box>

            <Box flexDirection="column" overflow="hidden" height={listHeight}>
                <ScrollView ref={scrollRef} onScroll={setScrollOffset}>
                    {filteredCommands.length === 0 ? (
                        <Text color={BRAND.butter}>No matching commands.</Text>
                    ) : (
                        filteredCommands.map((cmd, index) => {
                            const isSelected = index === safeIndex;
                            return (
                                <Box key={cmd.name} flexDirection="row" width="100%">
                                    <Box width={2} flexShrink={0}>
                                        <Text color={isSelected ? BRAND.gold : 'gray'}>
                                            {isSelected ? '› ' : '  '}
                                        </Text>
                                    </Box>
                                    <Box width={nameColWidth} flexShrink={0} marginRight={2}>
                                        <Text bold={isSelected} {...(isSelected ? { color: BRAND.gold } : {})}>
                                            {cmd.name}
                                        </Text>
                                    </Box>
                                    <Box flexShrink={1} flexGrow={1}>
                                        <Text {...(isSelected ? {} : { color: 'gray' })} wrap="truncate-end">
                                            {cmd.description}
                                        </Text>
                                    </Box>
                                </Box>
                            );
                        })
                    )}
                </ScrollView>
            </Box>

            <Box flexDirection="row">
                <Text color="gray" wrap="truncate-end">
                    ↑↓ navigate · <Text bold color={BRAND.baked}>Enter/Tab</Text> select · <Text bold color={BRAND.danger}>Esc</Text> dismiss
                </Text>
            </Box>
        </Box>
    );
}
