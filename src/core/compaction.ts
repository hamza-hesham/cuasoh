import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { isRetryableError } from './retryErrors.js';
import type { ChatMessage, AIProvider, ProviderConnectionConfig, ToolDefinition, TokenUsage } from '../providers/types.js';
import type { Session, SessionFlag, CompactionFlag, ContextLevelFlag } from '../state/sessions.js';
import { sessionStore } from '../state/sessionStore.js';
import { coalesceTokenUsage, recordLlmUsage } from '../state/usageStore.js';
import { getSessionDir } from '../state/paths.js';
import { compactSystemPrompt, buildCompactUserPrompt, buildCacheCompactUserPrompt, extractSummary } from '../constants/compactPrompts.js';
import { COMPACTION_BUDGET, COMPACTION_THRESHOLD } from '../constants/defaults.js';
import { taskManager, type ShellTask } from '../tools/shell/ShellTaskManager.js';
import { subAgentManager } from '../tools/subagent/manager.js';
import type { SubAgentInfo } from '../tools/subagent/types.js';
import { applyModeContext } from './modes.js';
import type { Task } from '../helpers/types.js';

export type CompactionStrategy = "transcript" | "cache";

export interface CompactOptions {
    session?: Session | undefined;
    provider: AIProvider;
    model: string;
    providerConfig?: ProviderConnectionConfig | undefined;
    keepRecentCount?: number | undefined;
    onChunk?: ((chunk: string) => void) | undefined;
    trigger?: "user" | "system";
    maxTokens?: number | undefined;
    currentTokens?: number | undefined;
    shellTasks?: ShellTask[] | undefined;
    tasks?: Task[] | undefined;
    subagents?: SubAgentInfo[] | undefined;
    retentionFocus?: string | undefined;
    maxAttempts?: number | undefined;
    baseDelayMs?: number | undefined;
    strategy?: CompactionStrategy | undefined;
    effectiveMessages?: ChatMessage[] | undefined;
    signal?: AbortSignal | undefined;
    tools?: ToolDefinition[] | undefined;
    /** Tokens to preserve after compaction (defaults to COMPACTION_BUDGET). */
    compactionBudget?: number | undefined;
    onStatus?: ((status: string) => void) | undefined;
    onStreamingChange?: ((isStreaming: boolean) => void) | undefined;
}

export interface CompactResult {
    success: boolean;
    summary?: string | undefined;
    originalCount: number;
    compactedCount: number;
    preservedRecentCount: number;
    message?: string | undefined;
    error?: string | undefined;
    tokenCount?: number | undefined;
    session?: Session | undefined;
}

let isCompacting = false;

export function isCompactingSession(): boolean {
    return isCompacting;
}

const TOOL_CONTENT_CAP = 300;

function truncateForSummary(text: string, cap = TOOL_CONTENT_CAP): string {
    if (text.length <= cap) return text;
    return text.slice(0, cap) + `\n[... truncated, ${text.length} chars total]`;
}

/**
 * Formats messages into a clean text representation for LLM summarization.
 * Ignores system messages and transient command outputs.
 * Tool results and tool_call arguments are truncated to avoid bloating
 * the summarization prompt with verbatim file contents or large outputs.
 */
export function formatMessagesForCompaction(messages: ChatMessage[]): string {
    return messages
        .filter((m) => m.role !== 'system' && m.role !== 'command')
        .map((m) => {
            let rolePrefix = m.role.toUpperCase();
            let content = m.role === 'tool' ? truncateForSummary(m.content || '') : (m.content || '');
            if (m.images && m.images.length > 0) {
                const imagesText = m.images
                    .map((img) => {
                        const label = img.filePath || img.mediaType;
                        const dims = img.width && img.height ? ` (${img.width}x${img.height})` : '';
                        return `[Image: ${label}${dims}]`;
                    })
                    .join(' ');
                content = content ? `${content}\n${imagesText}` : imagesText;
            }
            if (m.tool_calls && m.tool_calls.length > 0) {
                const callsText = m.tool_calls
                    .map((tc) => {
                        const args = typeof tc.function.arguments === 'string'
                            ? tc.function.arguments
                            : JSON.stringify(tc.function.arguments);
                        return `[Tool Call: ${tc.function.name}(${truncateForSummary(args, 200)})]`;
                    })
                    .join('\n');
                content = content ? `${content}\n${callsText}` : callsText;
            }
            return `${rolePrefix}: ${content}`;
        })
        .join('\n\n');
}

