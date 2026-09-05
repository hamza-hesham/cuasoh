import path from "path";
import React, { useState } from "react";
import { Box, Text } from "ink";
import { Markdown } from "./Markdown/index.js";
import WaveText from "./ui/WaveText.js";
import { DiffViewer } from "./ui/DiffViewer.js";
import { useSession } from "../state/SessionProvider.js";

export const CompactionMessage = React.memo(function CompactionMessage({ summary, timestamp, model, compactedCount }: {
    summary: string;
    timestamp: string;
    model?: string;
    compactedCount: number;
}) {
    const [expanded, setExpanded] = useState(false);
    const timeString = timestamp
        ? new Date(timestamp).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })
        : "";

    const summaryLines = summary.split("\n");
    const previewLineCount = 5;
    const needsTruncation = summaryLines.length > previewLineCount;
    const displayedSummary = expanded
        ? summary
        : summaryLines.slice(0, previewLineCount).join("\n") + (needsTruncation ? "\n..." : "");

    return (
        <Box flexDirection="column" marginBottom={1}>
            <Box flexDirection="row" gap={1} justifyContent="center">
                <Text color="gray">{"─".repeat(3)}</Text>
                <Text color="magenta" bold>⟐ Conversation Compacted</Text>
                <Text color="gray">{"─".repeat(3)}</Text>
            </Box>
            <Box flexDirection="row" gap={1} justifyContent="center">
                <Text color="blackBright">{compactedCount} messages summarized</Text>
                {model && <Text color="blackBright">· {model}</Text>}
                {timeString && <Text color="blackBright">· {timeString}</Text>}
            </Box>
            <Box
                flexDirection="column"
                paddingX={1}
                marginTop={1}
                borderLeft
                borderTop={false}
                borderBottom={false}
                borderRight={false}
                borderColor="magenta"
                borderStyle="bold"
            >
                <Text color="gray" wrap="wrap">{displayedSummary}</Text>
                {needsTruncation && (
                    <Text color="blackBright" italic>
                        {expanded ? "(collapse with /compact-info)" : `(${summaryLines.length - previewLineCount} more lines)`}
                    </Text>
                )}
            </Box>
        </Box>
    );
});

export const UserMessage = React.memo(
    function UserMessage({ content, metadata }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined }) {
        const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : "";
        return (
            <Box flexDirection="column" marginBottom={1}>
                <Box flexDirection="row" gap={1}>
                    <Text color="blue" bold>You:</Text>
                    {timeString && <Text color="blackBright">{timeString}</Text>}
                </Box>
                <Text wrap="wrap">{content}</Text>
            </Box>
        );
    },
    (prevProps, nextProps) => {
        return (
            prevProps.content === nextProps.content &&
            prevProps.metadata?.time === nextProps.metadata?.time &&
            prevProps.metadata?.model === nextProps.metadata?.model &&
            prevProps.metadata?.duration === nextProps.metadata?.duration
        );
    }
);

export const AssistantMessage = React.memo(
    function AssistantMessage({ content, metadata, provider, thinking, isStreaming }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined; provider?: string; thinking?: string | undefined; isStreaming?: boolean }) {
        const labelItems = [provider, metadata?.model].filter(Boolean);
        if (metadata?.duration) {
            labelItems.push(`${(metadata.duration / 1000).toFixed(1)}s`);
        }
        const label = labelItems.join(" · ");
        const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" });

        return (
            <Box flexDirection="column" marginBottom={1}>
                {thinking && (
                    <Box flexDirection="column" paddingX={1} borderLeft borderTop={false} borderBottom={false} borderRight={false} borderColor="gray" borderStyle="bold" >
                        <Text color="grey">{thinking}</Text>
                    </Box>
                )}

                <Box paddingX={1} paddingY={1}>
                    <Markdown md={content} />
                </Box>

                <Box flexDirection="row" gap={1}>
                    <Text color="blackBright">{label}</Text>
                    <Text color="blackBright">{timeString}</Text>
                </Box>
            </Box>
        );
    },
    (prevProps, nextProps) => {
        return (
            prevProps.content === nextProps.content &&
            prevProps.thinking === nextProps.thinking &&
            prevProps.isStreaming === nextProps.isStreaming &&
            prevProps.provider === nextProps.provider &&
            prevProps.metadata?.time === nextProps.metadata?.time &&
            prevProps.metadata?.model === nextProps.metadata?.model &&
            prevProps.metadata?.duration === nextProps.metadata?.duration
        );
    }
);

export const CommandMessage = React.memo(
    function CommandMessage({ content, metadata }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined }) {
        const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" });
        return (
            <Box flexDirection="column" marginBottom={1}>
                <Box
                    borderLeft borderBottom={false} borderRight={false} borderTop={false}
                    borderStyle={"bold"}
                    borderColor={"green"}
                    paddingX={1} paddingY={0}>
                    <Text color="green" wrap="wrap">{content}</Text>
                </Box>
                <Box flexDirection="row" gap={1}>
                    <Text color="blackBright">System</Text>
                    <Text color="blackBright">{timeString}</Text>
                </Box>
            </Box>
        );
    },
    (prevProps, nextProps) => {
        return (
            prevProps.content === nextProps.content &&
            prevProps.metadata?.time === nextProps.metadata?.time &&
            prevProps.metadata?.model === nextProps.metadata?.model &&
            prevProps.metadata?.duration === nextProps.metadata?.duration
        );
    }
);

