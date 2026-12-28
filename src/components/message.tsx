import path from "path";
import React from "react";
import { Box, Text } from "ink";
import { Markdown } from "./Markdown/index.js";
import os from "os";
import { DiffViewer } from "./ui/DiffViewer.js";
import { getHighlightedCode } from "./Markdown/highlight.js";
import { sessionStore } from "../state/SessionProvider.js";
import { APP_VERSION, APP_NAME } from "../constants/defaults.js";
import { BRAND, themeStore } from "../constants/theme.js";
import { ASCII_ART, CROISSANT_PALETTE, CROISSANT_PIXELS, CROISSANT_SHIMMER_MAP } from "../constants/asciiArt.js";
import { getStartupEnv } from "../helpers/startupEnv.js";
import { ToolStatusDot, type ToolStatus } from "./ui/ToolStatusDot.js";
import type { Task } from "../helpers/types.js";
import { isDeleteTaskToolName, isUpdateTaskToolName, parseStringArrayArg, parseTaskArrayArg } from "./taskFormat.js";

function getShadedCharStyle(char: string, gleam = false): { color?: string; bold?: boolean; dimColor?: boolean } {
    switch (char) {
        case '█':
            return { color: gleam ? BRAND.gleam : BRAND.cream, bold: true };
        case '▓':
            return { color: gleam ? BRAND.butter : BRAND.gold, bold: true };
        case '▒':
            return { color: gleam ? BRAND.gold : BRAND.amber };
        case '░':
            return { color: gleam ? BRAND.amber : BRAND.crust };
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

let initialModel: string | undefined;
let initialProvider: string | undefined;
let initialIsFreshSession: boolean | undefined;
const cachedWelcomeElements = new Map<string, React.ReactElement>();

export function resetWelcomeMessageCache() {
    initialModel = undefined;
    initialProvider = undefined;
    initialIsFreshSession = undefined;
    cachedWelcomeElements.clear();
}

function getEffectiveWidth(width?: number): number {
    return width ?? (typeof process !== 'undefined' ? process.stdout?.columns : undefined) ?? 80;
}

function getEffectiveHeight(height?: number): number {
    return height ?? (typeof process !== 'undefined' ? process.stdout?.rows : undefined) ?? 24;
}

export const ASCII_ART_MIN_WIDTH = 100;
export const ASCII_ART_MIN_HEIGHT = 22;

export const WelcomeMessage = React.memo(
    function WelcomeMessage({
        content = ASCII_ART,
        model,
        provider,
        terminalWidth: propWidth,
        terminalHeight: propHeight,
    }: {
        content?: string | undefined;
        model?: string | undefined;
        provider?: string | undefined;
        terminalWidth?: number | undefined;
        terminalHeight?: number | undefined;
    }) {
        if (initialModel === undefined && model) {
            initialModel = model;
        }
        if (initialProvider === undefined && provider) {
            initialProvider = provider;
        }
        const displayModel = initialModel ?? model;
        const displayProvider = initialProvider ?? provider;

        const themeKey = useThemeCacheKey();
        const terminalWidth = getEffectiveWidth(propWidth);
        const terminalHeight = getEffectiveHeight(propHeight);
        const cacheKey = `${terminalWidth}x${terminalHeight}:${themeKey}:${content}`;

        if (cachedWelcomeElements.has(cacheKey)) {
            return cachedWelcomeElements.get(cacheKey)!;
        }

        const showAsciiArt = terminalWidth >= ASCII_ART_MIN_WIDTH && terminalHeight >= ASCII_ART_MIN_HEIGHT;
        const isCompact = terminalWidth < 70;

        const env = getStartupEnv();
        const gitBranch = env?.gitBranch ?? null;
        const unstagedCount = env?.unstagedCount ?? 0;
        const ecosystem = env?.ecosystem ?? null;

        const rootDir = process.cwd();
        const branchLabel = gitBranch ? ` (${gitBranch}${unstagedCount > 0 ? ` · ${unstagedCount} modified` : ''})` : '';
        const cardInnerWidth = terminalWidth - (showAsciiArt ? 42 : 8);
        const maxPathLen = !isCompact
            ? Math.min(36, Math.max(16, cardInnerWidth - 12 - branchLabel.length))
            : Math.max(16, terminalWidth - 20);
        const displayPath = truncateMiddle(formatPath(rootDir), maxPathLen);

        if (initialIsFreshSession === undefined) {
            initialIsFreshSession = !(sessionStore.getSnapshot()?.messages || []).some((m) => m.role === "user");
        }
        const isFreshSession = initialIsFreshSession;

        const suggestedPrompts = env?.suggestedPrompts ?? [
            'Explain the architecture of this project',
            'Find and fix failing unit tests',
            'Review unstaged git diff',
        ];

        const quickKeysRow = (
            <Box flexDirection="row" gap={1} flexWrap="wrap">
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Tab</Text><Text color="gray"> Mode</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Shift+Tab</Text><Text color="gray"> Effort</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Ctrl+Y</Text><Text color="gray"> Auto-Accept</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Ctrl+T</Text><Text color="gray"> Tasks</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Ctrl+A</Text><Text color="gray"> Agents</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Ctrl+S</Text><Text color="gray"> Shell</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>Ctrl+O</Text><Text color="gray"> Logs</Text></Box>
                <Text color="gray">·</Text>
                <Box flexDirection="row"><Text color={BRAND.gold} bold>/</Text><Text color="gray"> Commands</Text></Box>
            </Box>
        );

        if (isCompact) {
            const compactElement = (
                <Box flexDirection="column" gap={1} marginBottom={1}>
                    <Box flexDirection="column">
                        <Box flexDirection="row" gap={1} alignItems="center">
                            <Text bold color={BRAND.gold}>{APP_NAME}</Text>
                            <Text color="gray">v{APP_VERSION}</Text>
                        </Box>
                        <Text>
                            {displayPath}
                            {gitBranch ? (
                                <Text color={BRAND.berry}> ({gitBranch}{unstagedCount > 0 ? ` · ${unstagedCount} modified` : ''})</Text>
                            ) : null}
                        </Text>
                        {ecosystem && (
                            <Text color="gray">
                                Ecosystem: <Text color={BRAND.butter}>{ecosystem}</Text>
                            </Text>
                        )}
                        {displayModel && (
                            <Text color="gray">
                                <Text color={BRAND.gold}>{displayModel}</Text>
                                {displayProvider ? ` · ${displayProvider}` : ''}
                            </Text>
                        )}
                    </Box>
                    <Box
                        flexDirection="column"
                        borderStyle="round"
                        borderColor={BRAND.amber}
                        paddingX={1}
                        paddingY={0}
                    >
                        <Text color="gray" dimColor>QUICK KEYS</Text>
                        {quickKeysRow}
                        {isFreshSession && (
                            <>
                                <Box height={1} />
                                <Text color="gray" dimColor>SUGGESTED PROMPTS</Text>
                                {suggestedPrompts.slice(0, 2).map((prompt, idx) => (
                                    <Box key={idx} flexDirection="row">
                                        <Text color={BRAND.gold} bold>› </Text>
                                        <Text color="gray">"{prompt}"</Text>
                                    </Box>
                                ))}
                            </>
                        )}
                    </Box>
                </Box>
            );
            cachedWelcomeElements.set(cacheKey, compactElement);
            return compactElement;
        }

        const card = (
            <Box
                flexDirection="column"
                flexShrink={1}
                borderStyle="round"
                borderColor={BRAND.amber}
                paddingX={1}
                paddingY={0}
            >
                <Box flexDirection="row" gap={1} alignItems="center">
                    <Text bold color={BRAND.gold}>{APP_NAME}</Text>
                    <Text color="gray">v{APP_VERSION}</Text>
                </Box>
                <Box height={1} />
                <Box flexDirection="row">
                    <Box width={12}><Text color="gray">Workspace:</Text></Box>
                    <Text>{displayPath}</Text>
                    {gitBranch && (
                        <Text color={BRAND.berry}>
                            {' '}({gitBranch}{unstagedCount > 0 ? ` · ${unstagedCount} modified` : ''})
                        </Text>
                    )}
                </Box>
                {ecosystem && (
                    <Box flexDirection="row">
                        <Box width={12}><Text color="gray">Ecosystem:</Text></Box>
                        <Text color={BRAND.butter}>{ecosystem}</Text>
                    </Box>
                )}
                {displayModel && (
                    <Box flexDirection="row">
                        <Box width={12}><Text color="gray">Model:</Text></Box>
                        <Text color={BRAND.gold}>{displayModel}</Text>
                        {displayProvider && <Text color="gray"> · {displayProvider}</Text>}
                    </Box>
                )}
                <Box height={1} />
                <Text color="gray" dimColor>QUICK KEYS</Text>
                {quickKeysRow}
                {isFreshSession && (
                    <>
                        <Box height={1} />
                        <Text color="gray" dimColor>SUGGESTED PROMPTS</Text>
                        {suggestedPrompts.map((prompt, idx) => (
                            <Box key={idx} flexDirection="row">
                                <Text color={BRAND.gold} bold>› </Text>
                                <Text color="gray">"{prompt}"</Text>
                            </Box>
                        ))}
                    </>
                )}
                <Box height={1} />
                <Text color="gray" italic>Type a prompt to start baking, or / for commands</Text>
            </Box>
        );

        if (!showAsciiArt) {
            const cardOnlyElement = (
                <Box flexDirection="column" marginBottom={1}>
                    {card}
                </Box>
            );
            cachedWelcomeElements.set(cacheKey, cardOnlyElement);
            return cardOnlyElement;
        }

        const wideElement = (
            <Box flexDirection="row" gap={2} marginBottom={1} alignItems="center">
                <ShadedAsciiArt content={content} />
                {card}
            </Box>
        );
        cachedWelcomeElements.set(cacheKey, wideElement);
        return wideElement;
    },
    (prevProps, nextProps) =>
        prevProps.content === nextProps.content &&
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
                <Text color="gray">{"─".repeat(3)}</Text>
                <Text color={BRAND.berry} bold>⟐ Conversation Compacted</Text>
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
                borderColor={BRAND.berry}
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
                    <Text color={BRAND.warmUser} bold>You:</Text>
                    {timeString && <Text color="blackBright">{timeString}</Text>}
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

export interface AssistantMessageProps {
    content: string;
    metadata?: { time?: string; model?: string; duration?: number } | undefined;
    provider?: string;
    thinking?: string | undefined;
    isExpanded?: boolean;
}

export const AssistantMessage = React.memo(
    function AssistantMessage({ content, metadata, provider, thinking, isExpanded = false }: AssistantMessageProps) {
        useThemeCacheKey();
        const labelItems = [provider, metadata?.model].filter(Boolean);
        if (metadata?.duration) {
            labelItems.push(`${(metadata.duration / 1000).toFixed(1)}s`);
        }
        const label = labelItems.join(" · ");
        const timeString = metadata?.time ? new Date(metadata.time).toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" }) : new Date().toLocaleString("en-US", { hour: "2-digit", minute: "2-digit" });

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

        return (
            <Box flexDirection="column" marginBottom={1}>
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
                        marginBottom={content ? 1 : 0}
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
                                        Press <Text color={BRAND.gold} bold>Ctrl+O</Text> to collapse thinking.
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
                                    Press <Text color={BRAND.gold} bold>Ctrl+O</Text> to expand
                                </Text>
                            </Box>
                        )}
                    </Box>
                )}

                <Box>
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
            prevProps.isExpanded === nextProps.isExpanded &&
            prevProps.provider === nextProps.provider &&
            prevProps.metadata?.time === nextProps.metadata?.time &&
            prevProps.metadata?.model === nextProps.metadata?.model &&
            prevProps.metadata?.duration === nextProps.metadata?.duration
        );
    }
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
            return { color: BRAND.gold, icon: "\u25c6", title: "System" };
        case "success":
            return { color: BRAND.baked, icon: "\u2713", title: "System" };
        case "warning":
            return { color: BRAND.butter, icon: "!", title: "System \u00b7 Notice" };
        case "error":
            return { color: BRAND.danger, icon: "\u2717", title: "System \u00b7 Error" };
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
        const bodyColor = variant === "error" ? BRAND.danger : undefined;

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
                    <Text color="blackBright">{"\u00b7"} {timeString}</Text>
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

