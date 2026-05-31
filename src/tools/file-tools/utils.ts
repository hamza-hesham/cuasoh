export const normalizeContent = (content: string) => {
    const normalizedContent = content
        .replaceAll(/\r\n/g, "\n")
        .split("\n")
        .map(l => l.trimEnd())
        .join("\n");

    return normalizedContent;
}