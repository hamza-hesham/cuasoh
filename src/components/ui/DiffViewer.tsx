import React, { useSyncExternalStore } from "react";
import * as diff from "diff";
import { Box, Text } from "ink";
import { getHighlightedCode } from "../Markdown/highlight.js";
import { BRAND, themeStore } from "../../constants/theme.js";

interface DiffViewerProps {
    diffs: any; // Can be a JSON string or an array of diff objects
    ext: string; // File extension for syntax highlighting
    isExpanded?: boolean; // Whether to expand all lines or truncate at 50
}

export const DiffViewer = React.memo(function DiffViewer({ diffs, ext, isExpanded = false }: DiffViewerProps) {
    useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot, themeStore.getSnapshot);
    let parsedDiffs: any[] = [];
    try {
        parsedDiffs = typeof diffs === 'string' ? JSON.parse(diffs) : diffs;
        if (!Array.isArray(parsedDiffs)) {
            parsedDiffs = [{ oldContent: "", newContent: String(diffs || "") }];
        }
    } catch {
        parsedDiffs = [{ oldContent: "", newContent: String(diffs || "") }];
    }

    // Process each diff block using diff.createPatch and diff.parsePatch
    const allBlocks = parsedDiffs.map((d: any) => {
        if (!d || typeof d !== 'object') return [];
        const oldContent = d.oldContent || "";
        const newContent = d.newContent || "";

        const patchStr = diff.createPatch('file', oldContent, newContent, '', '', { context: 3 });
        const parsed = diff.parsePatch(patchStr);
        if (!parsed || parsed.length === 0) return [];
        return parsed[0]?.hunks || [];
    });

    let totalLines = 0;
    allBlocks.forEach(hunks => {
        hunks.forEach(h => {
            totalLines += h.lines.length;
            totalLines++; // for the ... separator if there are multiple hunks
        });
    });

    const hasMore = totalLines > 50;
    let linesRendered = 0;

    return (
        <Box flexDirection="column" gap={0}>
            {allBlocks.map((hunks, i) => {
                if (!hunks || hunks.length === 0) return null;

                return (
                    <Box key={i} flexDirection="column" width="100%" marginBottom={1}>
                        <Box flexDirection="row" marginBottom={1}>
                            {allBlocks.length > 1 && (
                                <Box paddingX={1}>
                                    <Text dimColor>
                                        Block {i + 1}/{allBlocks.length}
                                    </Text>
                                </Box>
                            )}
                        </Box>
                        <Box flexDirection="column">
                            {hunks.map((hunk, hIdx) => {
                                if (!isExpanded && hasMore && linesRendered >= 50) return null;

                                let oldLine = hunk.oldStart;
                                let newLine = hunk.newStart;

                                const elements: React.ReactNode[] = [];

                                // If not the first hunk, add a "..." separator
                                if (hIdx > 0) {
                                    linesRendered++;
                                    elements.push(
                                        <Box key={`sep-${hIdx}`} paddingLeft={1}>
                                            <Text dimColor>...</Text>
                                        </Box>
                                    );
                                }

                                hunk.lines.forEach((line, lIdx) => {
                                    if (!isExpanded && hasMore && linesRendered >= 50) return;
                                    linesRendered++;

                                    const typeChar = line[0];
                                    const text = line.slice(1);
                                    let highlightedText = "";
                                    try {
                                        highlightedText = getHighlightedCode(text, ext);
                                    } catch {
                                        highlightedText = text;
                                    }

                                    let oldLineStr = "   ";
                                    let newLineStr = "   ";

                                    if (typeChar === '+') {
                                        newLineStr = newLine.toString().padStart(3, ' ');
                                        newLine++;
                                    } else if (typeChar === '-') {
                                        oldLineStr = oldLine.toString().padStart(3, ' ');
                                        oldLine++;
                                    } else if (typeChar === ' ') {
                                        oldLineStr = oldLine.toString().padStart(3, ' ');
                                        newLineStr = newLine.toString().padStart(3, ' ');
                                        oldLine++;
                                        newLine++;
                                    } else if (typeChar === '\\') {
                                        // "\ No newline at end of file"
                                    }

                                    const gutter = (
                                        <Text dimColor>
                                            {oldLineStr} {newLineStr} │ 
                                        </Text>
                                    );

                                    if (typeChar === '+') {
                                        elements.push(
                                            <Box key={`l-${hIdx}-${lIdx}`} flexDirection="row" width="100%" {...(BRAND.diffAddBg ? { backgroundColor: BRAND.diffAddBg } : {})}>
                                                {gutter}
                                                <Text color={BRAND.baked}><Text color="black" backgroundColor={BRAND.baked}>+</Text>{highlightedText}</Text>
                                            </Box>
                                        );
                                    } else if (typeChar === '-') {
                                        elements.push(
                                            <Box key={`l-${hIdx}-${lIdx}`} flexDirection="row" width="100%" {...(BRAND.diffDelBg ? { backgroundColor: BRAND.diffDelBg } : {})}>
                                                {gutter}
                                                <Text color={BRAND.danger}><Text color="white" backgroundColor={BRAND.danger}>-</Text>{highlightedText}</Text>
                                            </Box>
                                        );
                                    } else if (typeChar === ' ') {
                                        elements.push(
                                            <Box key={`l-${hIdx}-${lIdx}`} flexDirection="row" width="100%">
                                                {gutter}
                                                <Text> {highlightedText}</Text>
                                            </Box>
                                        );
                                    }
                                });

                                return <Box key={`hunk-${hIdx}`} flexDirection="column">{elements}</Box>;
                            })}
                        </Box>
                    </Box>
                );
            })}
            {hasMore && !isExpanded && (
                <Box marginTop={1}>
                    <Text dimColor>... and {totalLines - 50} more lines. Press Ctrl+O to expand.</Text>
                </Box>
            )}
            {isExpanded && totalLines > 50 && (
                <Box marginTop={1}>
                    <Text dimColor>Press Ctrl+O to collapse back to chat.</Text>
                </Box>
            )}
        </Box>
    );
});
