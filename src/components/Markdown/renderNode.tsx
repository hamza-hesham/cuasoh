import React from "react";
import { Box, Text } from "ink";
import { renderInline } from "./renderInline.js";
import { Table } from "./Table.js";
import { terminalCols } from "./utils.js";
import { getHighlightedCode } from "./highlight.js";
import { BRAND } from "../../constants/theme.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MdastNode = any;

/**
 * Render a block-level mdast node into Ink primitives.
 */
export function renderNode(node: MdastNode, key?: string | number): React.ReactNode {
    if (!node) return null;
    const k = key !== undefined ? String(key) : undefined;

    switch (node.type) {
        case "heading": {
            const depth: number = node.depth ?? 1;
            const inlineChildren = node.children?.map(
                (child: MdastNode, i: number) => renderInline(child, i)
            );

            if (depth === 1) {
                return (
                    <Text key={k} bold color={BRAND.gold}>
                        {inlineChildren}
                    </Text>
                );
            }
            if (depth <= 3) {
                return (
                    <Text key={k} bold>
                        {inlineChildren}
                    </Text>
                );
            }
            return (
                <Text key={k} bold dimColor>
                    {inlineChildren}
                </Text>
            );
        }

        case "paragraph": {
            const inlineChildren = node.children?.map(
                (child: MdastNode, i: number) => renderInline(child, i)
            );
            return (
                <Text key={k} wrap="wrap">
                    {inlineChildren}
                </Text>
            );
        }

        case "code": {
            const codeText = getHighlightedCode(node.value || "", node.lang);
            return (
                <Box key={k} borderStyle="round" borderColor={BRAND.crust} paddingX={1}>
                    <Text>{codeText}</Text>
                </Box>
            );
        }

        case "blockquote": {
            const inner = node.children?.map((child: MdastNode, i: number) =>
                renderNode(child, i)
            );
            return (
                <Box
                    key={k}
                    flexDirection="row"
                    borderStyle="bold"
                    borderLeft
                    borderTop={false}
                    borderRight={false}
                    borderBottom={false}
                    borderColor={BRAND.amber}
                    paddingLeft={1}
                    marginY={0}
                >
                    <Box flexDirection="column" flexShrink={1} gap={1}>
                        {inner}
                    </Box>
                </Box>
            );
        }

        // ── Lists ─────────────────────────────────────────────────────────────
        case "list": {
            const ordered: boolean = node.ordered ?? false;
            const items: MdastNode[] = node.children ?? [];
            return (
                <Box key={k} flexDirection="column" gap={node.spread ? 1 : 0}>
                    {items.map((item: MdastNode, i: number) => {
                        const bullet = ordered ? `${i + 1}. ` : "• ";
                        const itemContent = item.children?.map(
                            (child: MdastNode, j: number) => renderNode(child, j)
                        );
                        return (
                            <Box key={i} flexDirection="row" paddingLeft={2}>
                                <Text>{bullet}</Text>
                                <Box flexDirection="column" flexShrink={1} gap={item.spread ? 1 : 0}>
                                    {itemContent}
                                </Box>
                            </Box>
                        );
                    })}
                </Box>
            );
        }

        // listItem is handled inside "list" above, but guard in case it appears alone
        case "listItem": {
            const inner = node.children?.map((child: MdastNode, i: number) =>
                renderNode(child, i)
            );
            return (
                <Box key={k} flexDirection="column" gap={node.spread ? 1 : 0}>
                    {inner}
                </Box>
            );
        }

        case "thematicBreak": {
            const cols = terminalCols();
            return (
                <Text key={k} dimColor>
                    {"─".repeat(cols)}
                </Text>
            );
        }

        case "table": {
            return <Table key={k} node={node} />;
        }

        case "html": {
            return (
                <Text key={k} dimColor>
                    {node.value}
                </Text>
            );
        }

        default: {
            // Try to render children if present (e.g. root, unknown containers)
            if (node.children?.length) {
                return (
                    <Box key={k} flexDirection="column" gap={1}>
                        {node.children.map((child: MdastNode, i: number) =>
                            renderNode(child, i)
                        )}
                    </Box>
                );
            }
            return (
                <Text key={k} dimColor>
                    [unsupported: {node.type}]
                </Text>
            );
        }
    }
}
