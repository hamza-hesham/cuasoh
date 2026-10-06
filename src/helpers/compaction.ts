import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { isRetryableError } from './retryErrors.js';
import type { ChatMessage, AIProvider, ProviderConnectionConfig } from '../providers/types.js';
import type { Session, SessionFlag, CompactionFlag, ContextLevelFlag } from '../state/sessions.js';
import { sessionStore } from '../state/SessionProvider.js';
import { getSessionDir } from '../state/paths.js';
import { setGlobalStatus, setGlobalIsStreaming } from '../state/UIProvider.js';
import { compactSystemPrompt, getCompactUserPrompt } from '../constants/compactPrompts.js';
import { COMPACTION_BUDGET, COMPACTION_THRESHOLD } from '../constants/defaults.js';

export interface CompactOptions {
    session?: Session | undefined;
    provider: AIProvider;
    model: string;
    providerConfig?: ProviderConnectionConfig | undefined;
    keepRecentCount?: number | undefined;
    onChunk?: ((chunk: string) => void) | undefined;
    trigger?: "user" | "system";
    maxTokens?: number | undefined;
}

export interface CompactResult {
    success: boolean;
    summary?: string | undefined;
    originalCount: number;
    compactedCount: number;
    preservedRecentCount: number;
    message?: string | undefined;
    error?: string | undefined;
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
                    
