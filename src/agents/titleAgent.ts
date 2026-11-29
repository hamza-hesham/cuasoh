import type { AIProvider, ChatMessage, ProviderConnectionConfig, TokenUsage } from "../providers/types.js";
import type { Session } from "../state/sessions.js";
import { coalesceTokenUsage, recordLlmUsage } from "../state/usageStore.js";

/** Longest user text handed to the title model; the request's intent is established well before this. */
const MAX_PROMPT_INPUT = 2000;

/** Upper bound on a stored title, so it never dominates a single-line UI surface. */
const MAX_TITLE_LENGTH = 60;

export const TITLE_AGENT_SYSTEM_PROMPT = `
You generate concise, descriptive titles for software engineering sessions based on the user's initial prompt.

Guidelines:
- 3 to 6 words.
- Specific and informative: highlight the primary technology, feature, component, or error (e.g. "Add Express JWT Auth Middleware", "Fix Dashboard Undefined Map TypeError").
- Action-oriented or descriptive: use clear phrasing (e.g. "Optimize Slow Database Queries", "Setup Docker Compose Postgres Redis").
- Title Case: capitalize important words for clean display.

Strict Rules:
- NEVER use generic filler or conversational meta-phrases (e.g., "Help With...", "Question About...", "Assisting With...", "Fix Bug", "Update Code", "Coding Task").
- Focus on the actual programming task, not greetings or conversational fluff (e.g., "Implement OAuth Login", NOT "User Asks For Help").
- No surrounding quotes, no markdown, no emoji, no trailing punctuation.
- Output ONLY the title text. Never explain, label, or preface it.

Examples:
- User: "Can you help me write an express middleware to verify JWT tokens?"
  Title: Add Express JWT Auth Middleware
- User: "I'm seeing TypeError: Cannot read properties of undefined (reading 'map') in UserList.tsx"
  Title: Fix UserList Undefined Map TypeError
- User: "We need docker-compose setup for postgres and redis caches"
  Title: Setup Docker Compose Postgres Redis
- User: "How does the event loop handle microtasks vs macrotasks in Node.js?"
  Title: Explain Node.js Event Loop Microtasks
- User: "The query in getActiveSubscriptions is running very slowly, can we add an index?"
  Title: Optimize Subscriptions Query Database Index
`.trim();

/**
 * Wraps the first user message so the model knows the title describes that request.
 *
 * @param userText - The session's first user message.
 * @returns The user-role content for the title model.
 */
export function buildTitleUserPrompt(userText: string): string {
    const trimmed = (userText ?? "").trim();
    const body = trimmed.length > MAX_PROMPT_INPUT
        ? trimmed.slice(0, MAX_PROMPT_INPUT)
        : trimmed;
    return `Create a session title for this request:\n\n${body}`;
}

/**
 * Cleans a raw model response into a usable single-line title.
 *
 * Pure: no I/O, no state. Returns an empty string when nothing usable survives cleanup.
 *
 * @param raw - Unprocessed model output.
 * @returns The cleaned title, or '' if the output was unusable.
 */
export function normalizeTitle(raw: string): string {
    if (!raw) return "";

    const firstLine = String(raw)
        .split("\n")
        .map(l => l.trim())
        .find(l => l.length > 0);
    if (!firstLine) return "";

    const cleaned = firstLine
        // Markdown emphasis / heading markers that carry no title content.
        .replace(/^#+\s*/, "")
        .replace(/^[-*]\s+/, "")
        .replace(/[*_`]/g, "")
        // Remove leading "Title:" or "Session Title:" labels emitted by some models.
        .replace(/^(session\s+)?title\s*:\s*/i, "")
        // Paired or stray wrapping quotes and brackets.
        .replace(/^["'“‘(\[<]+/, "")
        .replace(/["'”’)\]>:]+$/, "")
        // Trailing sentence punctuation reads as noise in a one-line label.
        .replace(/[.!?:;,]+$/, "")
        .replace(/\s+/g, " ")
        .trim();

    if (!cleaned) return "";
    return cleaned.length > MAX_TITLE_LENGTH
        ? cleaned.slice(0, MAX_TITLE_LENGTH).trim()
        : cleaned;
}

/**
 * Decides whether the title agent should run for a session.
 *
 * Both conditions are required: a session that already has a title is never re-titled, and a
 * session with any prior user message is never titled retroactively — which also keeps `/clear`
 * (it retains only system messages) from regenerating a title.
 *
 * @param session - The current session, or null when none is loaded.
 * @returns True when the agent should generate a title.
 */
export function shouldGenerateTitle(session: Session | null): boolean {
    if (!session) return false;
    if (session.title) return false;
    return !session.messages.some(m => m.role === "user");
}

export interface GenerateSessionTitleOptions {
    provider: AIProvider;
    providerConfig?: ProviderConnectionConfig | undefined;
    model: string;
    /** The session's first user message. */
    userText: string;
    /** Lets the caller cancel a title request that is no longer needed. */
    signal?: AbortSignal | undefined;
    sessionId?: string | undefined;
    projectPath?: string | undefined;
}

/**
 * Generates a session title with a single, tool-less model call.
 *
 * Intended to be fired without awaiting so it never delays the first real response. Failures
 * are silent and resolve to null — a title is cosmetic, so a provider error must not surface.
 *
 * @param options - Provider, model, and the text to title.
 * @returns The cleaned title, or null if one could not be produced.
 */
export async function generateSessionTitle({
    provider,
    providerConfig,
    model,
    userText,
    signal,
    sessionId,
    projectPath,
}: GenerateSessionTitleOptions): Promise<string | null> {
    const text = (userText ?? "").trim();
    if (!text) return null;

    const messages: ChatMessage[] = [
        { role: "system", content: TITLE_AGENT_SYSTEM_PROMPT },
        { role: "user", content: buildTitleUserPrompt(text) },
    ];

    try {
        const callStart = Date.now();
        const stream = provider.chat({
            model,
            messages,
            ...(providerConfig ? { config: providerConfig } : {}),
            ...(signal ? { signal } : {}),
        });

        let raw = "";
        let firstTokenTime: number | null = null;
        let iterationUsage: TokenUsage | null = null;
        let stopReason: string | undefined = undefined;

        for await (const chunk of stream) {
            if (signal?.aborted) return null;
            if (firstTokenTime === null && (chunk.content || chunk.thinking)) {
                firstTokenTime = Date.now();
            }
            if (chunk.content) raw += chunk.content;
            if (chunk.usage) {
                iterationUsage = coalesceTokenUsage(iterationUsage, chunk.usage);
            }
            if (chunk.stopReason !== undefined) {
                stopReason = chunk.stopReason;
            }
        }

        if (iterationUsage) {
            recordLlmUsage({
                source: "title",
                provider: provider.name || "unknown",
                baseUrl: providerConfig?.baseUrl,
                model,
                usage: iterationUsage,
                sessionId,
                projectPath,
                durationMs: Date.now() - callStart,
                ...(firstTokenTime !== null ? { ttftMs: Math.max(0, firstTokenTime - callStart) } : {}),
                ...(stopReason ? { stopReason } : {}),
            });
        }

        return normalizeTitle(raw) || null;
    } catch {
        // Cosmetic feature — a failed title is not worth reporting or retrying.
        return null;
    }
}
