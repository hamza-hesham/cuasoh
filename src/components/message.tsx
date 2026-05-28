import { Box, Text } from "ink";
import { Markdown } from "./Markdown/index.js";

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

export function AssistantMessage({ content, metadata, provider }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined; provider?: string }) {
    const labelItems = [provider, metadata?.model].filter(Boolean);
    if (metadata?.duration) {
        labelItems.push(`${(metadata.duration / 1000).toFixed(1)}s`);
    }
    const label = labelItems.join(" · ");
    const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" });

    return (
        <Box flexDirection="column" marginBottom={1}>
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


export function ToolMessage({ toolName, args }: { toolName: string, args: Record<string, string> }) {
    switch (toolName) {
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