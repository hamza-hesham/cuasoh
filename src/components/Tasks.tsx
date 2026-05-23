import { Box, Text } from "ink";
import type { Task } from "../helpers/types.js";

export function Task({ task }: { task: Task }) {
    let statusIcon: React.ReactNode;
    let statusColor: string;
    switch (task.status) {
        case "pending":
            statusIcon = <Text>○</Text>;
            statusColor = "yellow";
            break;
        case "in-progress":
            statusIcon = <Text>●</Text>;
            statusColor = "#006effff";
            break;
        case "completed":
            statusIcon = <Text>✓</Text>;
            statusColor = "green";
            break;
        case "failed":
            statusIcon = <Text>✗</Text>;
            statusColor = "red";
            break;
    }
    return (
        <Box flexDirection="row" gap={1} key={task.id}>
            {statusIcon}
            <Text color={statusColor}>{task.name}</Text>
        </Box>
    );
}