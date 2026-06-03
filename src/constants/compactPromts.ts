export const getCompactPrompt = async (conversationText: string) => {
    return `
    You are compacting a coding agent's conversation history into a summary that will replace the full history. The agent (Lite Code) operates in plan/build modes.

Capture everything needed to continue work without the original messages:

CURRENT TASK
What the user asked for. What has been agreed on.

MODE & STATE  
Current agent mode (plan/build). Where in the workflow things stand.

PLAN
The written plan if one exists. Task list with statuses (pending/in-progress/completed/failed).

FILES
Every file read or written this session. Key findings from reads. Changes made.

DECISIONS
Any approach choices, rejected alternatives, or constraints the user stated.

REMAINING WORK
What still needs to be done to complete the task.

ERRORS & BLOCKERS
Any unresolved errors or things waiting on the user.

Be specific. Preserve file paths, function names, error messages verbatim. Do not summarize code — reference it by file and line range. Omit small talk and tool scaffolding noise.

Conversation to compact:
${conversationText}
`.trim();
}