import path from "path";
import React from "react";
import { Box, Text } from "ink";
import { getHighlightedCode } from "../../components/Markdown/highlight.js";
import { DiffViewer } from "../../components/ui/DiffViewer.js";

const langs = {
    "js": "javascript",
    "tsx": "tsx",
    "ts": "typescript",
    "json": "json",
    "html": "html",
    "css": "css",
    "py": "python",
    "sh": "bash",
    "md": "markdown"
};

export type ToolPreview = {
    title: string;
    render: (props: { isExpanded: boolean }) => React.ReactNode;
};

export default function getToolPreview(tool: string, args: Record<string, any>): ToolPreview {
    try {
        const renderDefault = (content: string, lang: string) => ({ isExpanded }: { isExpanded: boolean }) => {
            const lines = (content || "").split("\n");
            const hasMore = lines.length > 50;
            const displayContent = (isExpanded || !hasMore)
                ? content
                : lines.slice(0, 50).join("\n");
            const rawLang = (lang || "").replace(/^\./, "");
            const ext = langs[rawLang as keyof typeof langs] || rawLang;

            return (
                <Box flexDirection="column" gap={1}>
                    <Box paddingX={1}>
                        <Text wrap="wrap">{getHighlightedCode(displayContent || "", ext)}</Text>
                    </Box>
                    {hasMore && !isExpanded && (
                        <Box>
                            <Text dimColor>... and {lines.length - 50} more lines. Press Ctrl+O to expand.</Text>
                        </Box>
                    )}
                    {isExpanded && lines.length > 50 && (
                        <Box>
                            <Text dimColor>Press Ctrl+O to collapse back to chat.</Text>
                        </Box>
                    )}
                </Box>
            );
        };

        const lines = args.content?.split('\n');
        switch (tool) {
            case 'write_file':
                return {
                    title: `Writing to file: ${args.filePath}`,
                    render: renderDefault(lines?.join('\n') || "", path.extname(args.filePath || ""))
                };
            case 'edit_file': {
                const rawLang = path.extname(args.filePath || "").replace(/^\./, "");
                const ext = langs[rawLang as keyof typeof langs] || rawLang;
                return {
                    title: `Editing file: ${args.filePath}`,
                    render: ({ isExpanded }) => (
                        <DiffViewer diffs={args.diff} ext={ext} isExpanded={isExpanded} />
                    )
                };
            }

            case 'create_directory':
                return {
                    title: `Creating directory: ${args.dirPath}`,
                    render: renderDefault("", "")
                };

            case 'delete_file':
                return {
                    title: `Deleting file: ${args.filePath}`,
                    render: renderDefault("", "")
                };
            case 'sub_agent':
            case 'dispatch_subagent':
                return {
                    title: `Dispatching Subagent: ${args.role || args.type || 'subagent'}${args.permissions ? ` [${args.permissions}]` : ''}`,
                    render: renderDefault(args.prompt || "", "md")
                };

            case 'get_subagent_results': {
                let idList: string[] = [];
                try {
                    idList = typeof args.ids === 'string' ? JSON.parse(args.ids) : (Array.isArray(args.ids) ? args.ids : []);
                } catch (e) {
                    if (args.ids) idList = [String(args.ids)];
                }
                return {
                    title: `Getting Subagent Results`,
                    render: renderDefault(idList.length > 0 ? `Subagent IDs:\n${idList.map((id: string) => `- ${id}`).join('\n')}` : `Subagent IDs: ${args.ids || ''}`, "")
                };
            }

            case 'abort_subagent':
                return {
                    title: `Aborting Subagent: ${args.id || ''}`,
                    render: renderDefault(`Subagent ID: ${args.id || ''}`, "")
                };

            case 'run_shell':
            case 'run_command': {
                const command = typeof args.command === 'string' ? args.command : (args.command ? String(args.command) : '');
                const cwdInfo = args.cwd ? ` [cwd: ${args.cwd}]` : '';
                const bgInfo = args.background ? ' (background)' : '';
                return {
                    title: `Running shell${bgInfo}${cwdInfo}`,
                    render: renderDefault(command.trim(), "bash")
                };
            }
            case 'manage_shell': {
                const action = args.action || 'status';
                let title = `Managing shell task: ${args.task_id || ''}`;
                if (action === 'kill') {
                    title = `Killing shell task: ${args.task_id || ''}`;
                } else if (action === 'send_input' || action === 'sendinput') {
                    title = `Sending input to shell task: ${args.task_id || ''}`;
                } else if (action === 'status' || action === 'check') {
                    title = `Checking shell task: ${args.task_id || ''}`;
                }
                return {
                    title,
                    render: renderDefault(args.input ? `Input: ${args.input}` : "", "")
                };
            }
            case 'list_shell':
                return {
                    title: 'Listing shell tasks',
                    render: renderDefault("", "")
                };
            default:
                return {
                    title: `Unknown tool: ${tool}`,
                    render: renderDefault("", "")
                };
        }
    } catch (error) {
        return {
            title: `Error getting tool preview: ${error}`,
            render: () => <Text color="red">Error rendering preview</Text>
        };
    }
}