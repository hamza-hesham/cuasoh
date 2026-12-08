import path from "path";
import { readFileSync } from "fs";
import { diffLines } from "diff";
import { resolveSessionPath } from "../guards/path-safety.js";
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
    action?: string;
    target?: string;
    summary?: string;
    warning?: string;
    destructive?: boolean;
    hasContent?: boolean;
    render: (props: { isExpanded: boolean }) => React.ReactNode;
};

type PreviewDiff = { oldContent: string; newContent: string };

function getDiffCounts(diffs: PreviewDiff[]) {
    let added = 0;
    let removed = 0;
    for (const { oldContent, newContent } of diffs) {
        for (const change of diffLines(oldContent, newContent)) {
            if (change.added) added += change.count ?? 0;
            if (change.removed) removed += change.count ?? 0;
        }
    }
    return { added, removed };
}

function getEditDiffs(value: unknown): PreviewDiff[] {
    let parsed = value;
    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return [{ oldContent: '', newContent: parsed as string }];
        }
    }
    const diffs = Array.isArray(parsed) ? parsed : [parsed];
    return diffs.filter((item): item is PreviewDiff =>
        item !== null && typeof item === 'object' &&
        typeof item.oldContent === 'string' && typeof item.newContent === 'string'
    );
}

export default function getToolPreview(tool: string, args: Record<string, any>): ToolPreview {
    try {
        const renderDefault = (content: string, lang: string) => ({ isExpanded }: { isExpanded: boolean }) => {
            if (!content) return null;
            const lines = content.split("\n");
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


        switch (tool) {
            case 'read_file': {
                const rangeInfo = args.startLine !== undefined || args.endLine !== undefined
                    ? ` (lines ${args.startLine ?? 1}-${args.endLine ?? 'end'})`
                    : '';
                return {
                    title: `Reading file: ${args.filePath}${rangeInfo}`,
                    action: 'Read file',
                    target: resolveSessionPath(args.filePath),
                    summary: rangeInfo.trim(),
                    hasContent: false,
                    render: () => null
                };
            }
            case 'list_directory':
                return {
                    title: `Listing directory: ${args.dirPath}`,
                    action: 'List directory',
                    target: resolveSessionPath(args.dirPath),
                    hasContent: false,
                    render: () => null
                };
            case 'grep': {
                const targetDir = args.directory || '.';
                return {
                    title: `Searching with grep in: ${targetDir}`,
                    action: 'Search files',
                    target: resolveSessionPath(targetDir),
                    summary: `Pattern: ${args.pattern || ''}`,
                    hasContent: false,
                    render: () => null
                };
            }
            case 'write_file': {
                const target = resolveSessionPath(args.filePath);
                const content = typeof args.content === 'string' ? args.content : '';
                const rawLang = path.extname(target).replace(/^\./, '');
                const ext = langs[rawLang as keyof typeof langs] || rawLang;
                const lineCount = getDiffCounts([{ oldContent: '', newContent: content }]).added;
                const lineSummary = `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
                let oldContent: string | undefined;
                let inspectionFailed = false;
                try {
                    oldContent = readFileSync(target, 'utf8');
                } catch (error) {
                    // Only a missing file is safe to describe as a new file.
                    inspectionFailed = (error as NodeJS.ErrnoException).code !== 'ENOENT';
                }
                if (oldContent !== undefined) {
                    const diffs = [{ oldContent, newContent: content }];
                    const { added, removed } = getDiffCounts(diffs);
                    const hasContent = added > 0 || removed > 0;
                    return {
                        title: `Writing to file: ${args.filePath}`,
                        action: 'Replace file',
                        target,
                        summary: `${lineSummary} · +${added} −${removed}`,
                        warning: 'Replaces existing file',
                        hasContent,
                        render: ({ isExpanded }) => hasContent
                            ? <DiffViewer diffs={diffs} ext={ext} isExpanded={isExpanded} />
                            : null
                    };
                }
                return {
                    title: `Writing to file: ${args.filePath}`,
                    action: inspectionFailed ? 'Write file' : 'Create file',
                    target,
                    summary: inspectionFailed ? lineSummary : `${lineSummary} · +${lineCount} −0`,
                    ...(inspectionFailed ? { warning: 'Unable to inspect existing file for replacement preview' } : {}),
                    hasContent: content.length > 0,
                    render: renderDefault(content, ext)
                };
            }
            case 'edit_file': {
                const rawLang = path.extname(args.filePath || "").replace(/^\./, "");
                const ext = langs[rawLang as keyof typeof langs] || rawLang;
                const diffs = getEditDiffs(args.diff);
                const { added, removed } = getDiffCounts(diffs);
                const hasContent = added > 0 || removed > 0;
                return {
                    title: `Editing file: ${args.filePath}`,
                    action: 'Edit file',
                    target: resolveSessionPath(args.filePath),
                    summary: `${diffs.length} ${diffs.length === 1 ? 'edit' : 'edits'} · +${added} −${removed}`,
                    hasContent,
                    render: ({ isExpanded }) => hasContent
                        ? <DiffViewer diffs={diffs} ext={ext} isExpanded={isExpanded} />
                        : null
                };
            }

            case 'create_directory':
                return {
                    title: `Creating directory: ${args.dirPath}`,
                    action: 'Create directory',
                    target: resolveSessionPath(args.dirPath),
                    hasContent: false,
                    render: () => null
                };

            case 'delete_file':
                return {
                    title: `Deleting file: ${args.filePath}`,
                    action: 'Delete file',
                    target: resolveSessionPath(args.filePath),
                    warning: 'Permanent deletion of file',
                    destructive: true,
                    hasContent: false,
                    render: () => null
                };
            case 'sub_agent':
            case 'dispatch_subagent':
                return {
                    title: `Dispatching Subagent: ${args.role || args.type || 'subagent'}${args.permissions ? ` [${args.permissions}]` : ''}`,
                    action: 'Dispatch subagent',
                    target: args.role || args.type || 'subagent',
                    summary: args.permissions || '',
                    hasContent: Boolean(args.prompt),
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
                    action: 'Get subagent results',
                    target: idList.length > 0 ? idList.join(', ') : String(args.ids || ''),
                    hasContent: false,
                    render: () => null
                };
            }

            case 'abort_subagent':
                return {
                    title: `Aborting Subagent: ${args.id || ''}`,
                    action: 'Abort subagent',
                    target: args.id || '',
                    hasContent: false,
                    render: () => null
                };

            case 'run_shell':
            case 'run_command': {
                const command = typeof args.command === 'string' ? args.command : (args.command ? String(args.command) : '');
                const cwdInfo = args.cwd ? ` [cwd: ${args.cwd}]` : '';
                const bgInfo = args.background ? ' (background)' : '';
                const cwd = typeof args.cwd === 'string' && args.cwd.trim()
                    ? resolveSessionPath(args.cwd.trim())
                    : process.cwd();
                return {
                    title: `Running shell${bgInfo}${cwdInfo}`,
                    action: 'Run shell command',
                    target: cwd,
                    summary: args.background === true ? 'Background' : args.background === false ? 'Foreground' : 'Auto-background',
                    hasContent: command.trim().length > 0,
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
                const actions: Record<string, string> = {
                    kill: 'Kill shell task',
                    send_input: 'Send input to shell task',
                    sendinput: 'Send input to shell task',
                    status: 'Check shell task',
                    check: 'Check shell task'
                };
                return {
                    title,
                    action: actions[action] || 'Manage shell task',
                    target: args.task_id || '',
                    hasContent: Boolean(args.input),
                    render: renderDefault(args.input ? `Input: ${args.input}` : "", "")
                };
            }
            case 'list_shell':
                return {
                    title: 'Listing shell tasks',
                    action: 'List shell tasks',
                    hasContent: false,
                    render: () => null
                };
            case 'ask_user': {
                let rawQuestions: any = args.questions;
                if (typeof rawQuestions === 'string') {
                    try { rawQuestions = JSON.parse(rawQuestions); } catch {}
                }
                if (rawQuestions && typeof rawQuestions === 'object' && !Array.isArray(rawQuestions)) {
                    rawQuestions = [rawQuestions];
                }
                const list = Array.isArray(rawQuestions) ? rawQuestions : [];
                const count = list.length;
                const firstQ = typeof list[0]?.question === 'string' ? list[0].question : '';
                return {
                    title: `Asking user (${count || 1} ${count === 1 ? 'question' : 'questions'})`,
                    action: 'Ask user',
                    ...(firstQ ? { summary: firstQ } : count > 0 ? { summary: `${count} question(s)` } : {}),
                    hasContent: false,
                    render: () => null
                };
            }
            default:
                return {
                    title: `Unknown tool: ${tool}`,
                    action: tool,
                    hasContent: false,
                    render: () => null
                };
        }
    } catch (error) {
        return {
            title: `Error getting tool preview: ${error}`,
            hasContent: true,
            render: () => <Text color="red">Error rendering preview</Text>
        };
    }
}