                    if (['default_api:write_to_file', 'default_api:multi_replace_file_content', 'default_api:replace_file_content'].includes(tc.function.name)) {
                        if (args.TargetFile) modifiedFiles.add(path.basename(args.TargetFile));
                    }
                    if (['default_api:view_file', 'default_api:list_dir'].includes(tc.function.name)) {
                        if (args.AbsolutePath) viewedFiles.add(path.basename(args.AbsolutePath));
                        if (args.DirectoryPath) viewedFiles.add(path.basename(args.DirectoryPath));
                    }
                } catch (e) {
                    // Ignore parse errors from malformed arguments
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

export function buildHeuristicSummary(messages: ChatMessage[]): string {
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
    
    summary += `\n\nIf the user references past context, you may need to ask for clarification, but you can assume the active work was focused on the files listed above.]`;

    return summary;
}

export async function compactMessages(
    messages: ChatMessage[],
    flags: SessionFlag[],
    options: Omit<CompactOptions, 'session'>
): Promise<{ success: boolean; summary?: string | undefined; messageIndex?: number; error?: string | undefined, tokenCount?: number}> {

    const { provider, model, providerConfig, keepRecentCount = 10, onChunk, maxTokens } = options;
    const session = sessionStore.getSnapshot();
    const currentTokens = session?.lastPromptTokens;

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
   
        const targetTokens = currentTokens - COMPACTION_BUDGET;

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

    if (historyToCompact.length === 0) {
        return { success: false, error: 'No messages to compact after calculating split point.' };
    }

    const formattedHistory = formatMessagesForCompaction(historyToCompact);
    const userPrompt = getCompactUserPrompt(formattedHistory, latestCompaction?.summary, maxTokens);

    const maxAttempts = 3;
    let attempt = 0;
    let baseDelayMs = 1000;

    while (attempt < maxAttempts) {
        try {
            const stream = await provider.chat({
            model,
            messages: [
                { role: 'system', content: compactSystemPrompt },
                { role: 'user', content: userPrompt }
            ],
            ...(maxTokens !== undefined ? { maxTokens } : {}),
            ...(providerConfig ? { config: providerConfig } : {})
        });

        let fullResponse = '';
        let summaryTokens = 0;

        for await (const chunk of stream) {
            if (chunk.content) {
                fullResponse += chunk.content;
                if (onChunk) onChunk(chunk.content);
            }
            if (chunk.usage) {
                summaryTokens = chunk.usage.completion_tokens;
            }
        }

        if (!fullResponse.trim()) {
            return { success: false, error: 'Failed to generate a compact summary: empty response from AI provider.' };
        }

        const fileActivity = extractFileActivity(historyToCompact);
        if (fileActivity) {
            fullResponse += `\n\n[System Note: The following files were actively being worked on in the summarized period:]${fileActivity}`;
        }

        try {
            const debugData = {
                timestamp: new Date().toISOString(),
                originalSplitIndex,
                compactionOffset,
                compactedMessagesCount: historyToCompact.length,
                scopedMessagesCount: scopedMessages.length,
                totalMessagesCount: messages.length,
                formattedHistoryLength: formattedHistory.length,
                promptLength: userPrompt.length,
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
        attempt++;
        if (!isRetryableError(err) || attempt >= maxAttempts) {
            console.error(`Compaction failed completely. Falling back to heuristic summary. Error: ${err.message}`);
            const fallbackSummary = buildHeuristicSummary(historyToCompact);
            
            const fallbackTokens = 150;
            const preservedTokenCount = targetFlag && currentTokens != null
                ? (currentTokens - targetFlag.tokens) + fallbackTokens
                : fallbackTokens;

            setGlobalStatus("Compaction failed. Older history truncated.");
            return { success: true, summary: fallbackSummary, messageIndex: originalSplitIndex, tokenCount: preservedTokenCount };
        }

        setGlobalStatus(`Compaction failed (attempt ${attempt}). Retrying...`);

        const delay = (baseDelayMs * Math.pow(2, attempt - 1)) + (Math.random() * 500);
        await new Promise(r => setTimeout(r, delay));
    }
    }

    return { success: false, error: 'Unexpected end of compaction retry loop' };
}

/**
 * Compacts the conversation history of a session by summarizing older messages
 * while retaining the system prompt and a specified window of recent messages.
 */
export async function compactSession(options: CompactOptions): Promise<CompactResult> {
    const {model, provider, keepRecentCount, onChunk, providerConfig, trigger} = options;
    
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
        setGlobalStatus('auto-compacting session...')    
    } else {
        setGlobalIsStreaming(true);
        setGlobalStatus("Compacting Session...")
    }

    try {
        const flags = session.flags || [];
        const result = await compactMessages(session.messages, flags, options);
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

        sessionStore.updateSession((prev) => {
            if (!prev) return prev!;
            
            const filteredFlags = (prev.flags || []).filter(f => 
                f.subtype !== 'context_level' || f.messageIndex <= result.messageIndex!
            );
            
            return {
                ...prev,
                flags: [...filteredFlags, compactionFlag, contextFlag],
                updatedAt: new Date().toISOString()
            };
        });

        return {
            success: true,
            summary: result.summary,
            originalCount: session.messages.length,
            compactedCount: session.messages.length,
            preservedRecentCount: session.messages.length - result.messageIndex!,
            message: `Successfully compacted conversation history up to message ${result.messageIndex!}.`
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
            setGlobalIsStreaming(false);
            setGlobalStatus('Ready');
        }
    }
}

export interface PrepareEffectiveMessagesOptions {
    history: ChatMessage[];
    flags: SessionFlag[];
    usageRatio: number;
    provider: AIProvider;
    model: string;
    providerConfig?: ProviderConnectionConfig | undefined;
    maxTokens?: number | undefined;
}

export async function prepareEffectiveMessages(options: PrepareEffectiveMessagesOptions): Promise<{
    effectiveMessages: ChatMessage[];
    newCompactionFlag?: CompactionFlag | undefined;
}> {
    let { history, flags, usageRatio, provider, model, providerConfig, maxTokens } = options;
    let newCompactionFlag: CompactionFlag | undefined;

    if (!isCompactingSession() && usageRatio >= COMPACTION_THRESHOLD) {
        await compactSession({model, provider, providerConfig, maxTokens, keepRecentCount: 10, trigger: "system"});

        // compactSession updates the session store with new compaction + context
        // flags.  Re-read the snapshot so buildEffectiveMessages sees them.
        const freshSession = sessionStore.getSnapshot();
        if (freshSession) {
            history = freshSession.messages;
            flags = freshSession.flags || [];

            // Surface the new compaction flag to the caller so it can sync its
            // own local state (e.g. effectiveFlags in agentLoop).
            const latest = [...flags].reverse().find(f => f.subtype === 'compaction') as CompactionFlag | undefined;
            if (latest) {
                newCompactionFlag = latest;
            }
        }
    }
    
    const effectiveMessages = buildEffectiveMessages(history, flags);

    return { effectiveMessages, newCompactionFlag };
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
}: MaybeCreateContextLevelFlagOptions): { flag: ContextLevelFlag | null; highestContextTokens: number } {
    const FLAG_INTERVAL = Math.max(1000, Math.floor(COMPACTION_BUDGET / 2));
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