export function buildEffectiveMessages(messages: ChatMessage[], flags: SessionFlag[]): ChatMessage[] {
    const latestCompaction = [...flags].reverse().find(f => f.subtype === "compaction") as CompactionFlag | undefined;
    if (!latestCompaction) return [...messages];

    const systemMessage = messages.find(m => m.role === "system");

    // Slice the preserved tail and drop any system messages to avoid duplicates
    // (the system message is prepended separately below).
    const tail = messages.slice(latestCompaction.messageIndex).filter(m => m.role !== "system");

    const summaryContent = `[CONVERSATION HISTORY COMPACTED]\nHere is a summary of my prior conversation history:\n\n${latestCompaction.summary}`;

    // Choose summary role to maintain proper turn alternation with the first tail message.
    // If tail starts with assistant (with or without tool_calls), use "user" so the
    // provider sees [sys, user(summary), asst, ...] instead of two consecutive assistants.
    // Otherwise default to "assistant" so we get [sys, asst(summary), user, ...].
    const summaryRole: "user" | "assistant" = tail[0]?.role === "assistant" ? "user" : "assistant";

    const summaryMessage: ChatMessage = {
        role: summaryRole,
        content: summaryContent,
        metadata: { time: latestCompaction.timestamp }
    };

    return [
        ...(systemMessage ? [systemMessage] : []),
        summaryMessage,
        ...tail
    ];
}

export function extractFileActivity(messages: ChatMessage[]): string {
    const viewedFiles = new Set<string>();
    const modifiedFiles = new Set<string>();

    for (const m of messages) {
        if (m.role === 'assistant' && m.tool_calls) {
            for (const tc of m.tool_calls) {
                if (!tc.function || !tc.function.arguments) continue;
                try {
                    const args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : tc.function.arguments;
                    if (args && typeof args === 'object') {
                        if (['write_file', 'edit_file', 'delete_file'].includes(tc.function.name)) {
                            const file = args.filePath || args.path;
                            if (typeof file === 'string' && file) modifiedFiles.add(path.basename(file));
                        }
                        if (['read_file', 'list_directory'].includes(tc.function.name)) {
                            const file = args.filePath || args.dirPath || args.path;
                            if (typeof file === 'string' && file) viewedFiles.add(path.basename(file));
                        }
                    }
                } catch (e) {
                    // Ignore parse errors from malformed arguments
                }
            }
        }

        if (m.role === 'tool' && m.metadata?.tool) {
            if (Array.isArray(m.metadata.tool.filesModified)) {
                for (const f of m.metadata.tool.filesModified) {
                    if (typeof f === 'string' && f) modifiedFiles.add(path.basename(f));
                }
            }
            if (Array.isArray(m.metadata.tool.filesRead)) {
                for (const f of m.metadata.tool.filesRead) {
                    if (typeof f === 'string' && f) viewedFiles.add(path.basename(f));
                }
            }
        }
    }

    let activity = '';
    
    if (modifiedFiles.size > 0) {
        activity += `\n\nFiles Recently Modified:\n`;
        Array.from(modifiedFiles).slice(-5).forEach(f => activity += `- ${f}\n`);
    }

    if (viewedFiles.size > 0) {
        activity += `\nFiles Recently Viewed:\n`;
        Array.from(viewedFiles).slice(-5).forEach(f => activity += `- ${f}\n`);
    }

    return activity;
}

export interface ActiveCompactionStateOptions {
    shellTasks?: ShellTask[] | undefined;
    tasks?: Task[] | undefined;
    subagents?: SubAgentInfo[] | undefined;
    session?: Session | null | undefined;
}

