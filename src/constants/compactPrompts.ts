export interface CompactPromptOptions {
  runtimeState?: string | undefined;
  retentionFocus?: string | undefined;
  maxTokens?: number | undefined;
}

export const buildCompactUserPrompt = (o?: CompactPromptOptions): string => {
  const section = (name: string, body?: string) =>
    body?.trim() ? `<${name}>\n${body.trim()}\n</${name}>\n\n` : "";

  const runtimeBlock = section("runtime_state", o?.runtimeState);
  const retentionBlock = section("retention_focus", o?.retentionFocus);
  const budgetTokens = o?.maxTokens ?? 2500;

  return (
    "Summarize and compact the conversation history above into a dense working-memory summary.\n" +
    "Your summary will replace the prior message history, and the agent will resume from your summary alone. Anything you omit is lost; anything you invent will be believed.\n\n" +
    runtimeBlock +
    retentionBlock +
    "## Rules\n" +
    "1. Third person, dense, no narration or pleasantries.\n" +
    "2. Quote exactly: file paths, commands, error strings, failing test names, line numbers, key type signatures. Paraphrase everything else.\n" +
    "3. Never invent. If the conversation above doesn't show it, it isn't in the summary. Don't answer open questions.\n" +
    "4. User instructions are sacred. Any rule, preference, correction, or constraint the user stated (\"use pnpm\", \"don't touch migrations\", \"that approach is wrong\") goes in \"User Instructions\" near-verbatim. Never paraphrase them into the goal and never prune them.\n" +
    "5. File status:\n" +
    "   - Verified: a passing test/build/typecheck ran AFTER the last edit to it, or the user confirmed.\n" +
    "   - Applied: edit succeeded but isn't testable (config, docs, rename); the tool result is the evidence.\n" +
    "   - Unverified: edited with no later passing run. Any edit after a passing run resets Verified to Unverified.\n" +
    "   - Failing: last run failed. Include the exact error.\n" +
    "6. Task status follows the same rules. Completed means Verified or Applied, with the evidence in a few words.\n" +
    "7. Dead ends: keep every rejected approach with why it failed. Delete fixed typos and transient errors, never rejected approaches.\n" +
    "8. If a tool output or file was truncated, say it was only partially read and keep any spillover path.\n" +
    "9. Commands: keep only the latest outcome per distinct command, as `cmd` -> pass/fail + key line.\n\n" +
    "## Staying within budget\n" +
    "When the summary would exceed the budget, cut in this order and stop when it fits:\n" +
    "1. Completed items older than this update: collapse to one line each.\n" +
    "2. Referenced/Read file notes with no bearing on next steps.\n" +
    "3. Resolved errors and superseded commands.\n" +
    "4. Detail inside Technical Context.\n" +
    "Never cut: User Instructions, Dead Ends, Open Questions, Next Steps, anything Unverified/Failing.\n\n" +
    "## Output\n" +
    "Output only the markdown sections below, nothing before or after, using exactly these sections in this order. Write \"None\" for empty sections.\n\n" +
    "## User Instructions\n" +
    "## Goal\n" +
    "Objective, constraints, scope boundaries.\n" +
    "## Progress\n" +
    "- Completed:\n" +
    "- In progress / blocked:\n" +
    "## Files\n" +
    "- Modified/created: `path` | status | what changed, key symbols\n" +
    "- Read: `path` | takeaway (note if partial)\n" +
    "## Technical Context\n" +
    "Architecture, invariants, exact signatures introduced or changed, latest command outcomes.\n" +
    "## Dead Ends\n" +
    "## Runtime\n" +
    "Processes, ports, todos, subagents.\n" +
    "## Open Errors\n" +
    "Verbatim.\n" +
    "## Open Questions\n" +
    "Asked, unresolved.\n" +
    "## Next Steps\n" +
    "1. Immediate concrete action, with file path or command.\n\n" +
    `Produce the updated summary now. Budget: about ${budgetTokens} tokens.`
  );
};


export const extractSummary = (raw: string, stopReason: string): string | null => {
  if (stopReason !== "end_turn") return null;
  const body = raw.trim();
  return body.includes("## Next Steps") ? body : null;
};
