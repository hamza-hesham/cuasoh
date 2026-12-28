import path from "path";
import React from "react";
import { Box, Text } from "ink";
import { Markdown } from "./Markdown/index.js";
import os from "os";
import { DiffViewer } from "./ui/DiffViewer.js";
import { getDiffCounts, getEditDiffs } from "../tools/utils/getToolPreview.js";
import { getHighlightedCode } from "./Markdown/highlight.js";
import { APP_VERSION, APP_NAME } from "../constants/defaults.js";
import { COLORS, themeStore } from "../constants/theme.js";
import { ASCII_ART, CROISSANT_PALETTE, CROISSANT_PIXELS, CROISSANT_SHIMMER_MAP } from "../constants/asciiArt.js";
import { getStartupEnv } from "../helpers/startupEnv.js";
import { ToolStatusDot, type ToolStatus } from "./ui/ToolStatusDot.js";
import type { Task, TaskStatus } from "../helpers/types.js";
import {
    isDeleteTaskToolName,
    isTaskToolName,
    isUpdateTaskToolName,
    parseStringArrayArg,
    parseTaskArrayArg,
    summarizeTasks,
    taskStatusColor,
} from "./taskFormat.js";
import { formatChars, formatToolDetailLine, formatToolResultSummary } from "./toolSummary.js";

function getShadedCharStyle(char: string, gleam = false): { color?: string; bold?: boolean; dimColor?: boolean } {
    switch (char) {
        case '█':
            return { color: gleam ? COLORS.shimmer : COLORS.highlight, bold: true };
        case '▓':
            return { color: gleam ? COLORS.focus : COLORS.focus, bold: true };
        case '▒':
            return { color: gleam ? COLORS.focus : COLORS.border };
        case '░':
            return { color: gleam ? COLORS.border : COLORS.border };
        default:
            return {};
    }
}

function formatPath(fullPath: string): string {
    const home = os.homedir();
    if (fullPath.startsWith(home)) {
        return '~' + fullPath.slice(home.length);
    }
    return fullPath;
}

function truncateMiddle(str: string, maxLength: number): string {
    if (str.length <= maxLength) return str;
    const half = Math.floor((maxLength - 3) / 2);
    return str.slice(0, half) + '...' + str.slice(str.length - half);
}

function resolveCroissantPixelHex(key: string, gleam: boolean): string | undefined {
    if (key === '.') return undefined;
    if (gleam) {
        const shimmer = CROISSANT_SHIMMER_MAP[key];
        if (shimmer) {
            return shimmer.startsWith('#') ? shimmer : CROISSANT_PALETTE[shimmer];
        }
    }
    return CROISSANT_PALETTE[key];
}

export const SHIMMER_DURATION_MS = 15_000;

function useThemeCacheKey(): string {
    return React.useSyncExternalStore(
        themeStore.subscribe,
        themeStore.getSnapshot,
        themeStore.getSnapshot,
    ).cacheKey;
}

export const ShadedAsciiArt = React.memo(function ShadedAsciiArt({
    content,
    shimmerDurationMs = SHIMMER_DURATION_MS,
}: {
    content: string;
    shimmerDurationMs?: number | undefined;
}) {
    useThemeCacheKey();
    const isCroissant = content === ASCII_ART;
    const lines = React.useMemo(() => content.split('\n'), [content]);
    const [phase, setPhase] = React.useState(0);
    const [shimmerActive, setShimmerActive] = React.useState(shimmerDurationMs > 0);

    React.useEffect(() => {
        if (shimmerDurationMs <= 0) {
            setShimmerActive(false);
            return;
        }
        setShimmerActive(true);
        const intervalId = setInterval(() => {
            setPhase((prev) => prev + 0.35);
        }, 180);
        const timeoutId = setTimeout(() => {
            clearInterval(intervalId);
            setShimmerActive(false);
        }, shimmerDurationMs);
        return () => {
            clearInterval(intervalId);
            clearTimeout(timeoutId);
        };
    }, [shimmerDurationMs]);

    if (isCroissant) {
        const rowPairs = Math.ceil(CROISSANT_PIXELS.length / 2);
        return (
            <Box flexDirection="column" flexShrink={0}>
                {Array.from({ length: rowPairs }, (_, pairIdx) => {
                    const y = pairIdx * 2;
                    const topRow = CROISSANT_PIXELS[y] ?? '';
                    const botRow = CROISSANT_PIXELS[y + 1] ?? '';
                    const width = Math.max(topRow.length, botRow.length);
                    const chunks: Array<{ text: string; fg?: string; bg?: string }> = [];

                    for (let x = 0; x < width; x++) {
                        const top = topRow[x] ?? '.';
                        const bot = botRow[x] ?? '.';
                        const gleam = shimmerActive && Math.sin(y * 0.28 + x * 0.20 - phase) > 0.84;
                        const topHex = resolveCroissantPixelHex(top, gleam);
                        const botHex = resolveCroissantPixelHex(bot, gleam);

                        let ch = ' ';
                        let fg: string | undefined;
                        let bg: string | undefined;

                        if (top !== '.' && bot === '.') {
                            ch = '▀';
                            fg = topHex;
                        } else if (top === '.' && bot !== '.') {
                            ch = '▄';
                            fg = botHex;
                        } else if (top !== '.' && bot !== '.') {
                            if (top === bot) {
                                ch = '█';
                                fg = topHex;
                            } else {
                                ch = '▀';
                                fg = topHex;
                                bg = botHex;
                            }
                        }

                        const last = chunks[chunks.length - 1];
                        if (last && last.fg === fg && last.bg === bg) {
                            last.text += ch;
                        } else {
                            chunks.push({
                                text: ch,
                                ...(fg ? { fg } : {}),
                                ...(bg ? { bg } : {}),
                            });
                        }
                    }

                    return (
                        <Text key={pairIdx}>
                            {chunks.map((chunk, i) => (
                                <Text
                                    key={i}
                                    {...(chunk.fg ? { color: chunk.fg } : {})}
                                    {...(chunk.bg ? { backgroundColor: chunk.bg } : {})}
                                >
                                    {chunk.text}
                                </Text>
                            ))}
                        </Text>
                    );
                })}
            </Box>
        );
    }

    return (
        <Box flexDirection="column" flexShrink={0}>
            {lines.map((line, lineIdx) => {
                const chunks: Array<{ text: string; char: string; gleam: boolean }> = [];
                for (let colIdx = 0; colIdx < line.length; colIdx++) {
                    const ch = line[colIdx]!;
                    const gleam = shimmerActive && ch !== ' ' && Math.sin(lineIdx * 0.45 + colIdx * 0.22 - phase) > 0.78;
                    const last = chunks[chunks.length - 1];
                    if (last && last.char === ch && last.gleam === gleam) {
                        last.text += ch;
                    } else {
                        chunks.push({ text: ch, char: ch, gleam });
                    }
                }
                return (
                    <Text key={lineIdx}>
                        {chunks.map((chunk, i) => (
                            <Text key={i} {...getShadedCharStyle(chunk.char, chunk.gleam)}>
                                {chunk.text}
                            </Text>
                        ))}
                    </Text>
                );
            })}
        </Box>
    );
});

