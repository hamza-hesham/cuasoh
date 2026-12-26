import type { ToolPreview } from "./utils/getToolPreview.js";
import type {
    AIProvider,
    ChatMessage,
    ImageAttachment,
    ImageMediaType,
    ProviderConnectionConfig,
} from "../providers/types.js";
import type {
    ShellApprovalChoice,
    ShellApprovalRule,
} from "./guards/shell-classifier/types.js";

export type { ImageAttachment, ImageMediaType };


export interface ToolDefinition {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, any>;
            required?: string[];
        };
    };
}


export interface OutputPolicy {
    /** Maximum characters in the finalized tool output. */
    maxChars: number;
    /** Where the signal lives — determines what survives truncation. */
    strategy: 'head' | 'tail' | 'head-tail';
    /**
     * The escape hatch THIS tool actually has.
     * Must name a real recovery action. May reference `{spillPath}` placeholder.
     */
    hint: string;
    /**
     * Whether to run terminal output sanitization (ANSI strip, CR overwrite collapse,
     * consecutive-line dedupe). Defaults to true. Set to false for verbatim file
     * readers like `read_file` (still runs `.toWellFormed()`).
     */
    sanitize?: boolean | undefined;
    /**
     * Whether to write oversized output to a session spill file on disk. Defaults to true.
     * Set to false when the full source is already on disk (e.g. `read_file`).
     */
    spill?: boolean | undefined;
}


export interface AskUserOption {
    label: string;
    description?: string | undefined;
}

export interface AskUserQuestion {
    id: string;
    header: string;
    question: string;
    options?: AskUserOption[] | undefined;
    multiSelect?: boolean | undefined;
    placeholder?: string | undefined;
}

export interface AskUserRequest {
    questions: AskUserQuestion[];
}

export interface AskUserAnswer {
    questionId: string;
    selected: string[];
    customText?: string | undefined;
}

export type AskUserResponse =
    | { status: "answered"; answers: AskUserAnswer[] }
    | { status: "cancelled"; reason?: string | undefined };

export type AskUserCallback = (
    request: AskUserRequest,
    signal?: AbortSignal | undefined,
) => Promise<AskUserResponse>;

export interface AskUserToolMetadata {
    questions: AskUserQuestion[];
    answers: AskUserAnswer[];
    cancelled: boolean;
}


export interface ToolRuntimeOverrides {
    provider?: AIProvider | undefined;
    providerConfig?: ProviderConnectionConfig | undefined;
    model?: string | undefined;
    requestToolConfirmation?: ConfirmationCallback | undefined;
    requestUserInput?: AskUserCallback | undefined;
}


export interface ToolContext {
    agentId?: string | undefined;
    agentRole?: string | undefined;
    signal?: AbortSignal | undefined;
    /** Resolved session ID — used for spill-file directory. */
    sessionId?: string | undefined;
    /** Conversation history for the calling agent (main or subagent). */
    messages?: ChatMessage[] | undefined;
    /** Interactive user question callback (only available in interactive sessions or when configured). */
    requestUserInput?: AskUserCallback | undefined;
    /** Runtime overrides passed by non-TUI runners (e.g. HeadlessRunner). */
    runtimeOverrides?: ToolRuntimeOverrides | undefined;
}


export type ClassifierTier = "static" | "system_one" | "llm" | "skip-permission";

/**
 * The verdict returned by a tool's guard function.
 *
 * - "allow"   → execute immediately, no confirmation needed
 * - "confirm" → show the user a confirmation dialog with `reason`
 * - "deny"    → block execution entirely, return `reason` as the tool result
 */
export type GuardVerdict =
    | {
          action: "allow";
          /** Which classifier tier allowed the command ("static" | "system_one" | "llm"). */
          tier?: ClassifierTier | undefined;
          /** Optional risk category from the shell classifier. */
          category?: string | undefined;
          /** Optional reason from the classifier. */
          reason?: string | undefined;
          /** Optional risk probability from System One. */
          probability?: number | undefined;
      }
    | {
          action: "confirm";
          reason: string;
          /** When true, requires user confirmation even when Auto Mode (autoAcceptEdits) is enabled. */
          forceConfirm?: boolean | undefined;
          /** Optional directory path outside allowedDirs that can be added to allowedDirs on approval. */
          targetDir?: string | undefined;
          /** Structured semantic or exact session approval choice offered to the user. */
          approvalChoice?: ShellApprovalChoice | undefined;
          /** Structured approval rule(s) associated with `approvalChoice`. */
          approvalRules?: ShellApprovalRule[] | undefined;
          /** Optional risk category from the shell classifier. */
          category?: string | undefined;
          /** Which classifier tier flagged the command ("static" | "system_one" | "llm"). */
          tier?: ClassifierTier | undefined;
          /** Optional risk probability from System One. */
          probability?: number | undefined;
      }
    | {
          action: "deny";
          reason: string;
          /** Optional risk category from the shell classifier. */
          category?: string | undefined;
          /** Which classifier tier denied the command ("static" | "system_one" | "llm"). */
          tier?: ClassifierTier | undefined;
          /** Optional risk probability from System One. */
          probability?: number | undefined;
      };



