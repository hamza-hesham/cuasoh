import type { AIProvider, ChatMessage, ProviderConnectionConfig } from "../providers/types.js";
import type { Session } from "../state/sessions.js";

/** Longest user text handed to the title model; the request's intent is established well before this. */
const MAX_PROMPT_INPUT = 2000;

/** Upper bound on a stored title, so it never dominates a single-line UI surface. */
const MAX_TITLE_LENGTH = 60;

export const TITLE_AGENT_SYSTEM_PROMPT = `
You name coding sessions. Given a user's first request, reply with a title for that session.

Rules:
- 2 to 5 words.
- Describe the task, not the greeting (e.g. "Add JWT auth middleware", not "User says hello").
- Imperative phrasing, no trailing punctuation.
- No surrounding quotes, no markdown, no emoji.
- Output only the title. Never explain it.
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
    // `title` is read structurally: it is not yet a field on Session, so widening keeps this
    // predicate correct the moment persistence lands without changing it again.
    const { title } = session as Session & { title?: string };
    if (title) return false;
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
}: GenerateSessionTitleOptions): Promise<string | null> {
    const text = (userText ?? "").trim();
    if (!text) return null;

    const messages: ChatMessage[] = [
        { role: "system", content: TITLE_AGENT_SYSTEM_PROMPT },
        { role: "user", content: buildTitleUserPrompt(text) },
    ];

    try {
        const stream = provider.chat({
            model,
            messages,
            ...(providerConfig ? { config: providerConfig } : {}),
            ...(signal ? { signal } : {}),
        });

        let raw = "";
        for await (const chunk of stream) {
            if (signal?.aborted) return null;
            if (chunk.content) raw += chunk.content;
        }

        return normalizeTitle(raw) || null;
    } catch {
        // Cosmetic feature — a failed title is not worth reporting or retrying.
        return null;
    }
}