function UpdateTaskToolMessage({ id, updates, toolName }: { id?: string; updates?: any; toolName: string }) {
    const { session } = useSession();
    const task = session.tasks.find((t: any) => t.id === id);
    let parsedUpdates: any = {};
    try {
        parsedUpdates = typeof updates === 'string' ? JSON.parse(updates) : updates;
    } catch (e) {}
    return (
        <Box gap={1} flexDirection="row">
            <Text color={"cyan"} bold>
                {toolName}
            </Text>
            <Text>
                {task?.name || id} <Text color="gray">-&gt;</Text> {parsedUpdates?.status || 'updated'}
            </Text>
        </Box>
    );
}

export const ToolMessage = React.memo(
    function ToolMessage({ toolName, args, isExpanded = false }: { toolName: string; args: Record<string, any>; isExpanded?: boolean }) {


    switch (toolName) {
        case 'sub_agent':
        case 'dispatch_subagent':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        [{args.role || args.type || 'subagent'}]{args.permissions ? <Text color="gray"> ({args.permissions})</Text> : ''}
                    </Text>
                </Box>
            )
        case 'get_subagent_results': {
            let idList: string[] = [];
            try {
                idList = typeof args.ids === 'string' ? JSON.parse(args.ids) : (Array.isArray(args.ids) ? args.ids : []);
            } catch (e) {
                if (args.ids) idList = [String(args.ids)];
            }
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {idList.length > 0 ? idList.join(', ') : (typeof args.ids === 'string' ? args.ids : '')}
                    </Text>
                </Box>
            )
        }
        case 'abort_subagent':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.id}
                    </Text>
                </Box>
            )
        case 'update_task':
            return <UpdateTaskToolMessage id={args.id} updates={args.updates} toolName={toolName} />;
        case 'create_task':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.name}
                    </Text>
                </Box>
            )
        case 'get_tasks':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                </Box>
            )
        case 'grep':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        "{args.pattern}"
                    </Text>
                </Box>
            )
        case 'switch_agent_mode':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.mode}
                    </Text>
                </Box>
            )
        case 'write_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.filePath}
                    </Text>
                </Box>
            )
        case 'append_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.filePath}
                    </Text>
                </Box>
            )
        case 'create_directory':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.dirPath}
                    </Text>
                </Box>
            )
        case 'delete_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.filePath}
                    </Text>
                </Box>
            )
        case 'run_command':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.command}
                    </Text>
                </Box>
            )
        case 'read_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.filePath}
                    </Text>
                    {args.startLine && args.endLine && (
                        <Text>
                            #L{args.startLine}-{args.endLine}
                        </Text>
                    )}
                </Box>
            )
        case 'list_directory':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.dirPath}
                    </Text>
                </Box>
            )
        case 'edit_file': {
            const ext = path.extname(args.filePath || "").replace(/^\./, "");
            
            let removeDiffCount = 0;
            let addDiffCount = 0;
            try {
                const diffs = typeof args.diff === 'string' ? JSON.parse(args.diff) : args.diff;
                if (Array.isArray(diffs)) {
                    for (const d of diffs) {
                        if (d && typeof d === 'object') {
                            const oldLines = d.oldContent ? d.oldContent.split("\n").length : 0;
                            const newLines = d.newContent ? d.newContent.split("\n").length : 0;
                            removeDiffCount += oldLines;
                            addDiffCount += newLines;
                        }
                    }
                }
            } catch (e) {
                // Ignore any error and default to 0
            }

            return (
                <Box gap={1} flexDirection="column">
                    <Box gap={1} flexDirection="row">
                        <Text color={"cyan"} bold>
                            {toolName}
                        </Text>
                        <Text>
                            {args.filePath}
                        </Text>
                        {!isExpanded && (
                            <>
                                <Text color="green">
                                    + {addDiffCount}
                                </Text>
                                <Text color="red">
                                    - {removeDiffCount}
                                </Text>
                            </>
                        )}
                    </Box>
                    {isExpanded && (
                        <Box paddingLeft={2}>
                            <DiffViewer diffs={args.diff} ext={ext} isExpanded={isExpanded} />
                        </Box>
                    )}
                </Box>
            )
        }
        default:
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {JSON.stringify(args)}
                    </Text>
                </Box>
            )
    }
}, (prevProps, nextProps) => {
    if (prevProps.toolName !== nextProps.toolName || prevProps.isExpanded !== nextProps.isExpanded) {
        return false;
    }
    if (prevProps.args === nextProps.args) return true;
    const prevKeys = Object.keys(prevProps.args || {});
    const nextKeys = Object.keys(nextProps.args || {});
    if (prevKeys.length !== nextKeys.length) return false;
    return prevKeys.every(k => prevProps.args[k] === nextProps.args[k]);
});