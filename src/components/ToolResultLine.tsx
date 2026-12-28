import React from "react";
import { Box, Text } from "ink";
import { ToolStatusDot } from "./ui/ToolStatusDot.js";
import type { ToolStatus } from "./ui/ToolStatusDot.js";
import { COLORS } from "../constants/theme.js";

interface ToolResultLineProps {
    toolName: string;
    status: ToolStatus;
    content: string;
    durationMs?: number | undefined;
    truncated?: boolean | undefined;
    originalLength?: number | undefined;
    spillPath?: string | undefined;
}

function truncate(str: string, max: number): string {
    const singleLine = str.split("\n")[0] || "";
    return singleLine.length > max ? singleLine.slice(0, max - 3) + "..." : singleLine;
}

function formatChars(count: number): string {
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
    if (count >= 1_000) return `${Math.round(count / 1_000)}K`;
    return `${count}`;
}

export const ToolResultLine = React.memo(function ToolResultLine({
    toolName,
    status,
    content,
    durationMs,
    truncated,
    originalLength,
}: ToolResultLineProps) {
    const summary = truncate(content, 80);
    const duration = durationMs != null ? ` · ${(durationMs / 1000).toFixed(1)}s` : "";

    return (
        <Box flexDirection="row" gap={1} marginLeft={2}>
            <Text color="gray" dimColor>└</Text>
            <ToolStatusDot status={status} />
            <Text color="gray" dimColor>{toolName}</Text>
            {truncated && originalLength != null && (
                <Text color={COLORS.focus}>
                    [truncated {formatChars(originalLength)} → {formatChars(content.length)}]
                </Text>
            )}
            <Text color="gray" wrap="truncate"> {summary}</Text>
            {duration && <Text color="gray" dimColor>{duration}</Text>}
        </Box>
    );
});
