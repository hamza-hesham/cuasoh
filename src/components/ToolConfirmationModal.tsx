import { useRef, useState } from "react";
import { Box, Text } from "ink";
import { useInput } from "ink";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";
import type { ToolPreview } from "../tools/utils/getToolPreview.js";

export function ConfirmationModal({
    toolName,
    preview,
    onApprove,
    onReject,
    isExpanded,
    onToggleExpand,
    terminalHeight
}: {
    toolName: string;
    preview: ToolPreview;
    onApprove: () => void;
    onReject: () => void;
    isExpanded: boolean;
    onToggleExpand: () => void;
    terminalHeight: number;
}) {
    const [selected, setSelected] = useState<'approve' | 'reject'>('approve');
    const scrollRef = useRef<ScrollViewRef>(null);

    useInput((input, key) => {
        if (key.leftArrow || key.rightArrow || key.tab) {
            setSelected((prev) => prev === "approve" ? "reject" : "approve");
        }
        if (key.upArrow || input === "w" || input === "k") {
            scrollRef.current?.scrollBy(-1);
        }
        if (key.downArrow || input === "s" || input === "j") {
            scrollRef.current?.scrollBy(1);
        }
        if (key.pageUp) {
            scrollRef.current?.scrollBy(-5);
        }
        if (key.pageDown) {
            scrollRef.current?.scrollBy(5);
        }
        if ((key.ctrl && input === "o") || input === "\u000f") {
            onToggleExpand();
        }
        if (input === 'y' || input === 'Y') {
            onApprove();
            return;
        }
        if (input === 'n' || input === 'N') {
            onReject();
            return;
        }
        if (key.return) {
            if (selected === 'approve') {
                onApprove();
            } else {
                onReject();
            }
        }
    });

    const safeTerminalHeight = terminalHeight && terminalHeight > 0 ? terminalHeight : 24;
    const expandedHeight = Math.max(3, safeTerminalHeight - 10);
    const collapsedHeight = Math.min(6, Math.max(2, Math.floor((safeTerminalHeight - 12) / 2)));
    const scrollViewHeight = isExpanded ? expandedHeight : collapsedHeight;
    const sanitizedTitle = (preview?.title || '').trim().split('\n')[0] || '';

    return (
        <Box
            flexDirection="column"
            alignItems={isExpanded ? "center" : undefined}
            justifyContent={isExpanded ? "center" : undefined}
            width="100%"
            height={isExpanded ? safeTerminalHeight - 1 : undefined}
            flexShrink={isExpanded ? undefined : 0}
        >
            <Box borderStyle="round" borderColor="yellow" flexDirection="column" paddingX={1} width="100%">
                <Box><Text bold color="yellow">⚠️  Confirm Tool Execution</Text></Box>
                <Box><Text>Tool: </Text><Text bold>{toolName}</Text></Box>
                <Box flexDirection="column">
                    <Text wrap="truncate-end">Action: {sanitizedTitle}</Text>
                    <ScrollView ref={scrollRef} height={scrollViewHeight}>
                        {preview?.render ? preview.render({ isExpanded }) : null}
                    </ScrollView>
                </Box>
                <Box marginTop={1} flexDirection="row" gap={4}>
                    <Text>[{selected === 'approve' ? '✓' : ' '}] <Text bold={selected === 'approve'} color={selected === 'approve' ? 'green' : 'gray'}>Approve</Text></Text>
                    <Text>[{selected === 'reject' ? '✗' : ' '}] <Text bold={selected === 'reject'} color={selected === 'reject' ? 'red' : 'gray'}>Reject</Text></Text>
                </Box>
                <Box marginTop={1}>
                    <Text dimColor>
                        {isExpanded
                            ? "Use Tab/Arrows to select, Up/Down to scroll, Enter to confirm, Ctrl+O to collapse"
                            : "Use Tab/Arrows to select, Up/Down to scroll, Enter to confirm, Ctrl+O to expand"
                        }
                    </Text>
                </Box>
            </Box>
        </Box>
    );
}
