import { useRef, useState } from "react";
import { Box, Text } from "ink";
import { useInput } from "ink";
import { getHighlightedCode } from "./Markdown/highlight.js";
import { ScrollView, type ScrollViewRef } from "ink-scroll-view";

const langs = {
    "js": "javascript",
    "tsx": "tsx",
    "ts": "typescript",
    "json": "json",
    "html": "html",
    "css": "css",
    "py": "python",
    "sh": "bash",
    "md": "markdown"
}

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
    preview: Record<string, string>;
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

    const lines = (preview.content || "").split("\n");
    const hasMore = lines.length > 50;
    const displayContent = (isExpanded || !hasMore)
        ? preview.content
        : lines.slice(0, 50).join("\n");
    const rawLang = (preview.lang || "").replace(/^\./, "");
    const ext = langs[rawLang as keyof typeof langs] || rawLang;

    return (
        <Box flexDirection="column" alignItems="center" justifyContent="center" width="100%" height="100%">
            <Box borderStyle="round" borderColor="yellow" flexDirection="column" padding={1}>
                <Box><Text bold color="yellow">⚠️  Confirm Tool Execution</Text></Box>
                <Box><Text>Tool: </Text><Text bold>{toolName}</Text></Box>
                <Box flexDirection="column" gap={1}>
                    <Text>Action: {preview.title}</Text>
                    <ScrollView ref={scrollRef} height={isExpanded ? Math.max(10, terminalHeight - 10) : 8}>
                        <Box paddingX={1}>
                            <Text>{getHighlightedCode(displayContent || "", ext)}</Text>
                        </Box>
                    </ScrollView>
                    {hasMore && !isExpanded && (
                        <Box>
                            <Text dimColor>... and {lines.length - 50} more lines. Press Ctrl+O to expand.</Text>
                        </Box>
                    )}
                    {isExpanded && (
                        <Box>
                            <Text dimColor>Press Ctrl+O to collapse back to chat.</Text>
                        </Box>
                    )}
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
