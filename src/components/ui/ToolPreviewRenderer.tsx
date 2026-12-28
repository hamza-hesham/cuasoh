import React from "react";
import { Box, Text } from "ink";
import { getHighlightedCode } from "../Markdown/highlight.js";
import { DiffViewer } from "./DiffViewer.js";
import { PREVIEW_LANGS, type ToolPreview } from "../../tools/utils/getToolPreview.js";
import { COLORS } from "../../constants/theme.js";

export function renderToolPreviewBody(
    preview: ToolPreview,
    { isExpanded }: { isExpanded: boolean }
): React.ReactNode {
    const body = preview.body;
    if (!body) return null;

    if (body.kind === "diff") {
        return <DiffViewer diffs={body.diffs} ext={body.ext} isExpanded={isExpanded} />;
    }

    if (body.kind === "error") {
        return <Text color={COLORS.danger}>{body.message}</Text>;
    }

    const content = body.content;
    if (!content) return null;

    const lines = content.split("\n");
    const hasMore = lines.length > 50;
    const displayContent = isExpanded || !hasMore ? content : lines.slice(0, 50).join("\n");
    const rawLang = (body.lang || "").replace(/^\./, "");
    const ext = PREVIEW_LANGS[rawLang as keyof typeof PREVIEW_LANGS] || rawLang;

    return (
        <Box flexDirection="column" gap={1}>
            <Box paddingX={1}>
                <Text wrap="wrap">{getHighlightedCode(displayContent || "", ext)}</Text>
            </Box>
            {hasMore && !isExpanded && (
                <Box>
                    <Text dimColor>... and {lines.length - 50} more lines. Press Ctrl+O to expand.</Text>
                </Box>
            )}
            {isExpanded && lines.length > 50 && (
                <Box>
                    <Text dimColor>Press Ctrl+O to collapse back to chat.</Text>
                </Box>
            )}
        </Box>
    );
}
