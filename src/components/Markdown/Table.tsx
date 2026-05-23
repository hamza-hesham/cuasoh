import React from "react";
import { Box, Text } from "ink";
import { padCell, terminalCols, extractText } from "./utils.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MdastNode = any;

/** Measure max text width per column across all rows. */
function measureColWidths(tableNode: MdastNode): number[] {
    const colWidths: number[] = [];

    for (const row of tableNode.children ?? []) {
        const cells: MdastNode[] = row.children ?? [];
        cells.forEach((cell: MdastNode, colIdx: number) => {
            const text = extractText(cell);
            const current = colWidths[colIdx] ?? 0;
            if (text.length > current) {
                colWidths[colIdx] = text.length;
            }
        });
    }

    return colWidths;
}

/**
 * Clamp column widths so total table width stays within terminal columns.
 * Each column is separated by " │ " (3 chars). We also account for padding.
 */
function clampColWidths(colWidths: number[]): number[] {
    const cols = terminalCols();
    const separatorTotal = (colWidths.length - 1) * 3; // " │ " per gap
    const available = cols - separatorTotal;

    const total = colWidths.reduce((a, b) => a + b, 0);
    if (total <= available) return colWidths;

    // Proportionally scale down
    const scale = available / total;
    return colWidths.map((w) => Math.max(1, Math.floor(w * scale)));
}

export function Table({ node }: { node: MdastNode }) {
    const rawWidths = measureColWidths(node);
    const colWidths = clampColWidths(rawWidths);
    const rows: MdastNode[] = node.children ?? [];

    const renderedRows: React.ReactNode[] = [];

    rows.forEach((row: MdastNode, rowIdx: number) => {
        const cells: MdastNode[] = row.children ?? [];
        const isHeader = rowIdx === 0;

        // Build the row string
        const rowStr = cells
            .map((cell: MdastNode, colIdx: number) => {
                const text = extractText(cell);
                return padCell(text, colWidths[colIdx] ?? 1);
            })
            .join(" │ ");

        renderedRows.push(
            <Text key={`row-${rowIdx}`} bold={isHeader}>
                {rowStr}
            </Text>
        );

        // After header, emit separator
        if (isHeader) {
            const sepStr = colWidths
                .map((w) => "─".repeat(w))
                .join("─┼─");
            renderedRows.push(
                <Text key="sep" dimColor>
                    {sepStr}
                </Text>
            );
        }
    });

    return <Box flexDirection="column">{renderedRows}</Box>;
}
