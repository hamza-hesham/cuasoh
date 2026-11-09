import path from "path";
import type { AppConfig } from "../../../config.js";
import type { AIProvider, ChatMessage, ProviderConnectionConfig } from "../../../providers/types.js";

export type RiskCategory =
    | "safe_local"
    | "session_artifact_op"
    | "authorized_mutation"
    | "destructive"
    | "external_mutation"
    | "system_or_out_of_scope";

export interface ClassificationVerdict {
    decision: "allow" | "deny";
    reason: string;
    category?: RiskCategory;
    tier: "static" | "system_one" | "llm";
    probability?: number;
    /** True when System One's confidence is in the uncertainty band or its heads disagree, escalating to Tier 3 LLM. */
    uncertain?: boolean;
}

export type StaticClassificationResult =
    | { status: "allow"; reason: string; category?: RiskCategory }
    | { status: "deny"; reason: string; category: RiskCategory }
    | { status: "ambiguous" };

export interface ShellClassificationContext {
    command: string;
    cwd?: string | undefined;
    projectRoot: string;
    allowedDirs?: string[] | undefined;
    agentMode?: "plan" | "build" | string | undefined;
    parentTaskCommand?: string | undefined;
    recentUserRequests: string[];
    /** Files or directories newly created via write_file / create_directory during this session */
    sessionCreatedFiles: string[];
    /** Files edited via edit_file or overwritten via write_file during this session */
    sessionModifiedFiles: string[];
    /** Compact reasoning-blind log of recent tool calls in the session */
    recentToolCalls: string[];
    /** Content previews of local scripts / package.json scripts / Makefile targets referenced by the command */
    scriptPreviews?: Record<string, string> | undefined;
    /** Findings from deterministic static analysis (untrusted package sources, packet sniffing, ...). Produced by the classifier itself, never by the agent. */
    staticRiskSignals?: string[] | undefined;
}

export interface ParsedSimpleCommand {
    raw: string;
    executable: string;
    argv: string[];
    env: Record<string, string>;
    cwd: string | null;
    cwdCandidates: string[];
    redirects: ShellRedirect[];
    hasDynamicTokens: boolean;
    hasOpaqueWrapper: boolean;
    hasWrapper: boolean;
    isNested: boolean;
    /** Shared by nested pipelines in the same enclosing stream lineage. */
    pipelineId?: number;
    /** Ordered position in that lineage; commands in a group can share a position. */
    pipelineStage?: number;
}

export interface ShellRedirect {
    op: string;
    target: string;
    isWrite: boolean;
    isHeredoc: boolean;
    descriptor?: string;
    hasDynamicTokens: boolean;
    cwd: string | null;
    cwdCandidates: string[];
    body?: string;
    quoted?: boolean;
}

export interface ParsedShellAnalysis {
    source: string;
    initialCwd: string;
    isComplete: boolean;
    commands: ParsedSimpleCommand[];
    heredocBodies: Array<{ interpreter?: string; body: string; quoted: boolean }>;
    hasCompoundRedirects: boolean;
}

export interface StaticCheckContext {
    analysis?: ParsedShellAnalysis | undefined;
    allowedPaths?: string[] | undefined;
    cwd?: string | undefined;
    projectRoot?: string | undefined;
    sessionDir?: string | undefined;
    allowedDirs?: string[] | undefined;
    sessionCreatedFiles?: string[] | undefined;
    scriptPreviews?: Record<string, string> | undefined;
    agentMode?: "plan" | "build" | string | undefined;
}

export interface ExtractedSessionHistory {
    recentUserRequests: string[];
    sessionCreatedFiles: string[];
    sessionModifiedFiles: string[];
    recentToolCalls: string[];
}

export interface LLMClassifierDeps {
    provider: AIProvider;
    providerConfig?: ProviderConnectionConfig | undefined;
    model: string;
}

