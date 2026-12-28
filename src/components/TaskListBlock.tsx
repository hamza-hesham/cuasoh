import { Box, Text } from "ink";
import type { Task, TaskStatus } from "../helpers/types.js";
import { BRAND } from "../constants/theme.js";
import { collapseWhitespace, sortTasksForDisplay, summarizeTasks, taskStatusColor, taskStatusGlyph } from "./taskFormat.js";

/** Characters consumed by the indent, the glyph and the two gaps. */
const ROW_CHROME = 5;

/**
 * Renders the full task list.
 *
 * Shown after every task mutation (create/update) so the developer always sees
 * the complete picture — not just the task that changed.
 */
export function TaskListBlock({
    tasks,
    title = "Tasks",
    width,
}: {
    tasks: Task[];
    title?: string;
    width?: number | undefined;
}) {
    if (tasks.length === 0) {
        return (
            <Box flexDirection="column" paddingLeft={2} width="100%">
                <Box>
                    <Text color={BRAND.gold} bold>{title}</Text>
                    <Text color="gray"> · none yet</Text>
                </Box>
            </Box>
        );
    }

    const ordered = sortTasksForDisplay(tasks);

    return (
        <Box flexDirection="column" paddingLeft={2} width="100%">
            <Box>
                <Text color={BRAND.gold} bold>{title}</Text>
                <Text color="gray"> · {summarizeTasks(ordered)}</Text>
            </Box>
            {ordered.map(task => {
                const status = (task.status ?? "pending") as TaskStatus;
                const color = taskStatusColor(status);
                const statusWidth = status.length;
                const rawName = collapseWhitespace(task.name ?? "");
                const nameWidth = width ? Math.max(8, width - ROW_CHROME - statusWidth) : undefined;
                const name = nameWidth && rawName.length > nameWidth
                    ? `${rawName.slice(0, nameWidth - 1)}…`
                    : rawName;
                return (
                    <Box key={task.id} flexDirection="column" width="100%">
                        <Box flexDirection="row" gap={1} width="100%">
                            <Box flexShrink={0} width={1}>
                                <Text color={color}>{taskStatusGlyph(status)}</Text>
                            </Box>
                            <Box flexShrink={1} flexGrow={1}>
                                <Text
                                    color={color}
                                    dimColor={status === "completed"}
                                    strikethrough={status === "completed"}
                                    wrap="truncate-end"
                                >
                                    {name}
                                </Text>
                            </Box>
                            <Box flexShrink={0}>
                                <Text color="gray" dimColor>{status}</Text>
                            </Box>
                        </Box>
                    </Box>
                );
            })}
        </Box>
    );
}
