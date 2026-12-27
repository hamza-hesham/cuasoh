import { Buffer } from "node:buffer";

export const normalizeContent = (content: string) => {
    const normalizedContent = content
        .replaceAll(/\r\n/g, "\n")
        .split("\n")
        .map(l => l.trimEnd())
        .join("\n");

    return normalizedContent;
};

export function getContentStats(content: string): { lines: number; bytes: number } {
    const normalized = content.replace(/\r\n/g, "\n");
    let lines = 0;
    if (normalized.length > 0) {
        const parts = normalized.split("\n");
        lines = normalized.endsWith("\n") ? parts.length - 1 : parts.length;
    }
    return { lines, bytes: Buffer.byteLength(content, "utf-8") };
}

export function pluralize(count: number, singular: string): string {
    return `${count} ${count === 1 ? singular : `${singular}s`}`;
}
