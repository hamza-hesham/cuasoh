import React from "react";
import { Box, Text } from "ink";
import type { Task, TaskStatus } from "../helpers/types.js";
import { ToolStatusDot, type ToolStatus } from "./ui/ToolStatusDot.js";
import { collapseWhitespace, isDeleteTaskToolName, isUpdateTaskToolName, summarizeTasks, taskStatusColor } from "./taskFormat.js";
import { COLORS } from "../constants/theme.js";

interface TaskResultLineProps {
    toolName: string;
    status: ToolStatus;
    /** The task created/updated/deleted by this tool call. */
    task?: Task | undefined;
    /** All tasks, for `get_tasks`. */
    tasks?: Task[] | undefined;
    /** Tasks created/updated/deleted by a batch call. */
    batch?: Task[] | undefined;
    /** Status before the update, for `update_tasks` / `update_task`. */
    previousStatus?: TaskStatus | undefined;
    /** Raw tool content, displayed when status is not success. */
    content?: string | undefined;
    durationMs?: number | undefined;
}

/**
 * Result line for the task tools — renders the structured task payload
 * instead of the raw JSON blob the tools return as their content.
 */
export const TaskResultLine = React.memo(function TaskResultLine({
    toolName,
    status,
    task,
    tasks,
    batch,
    previousStatus,
    content,
    durationMs,
}: TaskResultLineProps) {
    const duration = durationMs != null ? ` · ${(durationMs / 1000).toFixed(1)}s` : "";
    const singleTask = task ?? (batch && batch.length === 1 ? batch[0] : undefined);

    let summary: React.ReactNode = "";
    if (status !== "success") {
        const collapsed = content ? collapseWhitespace(content) : "";
        const truncated = collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
        summary = <Text color="gray">{truncated || status}</Text>;
    } else if (toolName === "get_tasks") {
        summary = <Text color="gray">{summarizeTasks(tasks ?? [])}</Text>;
    } else if (isDeleteTaskToolName(toolName)) {
        if (batch && batch.length > 1) {
            summary = (
                <>
                    <Text color={COLORS.muted}>{batch.length}</Text>
                    <Text color="gray">tasks removed</Text>
                </>
            );
        } else if (singleTask) {
            summary = <Text color="gray">removed</Text>;
        }
    } else if (batch && batch.length > 1) {
        summary = (
            <>
                <Text color={COLORS.muted}>{batch.length}</Text>
                <Text color="gray">tasks</Text>
            </>
        );
    } else if (isUpdateTaskToolName(toolName) && singleTask) {
        const from = previousStatus ?? singleTask.status;
        summary = (
            <>
                <Text color={taskStatusColor(from)}>{from}</Text>
                <Text color="gray">→</Text>
                <Text color={taskStatusColor(singleTask.status)} bold>{singleTask.status}</Text>
            </>
        );
    } else if (singleTask) {
        summary = <Text color={taskStatusColor(singleTask.status)}>{singleTask.status}</Text>;
    }

    return (
        <Box flexDirection="row" gap={1} marginLeft={2}>
            <Text color="gray" dimColor>└</Text>
            <ToolStatusDot status={status} />
            <Text color="gray" dimColor>{toolName}</Text>
            {summary}
            {duration && <Text color="gray" dimColor>{duration}</Text>}
        </Box>
    );
});
