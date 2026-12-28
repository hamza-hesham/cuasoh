import React from "react";
import { Text, Newline } from "ink";
import { COLORS } from "../../constants/theme.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MdastNode = any;

/**
 * Recursively render inline mdast nodes into nested Ink <Text> elements.
 */
export function renderInline(node: MdastNode, key?: string | number): React.ReactNode {
    if (!node) return null;

    const k = key !== undefined ? String(key) : undefined;

    switch (node.type) {
        case "text":
            return <Text key={k}>{node.value}</Text>;

        case "strong":
            return (
                <Text key={k} bold>
                    {node.children?.map((child: MdastNode, i: number) =>
                        renderInline(child, i)
                    )}
                </Text>
            );

        case "emphasis":
            return (
                <Text key={k} italic>
                    {node.children?.map((child: MdastNode, i: number) =>
                        renderInline(child, i)
                    )}
                </Text>
            );

        case "inlineCode":
            return (
                <Text key={k} color={COLORS.focus}>
                    {node.value}
                </Text>
            );

        case "link":
            return (
                <Text key={k} color={COLORS.focus} underline>
                    {node.url}
                </Text>
            );

        case "image":
            return (
                <Text key={k} dimColor>
                    [image: {node.alt}]
                </Text>
            );

        case "delete":
            return (
                <Text key={k} strikethrough>
                    {node.children?.map((child: MdastNode, i: number) =>
                        renderInline(child, i)
                    )}
                </Text>
            );

        case "break":
            return <Newline key={k} />;

        default:
            return (
                <Text key={k} dimColor>
                    [unsupported: {node.type}]
                </Text>
            );
    }
}
