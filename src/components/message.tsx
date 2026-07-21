import path from "path";
import { Box, Text } from "ink";
import { Markdown } from "./Markdown/index.js";
import WaveText from "./ui/WaveText.js";
import { DiffViewer } from "./ui/DiffViewer.js";
import { useSession } from "../state/SessionProvider.js";

export function UserMessage({ content, metadata }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined }) {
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
}

export function AssistantMessage({ content, metadata, provider, thinking, isStreaming }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined; provider?: string; thinking?: string | undefined; isStreaming?: boolean }) {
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
}

export function CommandMessage({ content, metadata }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined }) {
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
}


export function ToolMessage({ toolName, args, isExpanded = false }: { toolName: string, args: Record<string, any>, isExpanded?: boolean }) {
    const { session } = useSession();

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
        case 'update_task': {
            const task = session.tasks.find((t: any) => t.id === args.id);
            let updates: any = {};
            try {
                updates = typeof args.updates === 'string' ? JSON.parse(args.updates) : args.updates;
            } catch (e) {}
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={"cyan"} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {task?.name || args.id} <Text color="gray">-&gt;</Text> {updates?.status || 'updated'}
                    </Text>
                </Box>
            )
        }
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
}