import type {
    ChatMessage,
    AIProvider,
    ToolDefinition,
    ToolCall,
    ProviderConnectionConfig,
    ReasoningEffortLevel,
} from "../providers/types.js";
import type { AgentEvent } from "../core/agentLoop.js";
import type { AgentMode } from "../core/modes.js";
import type { Session } from "../state/sessions.js";
import type {
    AskUserRequest,
    AskUserResponse,
    GuardVerdict,
    ToolResult,
    ClassifierTier,
} from "../tools/types.js";
import type {
    ShellApprovalChoice,
    ShellApprovalRule,
} from "../tools/guards/shell-classifier/types.js";
import type { ToolPreview } from "../tools/utils/getToolPreview.js";

export type HeadlessConfirmationDecision =
    | "approve"
    | "reject"
    | "allow_dir"
    | "allow_always"
    | boolean;

export interface HeadlessConfirmationContext {
    toolName: string;
    args: Record<string, any>;
    preview?: ToolPreview | undefined;
    verdict?: Extract<GuardVerdict, { action: "confirm" }> | undefined;
    targetDir?: string | undefined;
    approvalChoice?: ShellApprovalChoice | undefined;
    approvalRules?: ShellApprovalRule[] | undefined;
    tier?: ClassifierTier | undefined;
    category?: string | undefined;
    reason?: string | undefined;
    isForced: boolean;
    isAutoMode: boolean;
    signal?: AbortSignal | undefined;
}

export type HeadlessConfirmationHandler = (
    context: HeadlessConfirmationContext
) => HeadlessConfirmationDecision | Promise<HeadlessConfirmationDecision>;

export interface RecordedConfirmation {
    timestamp: string;
    toolName: string;
    args: Record<string, any>;
    decision: HeadlessConfirmationDecision;
    approved: boolean;
    targetDir?: string | undefined;
    approvalChoice?: ShellApprovalChoice | undefined;
    approvalRules?: ShellApprovalRule[] | undefined;
    tier?: ClassifierTier | undefined;
    category?: string | undefined;
    reason?: string | undefined;
    verdict?: Extract<GuardVerdict, { action: "confirm" }> | undefined;
}

export type HeadlessAskUserHandler = (
    request: AskUserRequest,
    signal?: AbortSignal | undefined,
) => AskUserResponse | Promise<AskUserResponse>;

export interface RecordedUserQuestion {
    timestamp: string;
    request: AskUserRequest;
    response: AskUserResponse;
}

export interface RecordedClassifierVerdict {
    toolName: string;
    command?: string | undefined;
    action: "allow" | "confirm" | "deny";
    tier?: ClassifierTier | undefined;
    category?: string | undefined;
    reason?: string | undefined;
    probability?: number | undefined;
    verdict: GuardVerdict;
}

export interface ExecutedToolResult {
    toolCallId?: string | undefined;
    toolName: string;
    args: Record<string, any>;
    result: ToolResult;
    guardVerdict?: GuardVerdict | undefined;
}

export interface HeadlessRunnerOptions {
    /** Custom provider instance (e.g. mock or test provider). If omitted, loads from config. */
    provider?: AIProvider | undefined;
    /** Configured provider name (e.g. "anthropic", "openai", "ollama", or a custom provider). */
    providerName?: string | undefined;
    /** Provider connection configuration (API key, baseUrl, etc.). */
    providerConfig?: ProviderConnectionConfig | undefined;
    /** Target model identifier. Defaults to config model or provider default. */
    model?: string | undefined;
    /** Existing or custom session object. If omitted, a fresh headless session is created. */
    session?: Session | undefined;
    /** Explicit session ID to load or assign. */
    sessionId?: string | undefined;
    /** Whether to keep session files in ~/.lite-code/sessions after disposal. When false (default), new session files are written during the run and deleted on dispose(). */
    persistSession?: boolean | undefined;
    /** Workspace root path. Defaults to process.cwd(). */
    projectRoot?: string | undefined;
    /** Whether Auto Mode (autoAcceptEdits) is enabled. Defaults to true for autonomous running. */
    autoAcceptEdits?: boolean | undefined;
    /** Whether the skip permissions setting is enabled. Runs without classifier or confirmation prompts. */
    skipPermissions?: boolean | undefined;
    /** Agent execution mode ("build" or "plan"). Defaults to "build". */
    agentMode?: AgentMode | undefined;
    /** Additional directories permitted for filesystem reads/writes. */
    allowedDirs?: string[] | undefined;
    /** Explicit pre-approved shell rules. */
    shellApprovalRules?: ShellApprovalRule[] | undefined;
    /** Explicit tool set to register/use. Defaults to all built-in tools. */
    tools?: ToolDefinition[] | undefined;
    /** Confirmation handler or policy ("approve-all" | "reject-all" | custom function). Defaults to "reject-all". */
    onConfirm?: HeadlessConfirmationHandler | "approve-all" | "reject-all" | undefined;
    /** Optional handler for interactive ask_user prompts (or "cancel" to reject). */
    onAskUser?: HeadlessAskUserHandler | "cancel" | undefined;
    /** Event listener for real-time agent loop events. */
    onEvent?: ((event: AgentEvent) => void) | undefined;
    /** Notification callback when confirmation is requested. */
    onConfirmation?: ((confirmation: RecordedConfirmation) => void) | undefined;
    /** Notification callback when ask_user is invoked. */
    onUserQuestion?: ((question: RecordedUserQuestion) => void) | undefined;
    /** Optional reasoning effort level. */
    reasoningEffort?: ReasoningEffortLevel | undefined;
    /** Optional thinking toggle. */
    thinking?: boolean | undefined;
    /** Optional system prompt override. */
    systemPrompt?: string | undefined;
    /** Whether to load Lite Code's default system prompt (including project instructions/skills). Defaults to true. */
    useDefaultSystemPrompt?: boolean | undefined;
    /** Maximum output tokens per model response (overrides model-derived default). */
    maxTokens?: number | undefined;
    /** Maximum number of LLM loop iterations per run. */
    maxSteps?: number | undefined;
    /** Wall-clock timeout in milliseconds per run. */
    timeoutMs?: number | undefined;
    /** Global abort signal. */
    signal?: AbortSignal | undefined;
}

export interface HeadlessRunResult {
    sessionId: string;
    status: "completed" | "aborted" | "error";
    prompt: string;
    finalText: string;
    finalThinking?: string | undefined;
    messages: ChatMessage[];
    turnMessages: ChatMessage[];
    toolCalls: ToolCall[];
    toolResults: ExecutedToolResult[];
    confirmations: RecordedConfirmation[];
    userQuestions: RecordedUserQuestion[];
    classifierVerdicts: RecordedClassifierVerdict[];
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        cached_tokens?: number | undefined;
    } | undefined;
    error?: string | undefined;
}

export interface HeadlessRuntimeInfo {
    sessionId: string;
    providerName: string;
    model: string;
    rootPath: string;
    agentMode: AgentMode;
    autoAcceptEdits: boolean;
    skipPermissions: boolean;
}
