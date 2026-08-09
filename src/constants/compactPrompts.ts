export const getCompactPrompt = async (conversationText: string) => {
    return `
You are summarizing your own prior conversation history as an AI coding assistant.
Write this summary in the first person ("I have...", "The user asked me to...").
This summary will act as your continued memory.

Capture everything needed to seamlessly continue work without the original messages:

CURRENT TASK & GOAL
- What the user requested.
- Agreed objectives and scope.

MODE & WORKFLOW STATE
- Current mode (plan vs build).
- Progress status and current phase.

PLAN & TASK LIST
- The plan outline if one exists.
- Task status breakdown (completed, in-progress, pending, failed).

FILES & CHANGES
- Key files I have read, written, or modified.
- Critical logic additions, refactorings, or deletions.
- File paths and line ranges where essential.

DECISIONS & CONSTRAINTS
- Architecture/design choices, trade-offs, user-specified constraints, or rejected options.

ERRORS & UNRESOLVED ISSUES
- Any active errors, broken tests, or pending questions for the user.

REMAINING WORK
- Exact next steps to complete the task.

Formatting guidelines:
- Be precise and concise.
- Preserve exact file paths, symbol names, and error trace snippets verbatim.
- Omit conversational filler, status noise, and repetitive logs.

Conversation history to compact:
${conversationText}
`.trim();
};
