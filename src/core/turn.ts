import type { ChatMessage } from "../providers/types.js";
import type { Session, SessionFlag } from "../state/sessions.js";
import { buildEffectiveMessages } from "./compaction.js";
import { buildModeContext, type AgentMode } from "./modes.js";

/**
 * Builds the user turn message for the given prompt, attaching mode instructions
 * against the visible (post-compaction) conversation history.
 */
export function createUserTurnMessage(
    content: string,
    mode: AgentMode,
    history: ChatMessage[],
    flags: SessionFlag[] = []
): ChatMessage {
    const visibleHistory = buildEffectiveMessages(history, flags);
    return {
        role: "user",
        content: content.trim(),
        metadata: {
            time: new Date().toISOString(),
            modeContext: buildModeContext(mode, visibleHistory),
        },
    };
}

/**
 * Appends a session flag if not already recorded, updating `lastPromptTokens`
 * when a compaction checkpoint carries an updated token count.
 * Returns the original session reference unchanged when the flag is a duplicate.
 */
export function applySessionFlag(session: Session, flag: SessionFlag): Session {
    const existing = session.flags || [];
    const isDuplicate = existing.some(
        f =>
            (f.subtype === flag.subtype &&
                f.messageIndex === flag.messageIndex &&
                f.timestamp === flag.timestamp) ||
            (f.subtype === "compaction" &&
                flag.subtype === "compaction" &&
                f.messageIndex === flag.messageIndex)
    );
    if (isDuplicate) return session;
    return {
        ...session,
        flags: [...existing, flag],
        ...(flag.subtype === "compaction" && flag.tokens != null
            ? { lastPromptTokens: flag.tokens }
            : {}),
        updatedAt: new Date().toISOString(),
    };
}