export function resetWelcomeMessageCache() {
    // Retained as a no-op for backwards compatibility; WelcomeMessage is stateless.
}

function getEffectiveWidth(width?: number): number {
    return width ?? (typeof process !== 'undefined' ? process.stdout?.columns : undefined) ?? 80;
}

function getEffectiveHeight(height?: number): number {
    return height ?? (typeof process !== 'undefined' ? process.stdout?.rows : undefined) ?? 24;
}

export const ASCII_ART_MIN_WIDTH = 80;
export const ASCII_ART_MIN_HEIGHT = 16;

const WELCOME_SHORTCUTS = [
    { key: '/', label: 'Commands' },
    { key: 'Tab', label: 'Mode' },
    { key: 'Shift+Tab', label: 'Effort' },
    { key: 'Ctrl+O', label: 'Details' },
] as const;

export const WelcomeMessage = React.memo(
    function WelcomeMessage({
        content = ASCII_ART,
        model,
        provider,
        rootPath,
        terminalWidth: propWidth,
        terminalHeight: propHeight,
    }: {
        content?: string | undefined;
        model?: string | undefined;
        provider?: string | undefined;
        rootPath?: string | undefined;
        terminalWidth?: number | undefined;
        terminalHeight?: number | undefined;
    }) {
        useThemeCacheKey();
        const terminalWidth = getEffectiveWidth(propWidth);
        const terminalHeight = getEffectiveHeight(propHeight);
        const showAsciiArt = terminalWidth >= ASCII_ART_MIN_WIDTH && terminalHeight >= ASCII_ART_MIN_HEIGHT;

        const env = getStartupEnv();
        const effectiveRoot = rootPath || process.cwd();
        const isStartupRoot = !rootPath || path.resolve(rootPath) === path.resolve(process.cwd());
        const gitBranch = isStartupRoot ? (env?.gitBranch ?? null) : null;
        const unstagedCount = isStartupRoot ? (env?.unstagedCount ?? 0) : 0;

        const branchLabel = gitBranch ? ` (${gitBranch}${unstagedCount > 0 ? ` · ${unstagedCount} modified` : ''})` : '';
        const artWidth = CROISSANT_PIXELS[0]?.length ?? 20;
        const cardInnerWidth = Math.max(24, terminalWidth - (showAsciiArt ? artWidth + 6 : 4));
        const maxPathLen = Math.max(16, cardInnerWidth - branchLabel.length);
        const displayPath = truncateMiddle(formatPath(effectiveRoot), maxPathLen);

        const card = (
            <Box
                flexDirection="column"
                flexShrink={1}
                paddingX={1}
                paddingY={0}
            >
                <Box flexDirection="row" columnGap={1} alignItems="center">
                    <Text bold color={COLORS.build}>{APP_NAME}</Text>
                    <Text color={COLORS.muted}>v{APP_VERSION}</Text>
                </Box>
                <Box height={1} />
                {model && (
                    <Text wrap="truncate-end">
                        <Text>{model}</Text>
                        {provider && <Text color={COLORS.muted}> · {provider}</Text>}
                    </Text>
                )}
                <Text wrap="truncate-end">
                    <Text color={COLORS.muted}>{displayPath}</Text>
                    {gitBranch && (
                        <Text color={COLORS.meta}>
                            {branchLabel}
                        </Text>
                    )}
                </Text>
                <Box height={1} />
                <Box flexDirection="row" columnGap={2} rowGap={0} flexWrap="wrap">
                    {WELCOME_SHORTCUTS.map(({ key, label }) => (
                        <Box key={key} flexDirection="row" flexShrink={0}>
                            <Text bold>{key}</Text>
                            <Text color={COLORS.muted}> {label}</Text>
                        </Box>
                    ))}
                </Box>
            </Box>
        );

        if (!showAsciiArt) {
            return (
                <Box flexDirection="column" alignItems="flex-start" marginBottom={1}>
                    {card}
                </Box>
            );
        }

        return (
            <Box flexDirection="row" columnGap={2} marginBottom={1}>
                <ShadedAsciiArt content={content} />
                {card}
            </Box>
        );
    },
    (prevProps, nextProps) =>
        prevProps.content === nextProps.content &&
        prevProps.model === nextProps.model &&
        prevProps.provider === nextProps.provider &&
        prevProps.rootPath === nextProps.rootPath &&
        getEffectiveWidth(prevProps.terminalWidth) === getEffectiveWidth(nextProps.terminalWidth) &&
        getEffectiveHeight(prevProps.terminalHeight) === getEffectiveHeight(nextProps.terminalHeight)
);