export interface ToolResultMetadata {
    /** Wall-clock execution time of the handler in ms */
    durationMs?: number | undefined;

    /** What the guard decided */
    guardVerdict?: GuardVerdict | undefined;

    /** Which classifier tier allowed or denied a shell tool call ("static" | "system_one" | "llm") */
    classifierTier?: ClassifierTier | undefined;

    /** Risk category assigned by the shell classifier */
    classifierCategory?: string | undefined;

    // ── File tool metadata ──
    filesRead?: string[] | undefined;
    filesModified?: string[] | undefined;
    bytesWritten?: number | undefined;
    bytesRead?: number | undefined;
    editsApplied?: number | undefined;
    linesAdded?: number | undefined;
    linesRemoved?: number | undefined;
    isImage?: boolean | undefined;
    imageMediaType?: ImageMediaType | undefined;
    imageWidth?: number | undefined;
    imageHeight?: number | undefined;

    // ── Search tool metadata ──
    matchCount?: number | undefined;
    filesMatched?: number | undefined;
    matchesTruncated?: boolean | undefined;
    skippedTooLarge?: number | undefined;
    skippedBinary?: boolean | undefined;

    // ── Shell tool metadata ──
    exitCode?: number | undefined;
    taskId?: string | undefined;

    // ── Subagent metadata ──
    subagentId?: string | undefined;

    // ── Ask-user metadata ──
    askUser?: AskUserToolMetadata | undefined;

    /** Set when the output was truncated by the finalize step. */
    truncated?: boolean | undefined;
    /** Original character count before truncation. */
    originalLength?: number | undefined;
    /** Path to the full output on disk (spill file), if written. */
    spillPath?: string | undefined;

    /** Tools can attach any extra data */
    [key: string]: unknown;
}


export interface ToolResult {
    /** The text content the LLM sees */
    content: string;

    /** Optional image attachments returned by multimodal tools (e.g. read_file on an image) */
    images?: ImageAttachment[] | undefined;

    /** Did the tool succeed or fail? */
    status: "success" | "error" | "denied";

    /** Structured metadata — NOT sent to the LLM, consumed by UI/eval/middleware */
    metadata?: ToolResultMetadata;
}


export interface ToolSpec<TArgs extends Record<string, any> = Record<string, any>> {
    /** The tool name, e.g. "read_file" */
    name: string;

    /** Human description sent to the LLM */
    description: string;

    /** JSON-Schema-style parameter definitions */
    parameters: {
        type: "object";
        properties: Record<string, any>;
        required?: string[];
    };

    /** The handler that executes the tool */
    handler: (args: TArgs, ctx: ToolContext) => Promise<ToolResult> | ToolResult;

    /**
     * Per-tool guard — runs before the handler to decide if execution should
     * proceed, require confirmation, or be denied entirely.
     *
     * If omitted, the tool is treated as safe (always allowed).
     */
    guard?: (args: TArgs, ctx: ToolContext) => GuardVerdict | Promise<GuardVerdict>;

    /** Optional: render a preview in the confirmation modal */
    preview?: (args: TArgs) => ToolPreview;

    /**
     * Optional: custom input parser/coercer.
     * If omitted, the registry auto-coerces based on parameter schema types.
     */
    parse?: (raw: Record<string, any>) => TArgs;

    /** Tags for filtering tools by context (e.g. subagent scoping) */
    tags?: string[];

    /** Per-tool output policy. If omitted, the registry's global default applies. */
    output?: Partial<OutputPolicy>;
}


export type ConfirmationCallback = (
    toolName: string,
    args: Record<string, any>,
    preview: ToolPreview,
    verdict?: Extract<GuardVerdict, { action: "confirm" }> | undefined,
    signal?: AbortSignal | undefined,
) => Promise<boolean>;


export class ToolError extends Error {
    constructor(message: string, public code?: string) {
        super(message);
        this.name = "ToolError";
    }
}