/**
 * Transcript line for the task tools.
 *
 * Shows the call — the task name comes from the tool *result* snapshot, never
 * from live session state, so an old tool message keeps showing what actually
 * happened when it ran. The outcome (status, counts) is rendered by
 * `TaskResultLine` right below.
 */
function TaskToolMessage({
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
}) {
    if (toolName === 'get_tasks') {
        return (
            <Box gap={1} flexDirection="row">
                <Text color={BRAND.gold} bold>
                    {toolName}
                </Text>
            </Box>
        );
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

        return (
            <Box gap={1} flexDirection="column">
                <Box gap={1} flexDirection="row" flexWrap="wrap">
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    {isMultiDelete ? (
                        <Text color={BRAND.butter}>{ids.length} tasks</Text>
                    ) : (
                        <Text wrap="truncate-end">{singleName}</Text>
                    )}
                </Box>
                {isExpanded && isMultiDelete ? (
                    <Box paddingLeft={2} flexDirection="column">
                        {ids.map((id, idx) => (
                            <Text key={idx} color="gray" dimColor wrap="truncate-end">
                                {tasksById.get(id)?.name ?? id}
                            </Text>
                        ))}
                    </Box>
                ) : null}
                {isExpanded && !isMultiDelete && task?.description ? (
                    <Box paddingLeft={2}>
                        <Text color="gray" dimColor wrap="wrap">{task.description}</Text>
                    </Box>
                ) : null}
            </Box>
        );
    }

    const tasksBatch = parseTaskArrayArg(safeArgs.tasks);
    const legacyUpdatesBatch = !tasksBatch ? parseTaskArrayArg(safeArgs.updates) : null;
    const items = tasksBatch && tasksBatch.length > 0
        ? tasksBatch
        : (legacyUpdatesBatch && legacyUpdatesBatch.length > 0 ? legacyUpdatesBatch : null);
    const isMulti = items !== null && items.length > 1;
    const singleItem = items && items.length === 1 ? items[0] : undefined;

    const resolveItemLabel = (item: Record<string, any> | undefined): string => {
        if (typeof item?.name === 'string' && item.name.trim()) {
            return item.name.trim();
        }
        if (typeof item?.id === 'string' && item.id.trim()) {
            const id = item.id.trim();
            return tasksById.get(id)?.name ?? id;
        }
        return '(unnamed)';
    };

    const resolveItemStatus = (item: Record<string, any> | undefined): string | undefined => {
        if (!item) return undefined;
        if (typeof item.status === 'string' && item.status.trim()) {
            return item.status.trim();
        }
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

    return (
        <Box gap={1} flexDirection="column">
            <Box gap={1} flexDirection="row" flexWrap="wrap">
                <Text color={BRAND.gold} bold>
                    {toolName}
                </Text>
                {isMulti ? (
                    <Text color={BRAND.butter}>{items.length} tasks</Text>
                ) : (
                    <Text wrap="truncate-end">{name}</Text>
                )}
            </Box>
            {isExpanded && isMulti ? (
                <Box paddingLeft={2} flexDirection="column">
                    {items.map((item, idx) => {
                        const label = resolveItemLabel(item);
                        const targetStatus = isUpdateTaskToolName(toolName) ? resolveItemStatus(item) : undefined;
                        return (
                            <Text key={idx} color="gray" dimColor wrap="truncate-end">
                                {targetStatus ? `${label} → ${targetStatus}` : label}
                            </Text>
                        );
                    })}
                </Box>
            ) : null}
            {isExpanded && !isMulti && description ? (
                <Box paddingLeft={2}>
                    <Text color="gray" dimColor wrap="wrap">{description}</Text>
                </Box>
            ) : null}
        </Box>
    );
}

export const ToolMessage = React.memo(
    function ToolMessage({ toolName, args, isExpanded = false, status, durationMs, task, tasks, batch }: { toolName: string; args: Record<string, any>; isExpanded?: boolean; status?: ToolStatus | undefined; durationMs?: number | undefined; task?: Task | undefined; tasks?: Task[] | undefined; batch?: Task[] | undefined }) {
    useThemeCacheKey();

    const inner = (() => {
    switch (toolName) {
        case 'sub_agent':
        case 'dispatch_subagent':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.id}
                    </Text>
                </Box>
            )
        case 'update_tasks':
        case 'update_task':
            return (
                <TaskToolMessage
                    toolName={toolName}
                    task={task}
                    tasks={tasks}
                    batch={batch}
                    args={args}
                    isExpanded={isExpanded}
                />
            );
        case 'create_tasks':
        case 'create_task':
            return (
                <TaskToolMessage
                    toolName={toolName}
                    task={task}
                    tasks={tasks}
                    batch={batch}
                    args={args}
                    isExpanded={isExpanded}
                />
            );
        case 'delete_tasks':
            return (
                <TaskToolMessage
                    toolName={toolName}
                    task={task}
                    tasks={tasks}
                    batch={batch}
                    args={args}
                    isExpanded={isExpanded}
                />
            );
        case 'get_tasks':
            return (
                <TaskToolMessage
                    toolName={toolName}
                    tasks={tasks}
                    args={args}
                    isExpanded={isExpanded}
                />
            );
        case 'grep':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.mode}
                    </Text>
                </Box>
            )
        case 'ask_user': {
            let questions: Array<{ header?: string; question?: string; options?: Array<{ label?: string } | string> }> = [];
            try {
                let raw = args?.questions;
                if (typeof raw === 'string') raw = JSON.parse(raw);
                if (raw && typeof raw === 'object' && !Array.isArray(raw)) raw = [raw];
                if (Array.isArray(raw)) questions = raw;
            } catch {
                // fall back to empty list
            }
            const firstQuestion = typeof questions[0]?.question === 'string' ? questions[0].question : '';
            const previewText = firstQuestion.length > 70 ? firstQuestion.slice(0, 67) + '...' : firstQuestion;
            const extraCount = questions.length > 1 ? ` (+${questions.length - 1} more)` : '';
            return (
                <Box flexDirection="column">
                    <Box gap={1} flexDirection="row" flexWrap="wrap">
                        <Text color={BRAND.gold} bold>
                            {toolName}
                        </Text>
                        <Text>
                            {previewText || `${questions.length || 1} question(s)`}
                        </Text>
                        {extraCount ? <Text color="gray">{extraCount}</Text> : null}
                    </Box>
                    {isExpanded && questions.length > 0 && (
                        <Box flexDirection="column" paddingLeft={2}>
                            {questions.map((q, idx) => (
                                <Box key={idx} flexDirection="column">
                                    <Text>
                                        {q.header ? <Text color="gray">[{q.header}] </Text> : null}
                                        {q.question || ''}
                                    </Text>
                                    {Array.isArray(q.options) && q.options.length > 0 && (
                                        <Text color="gray" dimColor>
                                            {"  "}Options: {q.options.map(o => typeof o === 'string' ? o : o?.label).filter(Boolean).join(', ')}
                                        </Text>
                                    )}
                                </Box>
                            ))}
                        </Box>
                    )}
                </Box>
            );
        }
        case 'wait': {
            let afterObj: any = args?.after;
            if (typeof afterObj === 'string') {
                try {
                    afterObj = JSON.parse(afterObj);
                } catch {
                    afterObj = undefined;
                }
            }
            const afterAction = afterObj?.action;
            const afterTaskId = afterObj?.task_id;
            const after = afterAction
                ? ` → ${afterAction}${afterTaskId ? ` ${afterTaskId}` : ''}`
                : '';
            const seconds = args?.seconds != null ? `${args.seconds}s` : '';
            return (
                <Box gap={1} flexDirection="row" flexWrap="wrap">
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {seconds}{after}
                    </Text>
                </Box>
            )
        }
        case 'write_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {args.filePath}
                    </Text>
                </Box>
            )
        case 'run_shell':
        case 'run_command': {
            const rawCommand = typeof args.command === 'string' ? args.command : (args.command ? String(args.command) : '');
            const command = rawCommand.trim();
            const cwdInfo = args.cwd ? ` [cwd: ${args.cwd}]` : '';
            const bgInfo = args.background ? ' (background)' : '';
            const lines = command.split('\n');
            const isMultiLine = lines.length > 1;
            const firstLine = lines[0] || '';
            const isLong = firstLine.length > 80 || isMultiLine;
            const firstLinePreview = firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine;

            return (
                <Box gap={1} flexDirection="column">
                    <Box gap={1} flexDirection="row" flexWrap="wrap">
                        <Text color={BRAND.gold} bold>
                            {toolName}
                        </Text>
                        <Text>
                            {firstLinePreview || '(empty)'}
                            {!isExpanded && isLong && (
                                <Text color="gray">
                                    {isMultiLine ? ` (+${lines.length - 1} lines)` : ''}
                                </Text>
                            )}
                        </Text>
                        {cwdInfo ? <Text color="gray">{cwdInfo}</Text> : null}
                        {bgInfo ? <Text color={BRAND.butter}>{bgInfo}</Text> : null}
                    </Box>
                    {isExpanded && isLong && (
                        <Box paddingLeft={2}>
                            <Text>{getHighlightedCode(command, "bash")}</Text>
                        </Box>
                    )}
                </Box>
            );
        }
        case 'manage_shell':
            return (
                <Box gap={1} flexDirection="row" flexWrap="wrap">
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        [{args.action || 'status'}] {args.task_id || ''}
                        {args.input ? ` - input: "${args.input}"` : ''}
                    </Text>
                </Box>
            );
        case 'list_shell':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                </Box>
            );
        case 'read_file':
            return (
                <Box gap={1} flexDirection="row">
                    <Text color={BRAND.gold} bold>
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
                    <Text color={BRAND.gold} bold>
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
                        <Text color={BRAND.gold} bold>
                            {toolName}
                        </Text>
                        <Text>
                            {args.filePath}
                        </Text>
                        {!isExpanded && (
                            <>
                                <Text color={BRAND.baked}>
                                    + {addDiffCount}
                                </Text>
                                <Text color={BRAND.danger}>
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
                    <Text color={BRAND.gold} bold>
                        {toolName}
                    </Text>
                    <Text>
                        {JSON.stringify(args)}
                    </Text>
                </Box>
            )
    }
    })();

    if (!status) return inner;

    return (
        <Box flexDirection="row" gap={1}>
            <ToolStatusDot status={status} />
            {inner}
        </Box>
    );
}, (prevProps, nextProps) => {
    if (prevProps.toolName !== nextProps.toolName || prevProps.isExpanded !== nextProps.isExpanded || prevProps.status !== nextProps.status || prevProps.durationMs !== nextProps.durationMs) {
        return false;
    }
    if (prevProps.task !== nextProps.task || prevProps.tasks !== nextProps.tasks || prevProps.batch !== nextProps.batch) {
        return false;
    }
    if (prevProps.args === nextProps.args) return true;
    const prevKeys = Object.keys(prevProps.args || {});
    const nextKeys = Object.keys(nextProps.args || {});
    if (prevKeys.length !== nextKeys.length) return false;
    return prevKeys.every(k => prevProps.args[k] === nextProps.args[k]);
});