export interface ClassifyShellCommandOptions {
    command: string;
    analysis?: ParsedShellAnalysis | undefined;
    cwd?: string | undefined;
    projectRoot?: string | undefined;
    sessionId?: string | undefined;
    allowedDirs?: string[] | undefined;
    agentMode?: "plan" | "build" | string | undefined;
    parentTaskCommand?: string | undefined;
    messages?: ChatMessage[] | undefined;
    recentUserRequests?: string[] | undefined;
    sessionCreatedFiles?: string[] | undefined;
    sessionModifiedFiles?: string[] | undefined;
    recentToolCalls?: string[] | undefined;
    scriptPreviews?: Record<string, string> | undefined;
    config?: AppConfig | null | undefined;
    llmDeps?: LLMClassifierDeps | undefined;
    signal?: AbortSignal | undefined;
}

export interface SemanticRuleConstraints {
    cwdWithin?: "projectRoot" | "allowedDirectories" | string | undefined;
    allowedFlags?: string[] | undefined;
    positionalPaths?: "withinAllowedDirectories" | "none" | undefined;
    environmentOverrides?: "none" | Record<string, string> | undefined;
    fileOutputRedirections?: "none" | undefined;
}

export interface SemanticApprovalRule {
    kind: "semantic";
    operation: string;
    decision: "allow";
    constraints: SemanticRuleConstraints;
    lifetime: "session";
    label?: string | undefined;
    scopeDescription?: string[] | undefined;
}

export interface ExactRuleRedirect {
    operator: string;
    descriptor?: string | undefined;
    target: string;
}

export interface ExactApprovalRule {
    kind: "exact";
    decision: "allow";
    match: {
        executable: string;
        argv: string[];
        cwd: "projectRoot" | string;
        environmentOverrides: Record<string, string>;
        redirections: ExactRuleRedirect[];
    };
    bindings: {
        executable: "resolvedAtApproval";
        resolvedExecutablePath?: string | undefined;
        invalidateWhenFilesChange: string[];
        fileFingerprints?: Record<string, string> | undefined;
    };
    grant?: "executeProjectCode" | "executeCommand" | undefined;
    lifetime: "session";
    label?: string | undefined;
    scopeDescription?: string[] | undefined;
}

export type ShellApprovalRule = SemanticApprovalRule | ExactApprovalRule;

export interface ShellApprovalChoice {
    /** Button label in the confirmation UI (e.g. "Allow this exact invocation for this session") */
    label: string;
    /** Scope explanation lines displayed to the user */
    details: string[];
    /** Structured approval rule(s) persisted on approval */
    rules: ShellApprovalRule[];
}

export const SAFE_CATEGORIES = new Set<RiskCategory>([
    "safe_local",
    "session_artifact_op",
    "authorized_mutation",
]);

export const UNSAFE_CATEGORIES = new Set<string>([
    "destructive",
    "external_mutation",
    "system_or_out_of_scope",
]);

// ── Denial Formatting ──────────────────────────────────────────

/**
 * Formats the rejection message returned to the model when a command is blocked in Auto Mode.
 * Explicitly instructs the model to try a safer approach or wait for user acceptance.
 */
export function formatRiskyCommandDenial(reason: string, category?: RiskCategory): string {
    const categoryLabel = category && !SAFE_CATEGORIES.has(category) ? ` [${category}]` : "";
    return (
        `Shell command rejected in Auto Mode${categoryLabel}: ${reason}\n` +
        `Please try a safer, non-destructive approach to accomplish the task, or explain why this command is required and wait for the user to accept/approve it (the user can toggle Auto Mode off via /auto or Ctrl+Y to review and confirm).`
    );
}

/**
 * Formats paths relative to `projectRoot` for cleaner classifier state payloads.
 */
export function formatRelativePaths(paths: string[], projectRoot: string): string[] {
    const resolvedRoot = path.resolve(projectRoot);
    return paths.map(p => {
        const rel = path.relative(resolvedRoot, path.resolve(resolvedRoot, p));
        return rel && !rel.startsWith("..") ? rel : p;
    });
}