export function extractRunningShellTasks(tasks?: ShellTask[]): string {
    const allTasks = tasks ?? taskManager.getAllTasks();
    if (!Array.isArray(allTasks)) return '';
    const running = allTasks.filter(t => t.status === 'running');
    if (running.length === 0) return '';

    let text = '\n\nRunning Shell Tasks:\n';
    for (const t of running) {
        const cmdPreview = t.command ? t.command.replace(/\s+/g, ' ').trim() : '';
        const cwdInfo = t.cwd ? ` | Cwd: ${t.cwd}` : '';
        const ownerInfo = t.owner && t.owner !== 'main' ? ` | Owner: ${t.owner}` : '';
        text += `- ID: ${t.id} | Command: '${cmdPreview}'${ownerInfo}${cwdInfo} | Status: running\n`;
    }
    return text;
}

export function extractTodos(tasks?: Task[], session?: Session | null): string {
    const todoList = tasks ?? session?.tasks ?? sessionStore.getSnapshot()?.tasks ?? [];
    if (!Array.isArray(todoList) || todoList.length === 0) return '';

    let text = '\n\nTodos (Tasks):\n';
    for (const t of todoList) {
        const namePreview = t.name ? t.name.replace(/\s+/g, ' ').trim() : '';
        const descPreview = t.description ? t.description.replace(/\s+/g, ' ').trim() : '';
        const desc = descPreview && descPreview !== namePreview ? `: ${descPreview}` : '';
        text += `- ID: ${t.id} | [${t.status}] ${namePreview}${desc}\n`;
    }
    return text;
}

export function extractRunningSubagents(agents?: SubAgentInfo[]): string {
    const allAgents = agents ?? subAgentManager.getAll();
    if (!Array.isArray(allAgents)) return '';
    const running = allAgents.filter(a => a.status === 'running');
    if (running.length === 0) return '';

    let text = '\n\nRunning Subagents:\n';
    for (const a of running) {
        const toolInfo = a.currentTool ? ` | Current Tool: ${a.currentTool}` : '';
        const promptPreview = a.prompt ? a.prompt.replace(/\s+/g, ' ').trim() : '';
        const truncatedPrompt = promptPreview.length > 100 ? promptPreview.slice(0, 97) + '...' : promptPreview;
        text += `- ID: ${a.id} | Role: ${a.role}${toolInfo} | Status: running | Prompt: "${truncatedPrompt}"\n`;
    }
    return text;
}

export function extractActiveTasksAndSubagents(options?: ActiveCompactionStateOptions): string {
    let result = '';
    result += extractRunningShellTasks(options?.shellTasks);
    result += extractTodos(options?.tasks, options?.session);
    result += extractRunningSubagents(options?.subagents);
    return result;
}

export function buildHeuristicSummary(messages: ChatMessage[], activeOptions?: ActiveCompactionStateOptions): string {
    const userQueries: string[] = [];

    for (const m of messages) {
        if (m.role === 'user' && m.content) {
            const firstLine = m.content.trim().split('\n')[0];
            if (firstLine) {
                userQueries.push(firstLine.length > 50 ? firstLine.substring(0, 47) + '...' : firstLine);
            }
        }
    }
    
    let summary = `[SYSTEM NOTE: Older conversation history was truncated due to provider errors.`;
    
    if (userQueries.length > 0) {
        summary += `\n\nRecent User Topics:\n`;
        const recent = userQueries.slice(-5);
        recent.forEach(q => summary += `- "${q}"\n`);
    }

    summary += extractFileActivity(messages);

    const activeTasksAndSubagents = extractActiveTasksAndSubagents(activeOptions);
    if (activeTasksAndSubagents) {
        summary += activeTasksAndSubagents;
    }
    
    summary += `\n\nIf the user references past context, you may need to ask for clarification, but you can assume the active work was focused on the files listed above.]`;

    return summary;
}

