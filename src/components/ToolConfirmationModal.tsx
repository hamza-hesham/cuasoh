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
        if (key.leftArrow || key.rightArrow) {
            setSelected((prev) => prev === "approve" ? "reject" : "approve");
        }
        if (key.upArrow || input === "w") {
            scrollRef.current?.scrollBy(-1);
        }
        if (key.downArrow || input === "s") {
            scrollRef.current?.scrollBy(1);
        }
        if ((key.ctrl && input === "o") || input === "\u000f") {
            onToggleExpand();
        }
        if (key.return) {
            if (selected === 'approve') {
                onApprove();
            } else {
                onReject();
            }
        }
    });

    return (
        <Box flexDirection="column" alignItems="center" justifyContent="center" width="100%" height="100%">
            <Box borderStyle="round" borderColor="yellow" flexDirection="column" padding={1} width="100%">
                <Box><Text bold color="yellow">⚠️  Confirm Tool Execution</Text></Box>
                <Box><Text>Tool: </Text><Text bold>{toolName}</Text></Box>
                <Box flexDirection="column" gap={1}>
                    <Text>Action: {preview.title}</Text>
                    <ScrollView ref={scrollRef} height={isExpanded ? Math.max(10, terminalHeight - 10) : 8}>
                        {preview.render ? preview.render({ isExpanded }) : null}
                    </ScrollView>
                </Box>
                <Box marginTop={1} flexDirection="row" gap={4}>
                    <Text>[{selected === 'approve' ? '✓' : ' '}] <Text bold={selected === 'approve'} color={selected === 'approve' ? 'green' : 'gray'}>Approve</Text></Text>
                    <Text>[{selected === 'reject' ? '✗' : ' '}] <Text bold={selected === 'reject'} color={selected === 'reject' ? 'red' : 'gray'}>Reject</Text></Text>
                </Box>
                <Box marginTop={1}>
                    <Text dimColor>
                        {isExpanded
                            ? "Use Left/Right to select, Up/Down to scroll, Enter to confirm, Ctrl+O to collapse"
                            : "Use Left/Right to select, Up/Down to scroll, Enter to confirm, Ctrl+O to expand"
                        }
                    </Text>
                </Box>
            </Box>
        </Box>
    );
}
