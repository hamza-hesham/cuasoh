import { Box, Text } from "ink";
import type { Task } from "../helpers/types.js";
import Spinner from "ink-spinner";

export function Task({ task }: { task: Task }) {
    let statusIcon: React.ReactNode;
    let statusColor: string;
    let isCompleted = false;

    switch (task.status) {
        case "pending":
            statusIcon = <Text>○</Text>;
            statusColor = "yellow";
            break;
        case "in-progress":
            statusIcon = <Text><Spinner type="growVertical" /></Text>;
            statusColor = "#006effff";
            break;
        case "completed":
            statusIcon = <Text>✓</Text>;
            statusColor = "gray";
            isCompleted = true;
            break;
        case "failed":
            statusIcon = <Text>✗</Text>;
            statusColor = "red";
            break;
    }
    return (
        <Box flexDirection="row" gap={1} key={task.id} width="100%">
            <Box flexShrink={0}>
                <Text color={statusColor}>{statusIcon}</Text>
            </Box>
            <Box flexShrink={1}>
                <Text color={statusColor} dimColor={isCompleted} strikethrough={isCompleted} wrap="wrap">
                    {task.name}
                </Text>
            </Box>
        </Box>
    );
}