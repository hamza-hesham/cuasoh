import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../providers/types.js";
import type { CompactionFlag, ContextLevelFlag, Session } from "../../state/sessions.js";
import { applySessionFlag, createUserTurnMessage } from "../turn.js";

function makeSession(overrides?: Partial<Session>): Session {
    return {
        id: "sess-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 131_072,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: "plan",
        rootPath: "/workspace",
        settings: {},
        ...overrides,
    };
}

describe("createUserTurnMessage", () => {
    it("attaches full mode instructions on the first user turn and trims content", () => {
        const msg = createUserTurnMessage("  hello world  ", "plan", []);
        expect(msg.role).toBe("user");
        expect(msg.content).toBe("hello world");
        expect(msg.metadata?.modeContext).toEqual({ mode: "plan", full: true });
        expect(typeof msg.metadata?.time).toBe("string");
    });

    it("omits full mode instructions when already visible in history", () => {
        const history: ChatMessage[] = [
            {
                role: "user",
                content: "first",
                metadata: { modeContext: { mode: "plan", full: true } },
            },
            { role: "assistant", content: "ok" },
        ];
        const msg = createUserTurnMessage("second", "plan", history);
        expect(msg.metadata?.modeContext).toEqual({ mode: "plan", full: false });
    });

    it("re-attaches full mode instructions after compaction drops the earlier user message", () => {
        const history: ChatMessage[] = [
            { role: "system", content: "sys" },
            {
                role: "user",
                content: "first",
                metadata: { modeContext: { mode: "plan", full: true } },
            },
            { role: "assistant", content: "ok" },
            { role: "user", content: "followup" },
            { role: "assistant", content: "done" },
        ];
        const flags: CompactionFlag[] = [
            {
                subtype: "compaction",
                timestamp: "2026-01-01T00:01:00.000Z",
                messageIndex: 3,
                summary: "Summary",
            },
        ];
        const msg = createUserTurnMessage("after compact", "plan", history, flags);
        expect(msg.metadata?.modeContext).toEqual({ mode: "plan", full: true });
    });
});

describe("applySessionFlag", () => {
    it("appends a new context_level flag and refreshes updatedAt", () => {
        const session = makeSession();
        const flag: ContextLevelFlag = {
            subtype: "context_level",
            timestamp: "2026-01-01T00:05:00.000Z",
            tokens: 12000,
            contextLength: 131_072,
            messageIndex: 4,
        };
        const updated = applySessionFlag(session, flag);
        expect(updated).not.toBe(session);
        expect(updated.flags).toEqual([flag]);
        expect(updated.lastPromptTokens).toBe(0);
        expect(updated.updatedAt).not.toBe(session.updatedAt);
    });

    it("returns the exact same session reference for an exact duplicate flag", () => {
        const flag: ContextLevelFlag = {
            subtype: "context_level",
            timestamp: "2026-01-01T00:05:00.000Z",
            tokens: 12000,
            contextLength: 131_072,
            messageIndex: 4,
        };
        const session = makeSession({ flags: [flag] });
        const updated = applySessionFlag(session, { ...flag });
        expect(updated).toBe(session);
    });

    it("deduplicates compaction flags at the same messageIndex even with different timestamps", () => {
        const existing: CompactionFlag = {
            subtype: "compaction",
            timestamp: "2026-01-01T00:05:00.000Z",
            messageIndex: 6,
            summary: "First summary",
            tokens: 4500,
        };
        const session = makeSession({ flags: [existing], lastPromptTokens: 4500 });
        const duplicate: CompactionFlag = {
            subtype: "compaction",
            timestamp: "2026-01-01T00:06:00.000Z",
            messageIndex: 6,
            summary: "Duplicate summary",
            tokens: 4600,
        };
        const updated = applySessionFlag(session, duplicate);
        expect(updated).toBe(session);
    });

    it("updates lastPromptTokens when appending a compaction flag with tokens", () => {
        const session = makeSession({ lastPromptTokens: 90_000 });
        const compaction: CompactionFlag = {
            subtype: "compaction",
            timestamp: "2026-01-01T00:10:00.000Z",
            messageIndex: 8,
            summary: "Compacted",
            tokens: 7200,
        };
        const updated = applySessionFlag(session, compaction);
        expect(updated).not.toBe(session);
        expect(updated.flags).toEqual([compaction]);
        expect(updated.lastPromptTokens).toBe(7200);
    });
});
