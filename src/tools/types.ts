import type { ToolPreview } from "./utils/getToolPreview.js";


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


export interface ToolContext {
    agentId?: string;
    agentRole?: string;
    signal?: AbortSignal;
}


/**
 * The verdict returned by a tool's guard function.
 *
 * - "allow"   → execute immediately, no confirmation needed
 * - "confirm" → show the user a confirmation dialog with `reason`
 * - "deny"    → block execution entirely, return `reason` as the tool result
 */
export type GuardVerdict =
    | { action: "allow" }
    | { action: "confirm"; reason: string }
    | { action: "deny"; reason: string };



export interface ToolResultMetadata {
    /** Wall-clock execution time of the handler in ms */
    durationMs?: number;

    /** What the guard decided */
    guardVerdict?: GuardVerdict;

    // ── File tool metadata ──
    filesRead?: string[];
    filesModified?: string[];
    bytesWritten?: number;
    bytesRead?: number;

    // ── Shell tool metadata ──
    exitCode?: number;
    taskId?: string;

    // ── Subagent metadata ──
    subagentId?: string;

    /** Tools can attach any extra data */
    [key: string]: unknown;
}


export interface ToolResult {
    /** The text content the LLM sees */
    content: string;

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
}


export type ConfirmationCallback = (
    toolName: string,
    args: Record<string, any>,
    preview: ToolPreview,
) => Promise<boolean>;


export class ToolError extends Error {
    constructor(message: string, public code?: string) {
        super(message);
        this.name = "ToolError";
    }
}
