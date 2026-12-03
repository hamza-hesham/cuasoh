import React from "react";
import { Box, Text } from "ink";
import type { Task, TaskStatus } from "../helpers/types.js";
import Spinner from "ink-spinner";
import { collapseWhitespace, taskStatusColor, taskStatusGlyph } from "./taskFormat.js";

function truncate(text: string, max: number): string {
    if (max <= 1) return "";
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function Task({ task, width }: { task: Task; width?: number | undefined }) {
    const status = (task.status ?? "pending") as TaskStatus;
    const glyph = taskStatusGlyph(status);
    const statusColor = taskStatusColor(status);
    const isCompleted = status === "completed";
    const isInProgress = status === "in-progress";

    const name = collapseWhitespace(task.name ?? "");
    const description = collapseWhitespace(task.description ?? "");
    const textWidth = width ? Math.max(1, width - 2) : undefined;

    return (
        <Box flexDirection="column" width="100%">
            <Box flexDirection="row" gap={1} width="100%">
                <Box flexShrink={0} width={1}>
                    {isInProgress ? (
                        <Text color={statusColor}>
                            <Spinner type="growVertical" />
                        </Text>
                    ) : (
                        <Text color={statusColor}>{glyph}</Text>
                    )}
                </Box>
                <Box flexShrink={1} flexGrow={1}>
                    <Text
                        color={statusColor}
                        dimColor={isCompleted}
                        strikethrough={isCompleted}
                        wrap="truncate-end"
                    >
                        {name}
                    </Text>
                </Box>
            </Box>
            {description ? (
                <Box flexDirection="row" width="100%" paddingLeft={2}>
                    <Text color="gray" dimColor wrap="truncate-end">
                        {textWidth ? truncate(description, textWidth) : description}
                    </Text>
                </Box>
            ) : null}
        </Box>
    );
}
