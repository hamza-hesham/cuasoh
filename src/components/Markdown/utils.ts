export const terminalCols = (): number => process.stdout.columns ?? 80;

/**
 * Pad a string to `width` chars (truncating with "…" if too long).
 */
export function padCell(text: string, width: number): string {
    if (text.length > width) {
        return text.slice(0, width - 1) + "…";
    }
    return text.padEnd(width, " ");
}

/**
 * Strip ANSI escape codes so we can measure true visible length.
 */
export function visibleLength(str: string): number {
    // eslint-disable-next-line no-control-regex
    return str.replace(/\x1B\[[0-9;]*m/g, "").length;
}

/**
 * Extract plain text from an mdast node tree (for column width measurement).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function extractText(node: any): string {
    if (!node) return "";
    if (node.value) return node.value as string;
    if (node.children) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (node.children as any[]).map(extractText).join("");
    }
    return "";
}