export async function compactMessages(
    messages: ChatMessage[],
    flags: SessionFlag[],
    options: CompactOptions
): Promise<{ success: boolean; summary?: string | undefined; messageIndex?: number; error?: string | undefined, tokenCount?: number}> {

    const { provider, model, providerConfig, keepRecentCount = 10, onChunk, maxTokens, currentTokens: explicitTokens } = options;
    const session = options.session ?? sessionStore.getSnapshot();
    const currentTokens = explicitTokens ?? session?.lastPromptTokens;

    // Scope all work to the tail after the latest compaction, so we never
    // re-summarize content already covered by a prior summary.
    const latestCompaction = [...flags].reverse().find(f => f.subtype === 'compaction') as CompactionFlag | undefined;
    const compactionOffset = latestCompaction?.messageIndex ?? 0;
    const scopedMessages = messages.slice(compactionOffset);

    const systemMessage = messages.find((m) => m.role === 'system') || messages[0];
    if (!systemMessage) {
        return { success: false, error: 'Failed to locate system message.' };
    }

    if (scopedMessages.length <= keepRecentCount) {
        return { success: false, error: 'History is already compact enough.'};
    }

    // Collect ALL context_level flags after the compaction offset, sorted by tokens ascending.
    // These serve as granular checkpoints for choosing where to split.
    const contextFlags = (flags.filter(
        f => f.subtype === 'context_level' && f.messageIndex > compactionOffset
    ) as ContextLevelFlag[]).sort((a, b) => a.tokens - b.tokens);

    let historyToCompact: ChatMessage[] = [];
    let originalSplitIndex = 0;
    let targetFlag: ContextLevelFlag | undefined;

    if (contextFlags.length > 0 && currentTokens != null) {
   
        const compactionBudget = options.compactionBudget ?? COMPACTION_BUDGET;
        const targetTokens = currentTokens - compactionBudget;

        // Pick the largest flag.tokens that is <= targetTokens.
        // This guarantees the preserved tail is at least COMPACTION_BUDGET tokens.
        for (const flag of contextFlags) {
            if (flag.tokens <= targetTokens) {
                targetFlag = flag;
            }
        }

        // If no flag qualifies (every delta < COMPACTION_BUDGET), pick the
        // second-to-last flag — this compacts the most while still preserving at
        // least one flag-interval (~COMPACTION_BUDGET/2) of recent context.
        // If there's only one flag, use it as a last resort.
        if (!targetFlag) {
            const fallbackFlag = contextFlags.length >= 2
                ? contextFlags[contextFlags.length - 2]
                : contextFlags[0];
            if (!fallbackFlag) {
                return { success: false, error: 'No context flags available after compaction offset.' };
            }
            const delta = currentTokens - fallbackFlag.tokens;
            if (delta <= 0) {
                return { success: false, error: 'No new content since last context checkpoint — skipping compaction.' };
            }
            targetFlag = fallbackFlag;
        }

        // At this point targetFlag is guaranteed to be defined (early returns above
        // cover every path where it wouldn't be).
        const splitRefFlag = targetFlag;

        // Find the nearest assistant message at or before the target flag's
        // messageIndex to get a clean split boundary.
        const searchSlice = messages.slice(compactionOffset, splitRefFlag.messageIndex + 1);
        const closestAssistantRelativeIndex = [...searchSlice].reverse().findIndex(m => m.role === 'assistant');

        if (closestAssistantRelativeIndex !== -1) {
            originalSplitIndex = splitRefFlag.messageIndex - closestAssistantRelativeIndex;
        } else {
            originalSplitIndex = splitRefFlag.messageIndex;
        }

        // Ensure we don't regress past the compaction boundary
        if (originalSplitIndex <= compactionOffset) {
            return { success: false, error: 'Nothing to compact — split point is at or before the compaction boundary.' };
        }

        const rawHistory = messages.slice(compactionOffset, originalSplitIndex);
        historyToCompact = rawHistory.filter(m => m.role !== 'system' && m.role !== 'command');
    } else {
        // No context flags available — fall back to keepRecentCount approach
        const fallbackSplitIndex = Math.max(compactionOffset, messages.length - keepRecentCount);
        originalSplitIndex = fallbackSplitIndex;
        const rawHistory = messages.slice(compactionOffset, originalSplitIndex);
        historyToCompact = rawHistory.filter(m => m.role !== 'system' && m.role !== 'command');
    }

    const strategy: CompactionStrategy = options.strategy ?? 'cache';
    const isCacheStrategy = strategy === 'cache';

    if (historyToCompact.length === 0) {
        return { success: false, error: 'No messages to compact after calculating split point.' };
    }

    const activeTasksAndSubagents = extractActiveTasksAndSubagents({
        session,
        shellTasks: options.shellTasks,
        tasks: options.tasks,
        subagents: options.subagents,
    });

    let messagesToSend: ChatMessage[];
    let formattedHistoryLength = 0;
    let promptLength = 0;

    if (isCacheStrategy) {
        let runningMessages: ChatMessage[];
        if (options.effectiveMessages && options.effectiveMessages.length > 0) {
            runningMessages = [...options.effectiveMessages];
        } else {
            const slicedMessages = messages.slice(0, originalSplitIndex);
            runningMessages = buildEffectiveMessages(slicedMessages, flags);
            if (session?.agentMode) {
                runningMessages = applyModeContext(runningMessages);
            }
        }

        const promptText = buildCacheCompactUserPrompt({
            runtimeState: activeTasksAndSubagents || 'No running shell tasks, todos, or running subagents.',
            ...(options.retentionFocus !== undefined ? { retentionFocus: options.retentionFocus } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
        });
        promptLength = promptText.length;

        messagesToSend = [
            ...runningMessages,
            { role: 'user', content: promptText }
        ];
    } else {
        const formattedHistory = formatMessagesForCompaction(historyToCompact);
        formattedHistoryLength = formattedHistory.length;
        const userPrompt = buildCompactUserPrompt({
            conversationText: formattedHistory,
            ...(latestCompaction ? { previousSummary: latestCompaction.summary } : {}),
            // Explicit empty state prevents stale runtime entries surviving from the prior summary.
            runtimeState: activeTasksAndSubagents || 'No running shell tasks, todos, or running subagents.',
            ...(options.retentionFocus !== undefined ? { retentionFocus: options.retentionFocus } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
        });
        promptLength = userPrompt.length;

        messagesToSend = [
            { role: 'system', content: compactSystemPrompt },
            { role: 'user', content: userPrompt }
        ];
    }

    const maxAttempts = options.maxAttempts ?? 3;
    let attempt = 0;
    const baseDelayMs = options.baseDelayMs ?? 1000;

    const toolsToSend = isCacheStrategy ? options.tools : undefined;

    while (attempt < maxAttempts) {
        if (options.signal?.aborted) {
            return { success: false, error: 'Compaction aborted.' };
        }
        try {
            const callStart = Date.now();
            const stream = await provider.chat({
                model,
                messages: messagesToSend,
                ...(toolsToSend && toolsToSend.length > 0 ? { tools: toolsToSend, toolChoice: 'none' as const } : {}),
                ...(maxTokens !== undefined ? { maxTokens } : {}),
                ...(providerConfig ? { config: providerConfig } : {}),
                ...(options.signal ? { signal: options.signal } : {}),
            });

        let fullResponse = '';
        let summaryTokens = 0;
        let stopReason = '';
        let firstTokenTime: number | null = null;
        let iterationUsage: TokenUsage | null = null;

        for await (const chunk of stream) {
            if (options.signal?.aborted) {
                return { success: false, error: 'Compaction aborted.' };
            }
            if (firstTokenTime === null && (chunk.content || chunk.thinking)) {
                firstTokenTime = Date.now();
            }
            if (chunk.content) {
                fullResponse += chunk.content;
                if (onChunk) onChunk(chunk.content);
            }
            if (chunk.usage) {
                iterationUsage = coalesceTokenUsage(iterationUsage, chunk.usage);
                summaryTokens = iterationUsage.completion_tokens;
            }
            if (chunk.stopReason) {
                stopReason = chunk.stopReason;
            }
        }

        if (options.signal?.aborted) {
            return { success: false, error: 'Compaction aborted.' };
        }

        if (iterationUsage) {
            recordLlmUsage({
                source: 'compaction',
                provider: provider.name || 'unknown',
                baseUrl: providerConfig?.baseUrl,
                model,
                usage: iterationUsage,
                sessionId: session?.id,
                projectPath: session?.rootPath,
                durationMs: Date.now() - callStart,
                ...(firstTokenTime !== null ? { ttftMs: Math.max(0, firstTokenTime - callStart) } : {}),
                ...(stopReason ? { stopReason } : {}),
            });
        }

        if (!fullResponse.trim()) {
            const err = new Error('Failed to generate a compact summary: empty response from AI provider.');
            (err as any).retryable = true;
            throw err;
        }

        const summary = extractSummary(fullResponse, stopReason);
        if (summary === null) {
            const err = new Error(`Failed to generate a compact summary: invalid summary or incomplete response (stop reason: ${stopReason || 'missing'}).`);
            (err as any).retryable = true;
            throw err;
        }
        fullResponse = summary;

        try {
            const debugData = {
                timestamp: new Date().toISOString(),
                strategy: isCacheStrategy ? 'cache' : 'transcript',
                originalSplitIndex,
                compactionOffset,
                compactedMessagesCount: historyToCompact.length,
                scopedMessagesCount: scopedMessages.length,
                totalMessagesCount: messages.length,
                messagesSentCount: messagesToSend.length,
                formattedHistoryLength,
                promptLength,
                summaryLength: fullResponse.length,
                summaryTokens,
                summary: fullResponse,
                targetFlag: targetFlag ? {
                    messageIndex: targetFlag.messageIndex,
                    tokens: targetFlag.tokens,
                    timestamp: targetFlag.timestamp,
                } : null,
                contextFlagsCount: contextFlags.length,
                contextFlagsSummary: contextFlags.map(f => ({
                    messageIndex: f.messageIndex,
                    tokens: f.tokens,
                })),
                currentTokens,
            };
            const currentSessionId = sessionStore.getSnapshot()?.id;
            const debugDir = currentSessionId
                ? getSessionDir(currentSessionId)
                : os.tmpdir();
            await fs.mkdir(debugDir, { recursive: true });
            const debugFile = path.join(debugDir, `compaction_debug_${Date.now()}.json`);
            await fs.writeFile(debugFile, JSON.stringify(debugData, null, 2));
            console.log(`Saved compaction debug info to ${debugFile}`);
        } catch (err) {
            console.error('Failed to save compaction debug info:', err);
        }
        // Use the target flag's delta — since we specifically chose a flag that
        // preserves ~COMPACTION_BUDGET tokens, this estimate is reliable.
        const preservedTokenCount = targetFlag && currentTokens != null
            ? (currentTokens - targetFlag.tokens) + summaryTokens
            : summaryTokens;
        return { success: true, summary: fullResponse, messageIndex: originalSplitIndex, tokenCount: preservedTokenCount };
    } catch (err: any) {
        if (options.signal?.aborted || err?.name === 'AbortError') {
            return { success: false, error: 'Compaction aborted.' };
        }
        attempt++;
        if (!isRetryableError(err) || attempt >= maxAttempts) {
            return { success: false, error: `Compaction failed; history preserved: ${err.message}` };
        }

        options.onStatus?.(`Compaction failed (attempt ${attempt}). Retrying...`);

        const delay = baseDelayMs > 0
            ? (baseDelayMs * Math.pow(2, attempt - 1)) + (Math.random() * 500)
            : 0;
        if (delay > 0) {
            await new Promise(r => setTimeout(r, delay));
        }
    }
    }

    return { success: false, error: 'Unexpected end of compaction retry loop' };
}

/**
 * Compacts the conversation history of a session by summarizing older messages
 * while retaining the system prompt and a specified window of recent messages.
 */
export async function compactSession(options: CompactOptions): Promise<CompactResult> {
    const {model, provider, keepRecentCount, onChunk, providerConfig, trigger, onStatus, onStreamingChange} = options;
    
    if (isCompacting) {
        return {
            success: false,
            originalCount: 0,
            compactedCount: 0,
            preservedRecentCount: 0,
            error: 'Compaction is already in progress.'
        };
    }

    const session = options.session ?? sessionStore.getSnapshot();
    if (!session || !session.messages || session.messages.length === 0) {
        return {
            success: false,
            originalCount: 0,
            compactedCount: 0,
            preservedRecentCount: 0,
            error: 'No active session or messages found to compact.'
        };
    }

    isCompacting = true;
    if (trigger === "system"){
        onStatus?.('auto-compacting session...')
    } else {
        onStreamingChange?.(true);
        onStatus?.("Compacting Session...")
    }

    try {
        const flags = session.flags || [];
        const strategy = options.strategy ?? session?.settings?.compactionStrategy ?? 'cache';
        const result = await compactMessages(session.messages, flags, {
            ...options,
            strategy,
            session,
        });
        if (!result.success) {
            return {
                success: false,
                originalCount: session.messages.length,
                compactedCount: session.messages.length,
                preservedRecentCount: 0,
                error: result.error
            };
        }

        const updateTime = new Date().toISOString();

        const compactionFlag: CompactionFlag = {
            subtype: "compaction",
            timestamp: updateTime,
            model: options.model,
            messageIndex: result.messageIndex!,
            summary: result.summary!,
        };

        const contextFlag: ContextLevelFlag = {
            subtype: 'context_level',
            contextLength: session.contextLength,
            messageIndex: session.messages.length,
            timestamp: updateTime,
            tokens: result.tokenCount!,
        }

        let updatedSession: Session | undefined;

        sessionStore.updateSession((prev) => {
            if (!prev) return prev!;
            if (options.session?.id && prev.id && prev.id !== options.session.id) return prev;
            
            const filteredFlags = (prev.flags || []).filter(f => 
                f.subtype !== 'context_level' || f.messageIndex <= result.messageIndex!
            );
            
            const next: Session = {
                ...prev,
                lastPromptTokens: result.tokenCount ?? prev.lastPromptTokens,
                flags: [...filteredFlags, compactionFlag, contextFlag],
                updatedAt: updateTime
            };
            updatedSession = next;
            return next;
        });

        if (!updatedSession) {
            const filteredFlags = (session.flags || []).filter(f => 
                f.subtype !== 'context_level' || f.messageIndex <= result.messageIndex!
            );
            updatedSession = {
                ...session,
                lastPromptTokens: result.tokenCount ?? session.lastPromptTokens,
                flags: [...filteredFlags, compactionFlag, contextFlag],
                updatedAt: updateTime
            };
        }

        return {
            success: true,
            summary: result.summary,
            originalCount: session.messages.length,
            compactedCount: session.messages.length,
            preservedRecentCount: session.messages.length - result.messageIndex!,
            message: `Successfully compacted conversation history up to message ${result.messageIndex!}.`,
            tokenCount: result.tokenCount,
            session: updatedSession,
        };
    } catch (error: any) {
        return {
            success: false,
            originalCount: session.messages.length,
            compactedCount: session.messages.length,
            preservedRecentCount: 0,
            error: `Failed to compact conversation: ${error?.message || String(error)}`
        };
    } finally {
        isCompacting = false;

        if (trigger !== "system") {
            onStreamingChange?.(false);
            onStatus?.('Ready');
        }
    }
}

/**
 * Compacts conversation history using the second path (cache-based),
 * reusing the current running messages sent to the model with an attached compact prompt.
 */
export async function compactMessagesWithCache(
    messages: ChatMessage[],
    flags: SessionFlag[],
    options: Omit<CompactOptions, 'strategy'>
): Promise<{ success: boolean; summary?: string | undefined; messageIndex?: number; error?: string | undefined; tokenCount?: number }> {
    return compactMessages(messages, flags, { ...options, strategy: 'cache' });
}

/**
 * Compacts the session history using the cache-based compaction path.
 */
export async function compactSessionWithCache(
    options: Omit<CompactOptions, 'strategy'>
): Promise<CompactResult> {
    return compactSession({ ...options, strategy: 'cache' });
}

export interface PrepareEffectiveMessagesOptions {
    history: ChatMessage[];
    flags: SessionFlag[];
    usageRatio: number;
    provider: AIProvider;
    model: string;
    providerConfig?: ProviderConnectionConfig | undefined;
    maxTokens?: number | undefined;
    currentTokens?: number | undefined;
    session?: Session | undefined;
    shellTasks?: ShellTask[] | undefined;
    tasks?: Task[] | undefined;
    subagents?: SubAgentInfo[] | undefined;
    strategy?: CompactionStrategy | undefined;
    effectiveMessages?: ChatMessage[] | undefined;
    signal?: AbortSignal | undefined;
    tools?: ToolDefinition[] | undefined;
    /** Context usage ratio that triggers automatic compaction. */
    compactionThreshold?: number | undefined;
    /** Tokens preserved after compaction. */
    compactionBudget?: number | undefined;
    /** When false, automatic compaction is skipped. */
    autoCompact?: boolean | undefined;
    onStatus?: ((status: string) => void) | undefined;
}

export interface PrepareEffectiveMessagesResult {
    effectiveMessages: ChatMessage[];
    newCompactionFlag?: CompactionFlag | undefined;
    compactedTokens?: number | undefined;
}

export async function prepareEffectiveMessages(options: PrepareEffectiveMessagesOptions): Promise<PrepareEffectiveMessagesResult> {
    let { history, flags, usageRatio, provider, model, providerConfig, maxTokens, currentTokens, session, shellTasks, tasks, subagents, strategy, effectiveMessages: customEffectiveMessages, signal, tools, compactionThreshold, compactionBudget, autoCompact, onStatus } = options;
    let newCompactionFlag: CompactionFlag | undefined;
    let compactedTokens: number | undefined;
    const activeFlags: SessionFlag[] = flags ? [...flags] : [];

    if (autoCompact !== false && !signal?.aborted && !isCompactingSession() && usageRatio >= (compactionThreshold ?? COMPACTION_THRESHOLD)) {
        isCompacting = true;
        onStatus?.('auto-compacting session...');
        try {
            const resolvedStrategy = strategy ?? session?.settings?.compactionStrategy ?? sessionStore.getSnapshot()?.settings?.compactionStrategy;
            const result = await compactMessages(history, activeFlags, {
                model,
                provider,
                providerConfig,
                maxTokens,
                keepRecentCount: 10,
                currentTokens,
                session,
                shellTasks,
                tasks,
                subagents,
                strategy: resolvedStrategy,
                effectiveMessages: customEffectiveMessages,
                signal,
                tools,
                ...(compactionBudget !== undefined ? { compactionBudget } : {}),
                ...(onStatus ? { onStatus } : {}),
            });

            if (!signal?.aborted && result.success && result.summary) {
                const createdFlag: CompactionFlag = {
                    subtype: "compaction",
                    timestamp: new Date().toISOString(),
                    model,
                    messageIndex: result.messageIndex!,
                    summary: result.summary,
                    trigger: "system",
                    tokens: result.tokenCount,
                };
                newCompactionFlag = createdFlag;
                compactedTokens = result.tokenCount;
                activeFlags.push(createdFlag);
            }
        } finally {
            isCompacting = false;
        }
    }
    
    const effectiveMessages = buildEffectiveMessages(history, activeFlags);

    return { effectiveMessages, newCompactionFlag, compactedTokens };
}

/**
 * Resolves the highest context token count recorded so far by inspecting
 * the most recent compaction or context_level boundary flag.
 */
export function getHighestContextTokens(flags: SessionFlag[]): number {
    const lastBoundary = [...flags].reverse().find(f => f.subtype === 'compaction' || f.subtype === 'context_level');
    return lastBoundary?.subtype === 'context_level' ? ((lastBoundary as ContextLevelFlag).tokens ?? 0) : 0;
}

export interface MaybeCreateContextLevelFlagOptions {
    currentUsageTokens: number;
    highestContextTokens: number;
    resolvedContextLength: number;
    messageCount: number;
    /** Tokens preserved after compaction; controls checkpoint spacing. */
    compactionBudget?: number | undefined;
}

/**
 * Determines whether usage has crossed a new token-interval milestone and,
 * if so, creates a ContextLevelFlag. Returns the flag (or null) and the
 * potentially updated highestContextTokens value.
 */
export function maybeCreateContextLevelFlag({
    currentUsageTokens,
    highestContextTokens,
    resolvedContextLength,
    messageCount,
    compactionBudget,
}: MaybeCreateContextLevelFlagOptions): { flag: ContextLevelFlag | null; highestContextTokens: number } {
    const FLAG_INTERVAL = Math.max(1000, Math.floor((compactionBudget ?? COMPACTION_BUDGET) / 2));
    const flooredTokens = Math.floor(currentUsageTokens / FLAG_INTERVAL) * FLAG_INTERVAL;
    const flooredHighest = Math.floor(highestContextTokens / FLAG_INTERVAL) * FLAG_INTERVAL;

    if (flooredTokens > flooredHighest && flooredTokens > 0) {
        const flag: ContextLevelFlag = {
            subtype: "context_level",
            timestamp: new Date().toISOString(),
            tokens: currentUsageTokens,
            contextLength: resolvedContextLength,
            messageIndex: messageCount,
        };
        return { flag, highestContextTokens: currentUsageTokens };
    }

    return { flag: null, highestContextTokens };
}