export const AsciiArtMessage = WelcomeMessage;


export const CompactionMessage = React.memo(function CompactionMessage({ summary, timestamp, model, compactedCount }: {
    summary: string;
    timestamp: string;
    model?: string;
    compactedCount: number;
}) {
    useThemeCacheKey();
    const timeString = timestamp
        ? new Date(timestamp).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })
        : "";

    const summaryLines = summary.split("\n");
    const previewLineCount = 5;
    const needsTruncation = summaryLines.length > previewLineCount;
    const displayedSummary =
        summaryLines.slice(0, previewLineCount).join("\n") + (needsTruncation ? "\n..." : "");

    return (
        <Box flexDirection="column" marginBottom={1}>
            <Box flexDirection="row" gap={1} justifyContent="center">
                <Text color={COLORS.border}>{"─".repeat(3)}</Text>
                <Text color={COLORS.meta} bold>⟐ Conversation Compacted</Text>
                <Text color={COLORS.border}>{"─".repeat(3)}</Text>
            </Box>
            <Box flexDirection="row" gap={1} justifyContent="center">
                <Text color={COLORS.muted}>{compactedCount} messages summarized</Text>
                {model && <Text color={COLORS.muted}>· {model}</Text>}
                {timeString && <Text color={COLORS.muted}>· {timeString}</Text>}
            </Box>
            <Box
                flexDirection="column"
                paddingX={1}
                marginTop={1}
                borderLeft
                borderTop={false}
                borderBottom={false}
                borderRight={false}
                borderColor={COLORS.meta}
                borderStyle="bold"
            >
                <Text color="gray" wrap="wrap">{displayedSummary}</Text>
                {needsTruncation && (
                    <Text color="blackBright" italic>
                        {`(${summaryLines.length - previewLineCount} more lines)`}
                    </Text>
                )}
            </Box>
        </Box>
    );
});

