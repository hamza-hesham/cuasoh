import React from "react";
import { Box, Text } from "ink";
import { ToolStatusDot } from "./ui/ToolStatusDot.js";
import type { ToolStatus } from "./ui/ToolStatusDot.js";

interface ToolResultLineProps {
    toolName: string;
    status: ToolStatus;
    content: string;
    durationMs?: number | undefined;
}

function truncate(str: string, max: number): string {
    const singleLine = str.split("\n")[0] || "";
    return singleLine.length > max ? singleLine.slice(0, max - 3) + "..." : singleLine;
}

export const ToolResultLine = React.memo(function ToolResultLine({
    toolName,
    status,
    content,
    durationMs,
}: ToolResultLineProps) {
    const summary = truncate(content, 80);
    const duration = durationMs != null ? ` · ${(durationMs / 1000).toFixed(1)}s` : "";

    return (
        <Box flexDirection="row" gap={1} marginLeft={2}>
            <Text color="gray" dimColor>└</Text>
            <ToolStatusDot status={status} />
            <Text color="gray" dimColor>{toolName}</Text>
            <Text color="gray" wrap="truncate"> {summary}</Text>
            {duration && <Text color="gray" dimColor>{duration}</Text>}
        </Box>
    );
});
