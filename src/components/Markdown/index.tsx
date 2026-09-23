import React, { useMemo } from "react";
import { Box } from "ink";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { renderNode } from "./renderNode.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MdastRoot = any;

const processor = remark().use(remarkGfm);

interface MarkdownProps {
    md: string;
}

export function Markdown({ md }: MarkdownProps) {
    const tree = useMemo<MdastRoot>(() => {
        try {
            return processor.parse(md);
        } catch {
            return { type: "root", children: [] };
        }
    }, [md]);

    const children = (tree.children ?? []).map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (node: any, i: number) => renderNode(node, i)
    );

    return <Box flexDirection="column" gap={1}>{children}</Box>;
}