export const UserMessage = React.memo(
    function UserMessage({ content, metadata }: { content: string; metadata?: { time?: string; model?: string; duration?: number } | undefined }) {
        useThemeCacheKey();
        const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : "";
        const displayContent = React.useMemo(() => (content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'), [content]);
        return (
            <Box flexDirection="column" marginBottom={1}>
                <Box flexDirection="row" gap={1}>
                    <Text color={COLORS.build} bold>You:</Text>
                    {timeString && <Text color={COLORS.muted}>{timeString}</Text>}
                </Box>
                <Text wrap="wrap">{displayContent}</Text>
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

export interface AssistantFooterProps {
    metadata?: { time?: string; model?: string; duration?: number } | undefined;
    provider?: string | undefined;
    turnDurationMs?: number | undefined;
    marginBottom?: number | undefined;
}

export const AssistantFooter = React.memo(function AssistantFooter({
    metadata,
    provider,
    turnDurationMs,
    marginBottom = 0,
}: AssistantFooterProps) {
    useThemeCacheKey();
    const labelItems = [provider, metadata?.model].filter(Boolean);
    const displayDurationMs = turnDurationMs ?? metadata?.duration;
    if (displayDurationMs != null && displayDurationMs > 0) {
        labelItems.push(`${(displayDurationMs / 1000).toFixed(1)}s`);
    }
    const timeString = (metadata?.time ? new Date(metadata.time) : new Date()).toLocaleString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
    });

    return (
        <Box flexDirection="row" gap={1} marginBottom={marginBottom}>
            <Text color={COLORS.muted}>{labelItems.join(" · ")}</Text>
            <Text color={COLORS.muted}>{timeString}</Text>
        </Box>
    );
});

export interface AssistantMessageProps {
    content: string;
    metadata?: { time?: string; model?: string; duration?: number } | undefined;
    provider?: string;
    thinking?: string | undefined;
    isExpanded?: boolean;
    showFooter?: boolean;
    marginTop?: boolean;
    marginBottom?: boolean;
}

export const AssistantMessage = React.memo(
    function AssistantMessage({ content, metadata, provider, thinking, isExpanded = false, showFooter = true, marginTop = false, marginBottom }: AssistantMessageProps) {
        useThemeCacheKey();

        const trimmedThinking = thinking?.trim();
        const thinkingLines = React.useMemo(
            () => (trimmedThinking ? trimmedThinking.split("\n").filter((l) => l.trim().length > 0) : []),
            [trimmedThinking]
        );
        const lineCount = thinkingLines.length;
        const firstLinePreview = React.useMemo(() => {
            if (!thinkingLines.length) return "";
            const first = thinkingLines[0]!.replace(/^#+\s*/, "").trim();
            return first.length > 60 ? first.slice(0, 57) + "..." : first;
        }, [thinkingLines]);
        const isStreaming = !metadata?.duration && !content;
        const hasThinking = Boolean(trimmedThinking && trimmedThinking.length > 0);
        const hasContent = Boolean(content && content.trim().length > 0);
        const outerMarginBottom = marginBottom !== undefined ? (marginBottom ? 1 : 0) : (showFooter ? 1 : 0);

        return (
            <Box flexDirection="column" marginTop={marginTop ? 1 : 0} marginBottom={outerMarginBottom}>
                {hasThinking && (
                    <Box
                        flexDirection="column"
                        borderLeft
                        borderTop={false}
                        borderBottom={false}
                        borderRight={false}
                        borderColor="gray"
                        borderStyle="bold"
                        paddingLeft={1}
                        marginBottom={1}
                    >
                        {isExpanded ? (
                            <>
                                <Box flexDirection="row" gap={1} marginBottom={1}>
                                    <Text color="gray">▾</Text>
                                    <Text color="gray" bold>Thought Process</Text>
                                    {lineCount > 0 && (
                                        <Text color="blackBright">
                                            ({lineCount} {lineCount === 1 ? "line" : "lines"})
                                        </Text>
                                    )}
                                </Box>
                                <Text color="grey">{trimmedThinking}</Text>
                                <Box marginTop={1}>
                                    <Text color="blackBright" italic>
                                        Press <Text bold>Ctrl+O</Text> to collapse thinking.
                                    </Text>
                                </Box>
                            </>
                        ) : (
                            <Box flexDirection="row" gap={1} flexWrap="wrap">
                                <Text color="gray">▸</Text>
                                <Text color="blackBright" bold>
                                    {isStreaming ? "Folding layers…" : "Thought"}
                                </Text>
                                {lineCount > 0 && (
                                    <Text color="blackBright">
                                        ({lineCount} {lineCount === 1 ? "line" : "lines"})
                                    </Text>
                                )}
                                {firstLinePreview && (
                                    <Text color="gray" italic>
                                        "{firstLinePreview}"
                                    </Text>
                                )}
                                <Text color="blackBright">·</Text>
                                <Text color="blackBright">
                                    Press <Text bold>Ctrl+O</Text> to expand
                                </Text>
                            </Box>
                        )}
                    </Box>
                )}

                {hasContent && (
                    <Box>
                        <Markdown md={content} />
                    </Box>
                )}

                {showFooter && <AssistantFooter metadata={metadata} provider={provider} />}
            </Box>
        );
    },
    (prevProps, nextProps) =>
        prevProps.content === nextProps.content &&
        prevProps.thinking === nextProps.thinking &&
        prevProps.isExpanded === nextProps.isExpanded &&
        prevProps.showFooter === nextProps.showFooter &&
        prevProps.marginTop === nextProps.marginTop &&
        prevProps.marginBottom === nextProps.marginBottom &&
        prevProps.provider === nextProps.provider &&
        prevProps.metadata?.time === nextProps.metadata?.time &&
        prevProps.metadata?.model === nextProps.metadata?.model &&
        prevProps.metadata?.duration === nextProps.metadata?.duration
);

export type CommandMessageVariant = "info" | "success" | "warning" | "error";

export interface CommandMessageMetadata {
    time?: string;
    model?: string;
    duration?: number;
    commandType?: CommandMessageVariant;
    commandLabel?: string;
}

export function resolveCommandVariant(content: string, explicit?: CommandMessageVariant): CommandMessageVariant {
    if (explicit) return explicit;
    const trimmed = content.trim();
    if (/^(Error:|Failed\b|Unknown command\b|Directory not found\b|Usage:)/i.test(trimmed)) {
        return "error";
    }
    if (/^(No models available|Model ".*" does not support|Directory is already)/i.test(trimmed)) {
        return "warning";
    }
    if (/\b(set to|enabled|disabled|Added allowed|Removed allowed|Cleared all|compacted|started)\b/i.test(trimmed)) {
        return "success";
    }
    return "info";
}

function getCommandVariantStyle(variant: CommandMessageVariant): { color: string; icon: string; title: string } {
    switch (variant) {
        case "info":
            return { color: COLORS.focus, icon: "\u25c6", title: "System" };
        case "success":
            return { color: COLORS.plan, icon: "\u2713", title: "System" };
        case "warning":
            return { color: COLORS.focus, icon: "!", title: "System \u00b7 Notice" };
        case "error":
            return { color: COLORS.danger, icon: "\u2717", title: "System \u00b7 Error" };
    }
}

export const CommandMessage = React.memo(
    function CommandMessage({ content, metadata }: { content: string; metadata?: CommandMessageMetadata | undefined }) {
        useThemeCacheKey();
        const timeString = metadata?.time
            ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" })
            : new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" });
        const variant = resolveCommandVariant(content, metadata?.commandType);
        const theme = getCommandVariantStyle(variant);
        const normalized = (content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const lines = normalized.split("\n");
        while (lines.length > 1 && lines[lines.length - 1]!.trim().length === 0) {
            lines.pop();
        }
        const bodyColor = variant === "error" ? COLORS.danger : undefined;

        return (
            <Box flexDirection="column" marginBottom={1}>
                <Box flexDirection="row" gap={1} flexWrap="wrap">
                    <Text color={theme.color} bold>{theme.icon}</Text>
                    {metadata?.commandLabel ? (
                        <>
                            <Text color={theme.color} bold>{metadata.commandLabel}</Text>
                            <Text color="gray">{"\u00b7"} {theme.title}</Text>
                        </>
                    ) : (
                        <Text color={theme.color} bold>{theme.title}</Text>
                    )}
                    <Text color={COLORS.muted}>{"\u00b7"} {timeString}</Text>
                </Box>
                <Box flexDirection="column">
                    {lines.map((line, idx) => {
                        const isLast = idx === lines.length - 1;
                        const glyph = isLast ? "\u2514" : "\u2502";
                        if (line.trim().length === 0) {
                            return (
                                <Box key={idx} flexDirection="row">
                                    <Box width={2} flexShrink={0}>
                                        <Text color={theme.color} dimColor>{glyph}</Text>
                                    </Box>
                                </Box>
                            );
                        }
                        const isHeading = lines.length > 1 && /^[A-Za-z][A-Za-z0-9\s/()-]*:$/.test(line);
                        const lineColor = isHeading ? theme.color : bodyColor;
                        return (
                            <Box key={idx} flexDirection="row">
                                <Box width={2} flexShrink={0}>
                                    <Text color={theme.color} dimColor>{glyph}</Text>
                                </Box>
                                <Box flexGrow={1} flexShrink={1}>
                                    <Text
                                        {...(lineColor ? { color: lineColor } : {})}
                                        bold={isHeading}
                                        wrap="wrap"
                                    >
                                        {line}
                                    </Text>
                                </Box>
                            </Box>
                        );
                    })}
                </Box>
            </Box>
        );
    },
    (prevProps, nextProps) => {
        return (
            prevProps.content === nextProps.content &&
            prevProps.metadata?.time === nextProps.metadata?.time &&
            prevProps.metadata?.model === nextProps.metadata?.model &&
            prevProps.metadata?.duration === nextProps.metadata?.duration &&
            prevProps.metadata?.commandType === nextProps.metadata?.commandType &&
            prevProps.metadata?.commandLabel === nextProps.metadata?.commandLabel
        );
    }
);

export interface ToolCallResultSummary {
    status: Exclude<ToolStatus, "pending">;
    content: string;
    truncated?: boolean | undefined;
    originalLength?: number | undefined;
    spillPath?: string | undefined;
    meta?: Record<string, unknown> | undefined;
    previousStatus?: TaskStatus | undefined;
    hasStructuredTaskResult?: boolean | undefined;
}

interface TaskCallParts {
    argNode: React.ReactNode;
    expandedBody: React.ReactNode;
    isMulti: boolean;
}

/**
 * Transcript line parts for the task tools.
 *
 * Shows the call — the task name comes from the tool *result* snapshot, never
 * from live session state, so an old tool message keeps showing what actually
 * happened when it ran. The outcome is rendered inline on the same row.
 */
function buildTaskCallParts({
    toolName,
    task,
    tasks,
    batch,
    args,
    isExpanded,
}: {
    toolName: string;
    task?: Task | undefined;
    tasks?: Task[] | undefined;
    batch?: Task[] | undefined;
    args: Record<string, any>;
    isExpanded: boolean;
}): TaskCallParts {
    if (toolName === 'get_tasks') {
        return { argNode: null, expandedBody: null, isMulti: false };
    }

    const safeArgs = args ?? {};
    const tasksById = new Map<string, Task>();
    for (const t of tasks ?? []) tasksById.set(t.id, t);
    for (const t of batch ?? []) tasksById.set(t.id, t);

    if (isDeleteTaskToolName(toolName)) {
        const ids = parseStringArrayArg(safeArgs.ids);
        const isMultiDelete = ids !== null && ids.length > 1;
        const singleId = ids?.[0];
        const singleName = task?.name ?? (singleId ? (tasksById.get(singleId)?.name ?? singleId) : '');

        return {
            argNode: isMultiDelete
                ? <Text color={COLORS.muted} wrap="truncate-end">{ids.length} tasks</Text>
                : singleName ? <Text wrap="truncate-end">{singleName}</Text> : null,
            expandedBody: isExpanded && isMultiDelete ? (
                <Box paddingLeft={2} flexDirection="column">
                    {ids.map((id, idx) => (
                        <Text key={idx} color={COLORS.muted} dimColor wrap="truncate-end">
                            {tasksById.get(id)?.name ?? id}
                        </Text>
                    ))}
                </Box>
            ) : isExpanded && !isMultiDelete && task?.description ? (
                <Box paddingLeft={2}>
                    <Text color={COLORS.muted} dimColor wrap="wrap">{task.description}</Text>
                </Box>
            ) : null,
            isMulti: isMultiDelete,
        };
    }

    const tasksBatch = parseTaskArrayArg(safeArgs.tasks);
    const legacyUpdatesBatch = !tasksBatch ? parseTaskArrayArg(safeArgs.updates) : null;
    const items = tasksBatch && tasksBatch.length > 0
        ? tasksBatch
        : (legacyUpdatesBatch && legacyUpdatesBatch.length > 0 ? legacyUpdatesBatch : null);
    const isMulti = items !== null && items.length > 1;
    const singleItem = items && items.length === 1 ? items[0] : undefined;

    const resolveItemLabel = (item: Record<string, any> | undefined): string => {
        if (typeof item?.name === 'string' && item.name.trim()) return item.name.trim();
        if (typeof item?.id === 'string' && item.id.trim()) {
            const id = item.id.trim();
            return tasksById.get(id)?.name ?? id;
        }
        return '(unnamed)';
    };

    const resolveItemStatus = (item: Record<string, any> | undefined): string | undefined => {
        if (!item) return undefined;
        if (typeof item.status === 'string' && item.status.trim()) return item.status.trim();
        try {
            const nested = typeof item.updates === 'string' ? JSON.parse(item.updates) : item.updates;
            if (nested && typeof nested === 'object' && typeof nested.status === 'string' && nested.status.trim()) {
                return nested.status.trim();
            }
        } catch {
            // ignore invalid JSON
        }
        return undefined;
    };

    const name = task?.name
        ?? (singleItem ? resolveItemLabel(singleItem) : undefined)
        ?? (typeof safeArgs.name === 'string' ? safeArgs.name : undefined)
        ?? (typeof safeArgs.id === 'string' ? (tasksById.get(safeArgs.id)?.name ?? safeArgs.id) : undefined)
        ?? '';
    const description = task?.description
        ?? (typeof singleItem?.description === 'string'
            ? singleItem.description
            : (typeof safeArgs.description === 'string' ? safeArgs.description : ''));

    return {
        argNode: isMulti
            ? <Text color={COLORS.muted} wrap="truncate-end">{items.length} tasks</Text>
            : name ? <Text wrap="truncate-end">{name}</Text> : null,
        expandedBody: isExpanded && isMulti ? (
            <Box paddingLeft={2} flexDirection="column">
                {items.map((item, idx) => {
                    const label = resolveItemLabel(item);
                    const targetStatus = isUpdateTaskToolName(toolName) ? resolveItemStatus(item) : undefined;
                    return (
                        <Text key={idx} color={COLORS.muted} dimColor wrap="truncate-end">
                            {targetStatus ? `${label} → ${targetStatus}` : label}
                        </Text>
                    );
                })}
            </Box>
        ) : isExpanded && !isMulti && description ? (
            <Box paddingLeft={2}>
                <Text color={COLORS.muted} dimColor wrap="wrap">{description}</Text>
            </Box>
        ) : null,
        isMulti,
    };
}

function buildTaskInlineSummary({
    toolName,
    task,
    tasks,
    batch,
    previousStatus,
    isMultiCall,
}: {
    toolName: string;
    task?: Task | undefined;
    tasks?: Task[] | undefined;
    batch?: Task[] | undefined;
    previousStatus?: TaskStatus | undefined;
    isMultiCall: boolean;
}): React.ReactNode {
    const singleTask = task ?? (batch && batch.length === 1 ? batch[0] : undefined);
    if (toolName === 'get_tasks') {
        return <Text color={COLORS.muted} wrap="truncate-end">{summarizeTasks(tasks ?? [])}</Text>;
    }
    if (isDeleteTaskToolName(toolName)) {
        return ((batch && batch.length > 1) || singleTask)
            ? <Text color={COLORS.muted} wrap="truncate-end">removed</Text>
            : null;
    }
    if (batch && batch.length > 1) {
        return isMultiCall ? null : <Text color={COLORS.muted} wrap="truncate-end">{batch.length} tasks</Text>;
    }
    if (isUpdateTaskToolName(toolName) && singleTask) {
        const from = previousStatus ?? singleTask.status;
        return (
            <Text wrap="truncate-end">
                <Text color={taskStatusColor(from)}>{from}</Text>
                <Text color={COLORS.muted}>{" → "}</Text>
                <Text color={taskStatusColor(singleTask.status)} bold>{singleTask.status}</Text>
            </Text>
        );
    }
    if (singleTask) {
        return <Text color={taskStatusColor(singleTask.status)} wrap="truncate-end">{singleTask.status}</Text>;
    }
    return null;
}

export const ToolMessage = React.memo(
    function ToolMessage({
        toolName,
        args,
        isExpanded = false,
        status,
        task,
        tasks,
        batch,
        result,
        terminalWidth,
    }: {
        toolName: string;
        args: Record<string, any>;
        isExpanded?: boolean;
        status?: ToolStatus | undefined;
        task?: Task | undefined;
        tasks?: Task[] | undefined;
        batch?: Task[] | undefined;
        result?: ToolCallResultSummary | undefined;
        terminalWidth?: number | undefined;
    }) {
        useThemeCacheKey();

        const safeArgs = args ?? {};
        const effectiveStatus = result?.status ?? status;
        const detailMaxWidth = terminalWidth ? Math.max(20, terminalWidth - 8) : 80;
        const summaryMaxWidth = terminalWidth ? Math.max(16, Math.min(48, Math.floor(terminalWidth * 0.4))) : 48;

        let argNode: React.ReactNode = null;
        let expandedBody: React.ReactNode = null;
        let isMultiTaskCall = false;

        const textArg = (text: string | undefined) =>
            text ? <Text wrap="truncate-end">{text}</Text> : null;

        switch (toolName) {
            case 'sub_agent':
            case 'dispatch_subagent':
                argNode = (
                    <Text wrap="truncate-end">
                        [{safeArgs.role || safeArgs.type || 'subagent'}]
                        {safeArgs.permissions ? <Text color={COLORS.muted}> ({safeArgs.permissions})</Text> : null}
                    </Text>
                );
                break;
            case 'get_subagent_results': {
                let idList: string[] = [];
                try {
                    idList = typeof safeArgs.ids === 'string' ? JSON.parse(safeArgs.ids) : (Array.isArray(safeArgs.ids) ? safeArgs.ids : []);
                } catch {
                    if (safeArgs.ids) idList = [String(safeArgs.ids)];
                }
                argNode = textArg(idList.length > 0 ? idList.join(', ') : (typeof safeArgs.ids === 'string' ? safeArgs.ids : ''));
                break;
            }
            case 'abort_subagent':
                argNode = textArg(safeArgs.id);
                break;
            case 'update_tasks':
            case 'update_task':
            case 'create_tasks':
            case 'create_task':
            case 'delete_tasks':
            case 'get_tasks': {
                const taskParts = buildTaskCallParts({ toolName, task, tasks, batch, args: safeArgs, isExpanded });
                argNode = taskParts.argNode;
                expandedBody = taskParts.expandedBody;
                isMultiTaskCall = taskParts.isMulti;
                break;
            }
            case 'grep':
                argNode = textArg(`"${safeArgs.pattern ?? ''}"`);
                break;
            case 'switch_agent_mode':
                argNode = textArg(safeArgs.mode);
                break;
            case 'ask_user': {
                let questions: Array<{ header?: string; question?: string; options?: Array<{ label?: string } | string> }> = [];
                try {
                    let raw = safeArgs.questions;
                    if (typeof raw === 'string') raw = JSON.parse(raw);
                    if (raw && typeof raw === 'object' && !Array.isArray(raw)) raw = [raw];
                    if (Array.isArray(raw)) questions = raw;
                } catch {
                    // fall back to empty list
                }
                const firstQuestion = typeof questions[0]?.question === 'string' ? questions[0].question : '';
                const extraCount = questions.length > 1 ? ` (+${questions.length - 1} more)` : '';
                argNode = (
                    <>
                        <Text wrap="truncate-end">{firstQuestion || `${questions.length || 1} question(s)`}</Text>
                        {extraCount ? (
                            <Box flexShrink={0}>
                                <Text color={COLORS.muted}>{extraCount}</Text>
                            </Box>
                        ) : null}
                    </>
                );
                if (isExpanded && questions.length > 0) {
                    expandedBody = (
                        <Box flexDirection="column" paddingLeft={2}>
                            {questions.map((q, idx) => (
                                <Box key={idx} flexDirection="column">
                                    <Text>
                                        {q.header ? <Text color={COLORS.muted}>[{q.header}] </Text> : null}
                                        {q.question || ''}
                                    </Text>
                                    {Array.isArray(q.options) && q.options.length > 0 && (
                                        <Text color={COLORS.muted} dimColor>
                                            {"  "}Options: {q.options.map(o => typeof o === 'string' ? o : o?.label).filter(Boolean).join(', ')}
                                        </Text>
                                    )}
                                </Box>
                            ))}
                        </Box>
                    );
                }
                break;
            }
            case 'wait': {
                let afterObj: any = safeArgs.after;
                if (typeof afterObj === 'string') {
                    try { afterObj = JSON.parse(afterObj); } catch { afterObj = undefined; }
                }
                const after = afterObj?.action ? ` → ${afterObj.action}${afterObj.task_id ? ` ${afterObj.task_id}` : ''}` : '';
                const seconds = safeArgs.seconds != null ? `${safeArgs.seconds}s` : '';
                argNode = textArg(`${seconds}${after}`);
                break;
            }
            case 'write_file':
            case 'append_file':
            case 'delete_file':
                argNode = textArg(safeArgs.filePath);
                break;
            case 'create_directory':
            case 'list_directory':
                argNode = textArg(safeArgs.dirPath);
                break;
            case 'run_shell':
            case 'run_command': {
                const command = (typeof safeArgs.command === 'string' ? safeArgs.command : (safeArgs.command ? String(safeArgs.command) : '')).trim();
                const lines = command.split('\n');
                const isMultiLine = lines.length > 1;
                const firstLine = lines[0] || '';
                const bgInfo = safeArgs.background ? ' (background)' : '';
                argNode = (
                    <Text wrap="truncate-end">
                        {firstLine || '(empty)'}
                        {!isExpanded && isMultiLine ? <Text color={COLORS.muted}>{` (+${lines.length - 1} lines)`}</Text> : null}
                        {bgInfo ? <Text color={COLORS.muted}>{bgInfo}</Text> : null}
                    </Text>
                );
                if (isExpanded && (firstLine.length > 80 || isMultiLine)) {
                    expandedBody = (
                        <Box paddingLeft={2}>
                            <Text>{getHighlightedCode(command, "bash")}</Text>
                        </Box>
                    );
                }
                break;
            }
            case 'manage_shell':
                argNode = textArg(`[${safeArgs.action || 'status'}] ${safeArgs.task_id || ''}${safeArgs.input ? ` - input: "${safeArgs.input}"` : ''}`);
                break;
            case 'list_shell':
                break;
            case 'read_file': {
                const hasRange = safeArgs.startLine != null || safeArgs.endLine != null;
                if (safeArgs.filePath || hasRange) {
                    argNode = (
                        <>
                            {textArg(safeArgs.filePath)}
                            {hasRange ? (
                                <Box flexShrink={0}>
                                    <Text color={COLORS.muted}>#L{safeArgs.startLine ?? 1}-{safeArgs.endLine ?? "end"}</Text>
                                </Box>
                            ) : null}
                        </>
                    );
                }
                break;
            }
            case 'edit_file': {
                const ext = path.extname(safeArgs.filePath || "").replace(/^\./, "");
                const fallbackCounts = getDiffCounts(getEditDiffs(safeArgs.diff));
                const addDiffCount = typeof result?.meta?.linesAdded === 'number' ? result.meta.linesAdded : fallbackCounts.added;
                const removeDiffCount = typeof result?.meta?.linesRemoved === 'number' ? result.meta.linesRemoved : fallbackCounts.removed;
                if (safeArgs.filePath || !isExpanded) {
                    argNode = (
                        <>
                            {textArg(safeArgs.filePath)}
                            {!isExpanded ? (
                                <Box flexDirection="row" gap={1} flexShrink={0}>
                                    <Text color={COLORS.plan}>+{addDiffCount}</Text>
                                    <Text color={COLORS.danger}>-{removeDiffCount}</Text>
                                </Box>
                            ) : null}
                        </>
                    );
                }
                if (isExpanded) {
                    expandedBody = (
                        <Box paddingLeft={2}>
                            <DiffViewer diffs={safeArgs.diff} ext={ext} isExpanded={isExpanded} />
                        </Box>
                    );
                }
                break;
            }
            default:
                argNode = textArg(JSON.stringify(safeArgs));
        }

        let summaryNode: React.ReactNode = null;
        if (result && result.status === 'success') {
            if (isTaskToolName(toolName) && result.hasStructuredTaskResult) {
                summaryNode = buildTaskInlineSummary({
                    toolName,
                    task,
                    tasks,
                    batch,
                    previousStatus: result.previousStatus,
                    isMultiCall: isMultiTaskCall,
                });
            } else {
                const summaryText = formatToolResultSummary({
                    toolName,
                    status: result.status,
                    content: result.content,
                    truncated: result.truncated,
                    meta: result.meta,
                    maxLength: summaryMaxWidth,
                });
                if (summaryText) {
                    summaryNode = <Text color={COLORS.muted} wrap="truncate-end">{summaryText}</Text>;
                }
            }
        }

        const detailLines: Array<{ text: string; color: string }> = [];
        if (result && result.status !== 'success') {
            detailLines.push({
                text: formatToolDetailLine(result.content, detailMaxWidth, toolName) || result.status,
                color: result.status === 'error' ? COLORS.danger : COLORS.focus,
            });
        }
        if (result?.truncated && result.spillPath) {
            const spillText = formatToolDetailLine(`full output: ${formatPath(result.spillPath)}`, detailMaxWidth);
            if (spillText) detailLines.push({ text: spillText, color: COLORS.muted });
        }

        const hasArgs = Boolean(argNode);

        return (
            <Box flexDirection="column">
                <Box flexDirection="row" gap={1}>
                    <Box width={1} flexShrink={0}>
                        <ToolStatusDot status={effectiveStatus} />
                    </Box>
                    <Box flexDirection="row" gap={1} flexShrink={hasArgs ? 1 : 0}>
                        <Box flexShrink={0}>
                            <Text color={COLORS.focus} bold>{toolName}</Text>
                        </Box>
                        {argNode}
                    </Box>
                    {summaryNode ? (
                        <Box flexDirection="row" gap={1} flexShrink={hasArgs ? 0 : 1}>
                            <Box flexShrink={0}>
                                <Text color={COLORS.muted}>·</Text>
                            </Box>
                            {summaryNode}
                        </Box>
                    ) : null}
                    {result?.truncated && result.originalLength != null ? (
                        <Box flexShrink={0}>
                            <Text color={COLORS.focus}>
                                [truncated {formatChars(result.originalLength)} → {formatChars(result.content.length)}]
                            </Text>
                        </Box>
                    ) : null}
                </Box>
                {detailLines.map((line, idx) => (
                    <Box key={idx} flexDirection="row" gap={1} marginLeft={2}>
                        <Box width={1} flexShrink={0}>
                            <Text color={COLORS.muted} dimColor>{idx === detailLines.length - 1 ? '└' : '│'}</Text>
                        </Box>
                        <Text color={line.color} wrap="truncate-end">{line.text}</Text>
                    </Box>
                ))}
                {expandedBody}
            </Box>
        );
    },
    (prevProps, nextProps) => {
        if (
            prevProps.toolName !== nextProps.toolName ||
            prevProps.isExpanded !== nextProps.isExpanded ||
            prevProps.status !== nextProps.status ||
            prevProps.terminalWidth !== nextProps.terminalWidth ||
            prevProps.task !== nextProps.task ||
            prevProps.tasks !== nextProps.tasks ||
            prevProps.batch !== nextProps.batch
        ) {
            return false;
        }
        const pr = prevProps.result;
        const nr = nextProps.result;
        if (pr !== nr) {
            if (!pr || !nr) return false;
            if (
                pr.status !== nr.status ||
                pr.content !== nr.content ||
                pr.truncated !== nr.truncated ||
                pr.originalLength !== nr.originalLength ||
                pr.spillPath !== nr.spillPath ||
                pr.previousStatus !== nr.previousStatus ||
                pr.hasStructuredTaskResult !== nr.hasStructuredTaskResult ||
                pr.meta !== nr.meta
            ) {
                return false;
            }
        }
        if (prevProps.args === nextProps.args) return true;
        const prevKeys = Object.keys(prevProps.args || {});
        const nextKeys = Object.keys(nextProps.args || {});
        if (prevKeys.length !== nextKeys.length) return false;
        return prevKeys.every(k => prevProps.args[k] === nextProps.args[k]);
    }
);
