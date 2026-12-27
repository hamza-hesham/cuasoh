import type {
    ToolSpec,
    ToolDefinition,
    ToolContext,
    ToolResult,
    GuardVerdict,
    ConfirmationCallback,
    OutputPolicy,
} from "./types.js";
import { ToolError } from "./types.js";
import getToolPreview, { type ToolPreview } from "./utils/getToolPreview.js";
import { sessionStore } from "../state/sessionStore.js";
import { recordToolUsage } from "../state/usageStore.js";
import { sanitizeOutput } from "./output/sanitize.js";
import { truncate } from "./output/truncate.js";
import { spillToDisk } from "./output/spill.js";
import { TOOL_OUTPUT_LIMIT } from "../constants/defaults.js";
import { getResolvedSettings } from "../helpers/settings.js";

// ── Re-exports for backwards compatibility ─────────────────────
// Consumers that imported these from registry.ts keep working.
export type {
    ToolDefinition,
    ToolContext,
    ConfirmationCallback,
    ToolResult,
    OutputPolicy,
    AskUserOption,
    AskUserQuestion,
    AskUserRequest,
    AskUserAnswer,
    AskUserResponse,
    AskUserCallback,
} from "./types.js";


/**
 * Coerces raw LLM arguments into the correct JS types based on the
 * JSON-Schema `properties` object from the tool definition.
 *
 * LLMs frequently send numbers as strings, booleans as "true"/"false",
 * and objects/arrays as JSON strings. This normalizes them.
 */
function autoCoerce(
    raw: Record<string, any>,
    schema: Record<string, any>
): Record<string, any> {
    const coerced = { ...raw };
    for (const [key, def] of Object.entries(schema)) {
        const val = coerced[key];
        if (val === undefined || val === null) continue;

        const defObj = def as Record<string, any>;
        if (defObj.type === "number" && typeof val === "string") {
            const trimmed = val.trim();
            if (trimmed === "") {
                delete coerced[key];
            } else {
                const n = Number(trimmed);
                if (!isNaN(n)) coerced[key] = n;
            }
        } else if (defObj.type === "boolean" && typeof val === "string") {
            coerced[key] = val === "true";
        } else if (
            (defObj.type === "object" || defObj.type === "array") &&
            typeof val === "string"
        ) {
            try {
                coerced[key] = JSON.parse(val);
            } catch {
                /* keep as-is */
            }
        }
    }
    return coerced;
}


export class ToolRegistry {
    private specs = new Map<string, ToolSpec>();
    private globalPolicy: OutputPolicy = {
        maxChars: TOOL_OUTPUT_LIMIT,
        strategy: 'head',
        hint: 'Output was truncated.',
    };

    /** Set or update the global output policy (called at startup or config reload) */
    setGlobalPolicy(policy: Partial<OutputPolicy>): void {
        this.globalPolicy = { ...this.globalPolicy, ...policy };
    }

    /** Get the current global output policy */
    getGlobalPolicy(): OutputPolicy {
        return { ...this.globalPolicy };
    }

    /** Resolve the effective policy for a tool: user per-tool > tool's own > user global > default */
    policyFor(name: string): OutputPolicy {
        const spec = this.specs.get(name);
        return {
            ...this.globalPolicy,
            ...(spec?.output ?? {}),
        };
    }

    /** Register a single tool */
    register(spec: ToolSpec): void {
        this.specs.set(spec.name, spec);
    }

    /** Register an array of tools */
    registerAll(specs: ToolSpec[]): void {
        for (const spec of specs) {
            this.register(spec);
        }
    }

    /** Unregister a tool by name */
    unregister(name: string): void {
        this.specs.delete(name);
    }

    /** Check if a tool is registered */
    has(name: string): boolean {
        return this.specs.has(name);
    }

    /** Get the ToolSpec for a tool by name */
    get(name: string): ToolSpec | undefined {
        return this.specs.get(name);
    }

    /** List all registered tool names */
    listTools(): string[] {
        return [...this.specs.keys()];
    }

    /**
     * Get all tool definitions (the JSON sent to the LLM).
     * Optionally filter by tags — only tools that have ALL specified tags are returned.
     * Optionally exclude by tags — tools with ANY of the excludeTags are removed.
     */
    getDefinitions(filter?: {
        tags?: string[];
        excludeTags?: string[];
    }): ToolDefinition[] {
        let specs = [...this.specs.values()];

        if (filter?.tags?.length) {
            specs = specs.filter((s) =>
                filter.tags!.every((tag) => s.tags?.includes(tag))
            );
        }
        if (filter?.excludeTags?.length) {
            specs = specs.filter(
                (s) => !filter.excludeTags!.some((tag) => s.tags?.includes(tag))
            );
        }

        return specs.map((s) => ({
            type: "function" as const,
            function: {
                name: s.name,
                description: s.description,
                parameters: s.parameters,
            },
        }));
    }

    /**
     * Get the preview for a tool call.
     * Uses the tool's own `preview` function if defined, otherwise falls back
     * to the legacy `getToolPreview` utility.
     */
    getPreview(name: string, args: Record<string, any>): ToolPreview {
        const spec = this.specs.get(name);
        if (spec?.preview) {
            return spec.preview(args);
        }
        return getToolPreview(name, args);
    }

    /**
     * Dispatch a tool call.
     * Flow: run (parse → guard → confirm → handler) → finalize (sanitize → spill → truncate)
     * Every exit path passes through finalize.
     */
    async dispatch(
        name: string,
        args: Record<string, any>,
        ctx: ToolContext,
        confirm?: ConfirmationCallback
    ): Promise<ToolResult> {
        const startTime = Date.now();
        const result = await this.run(name, args, ctx, confirm);
        const finalized = await this.finalize(name, result, ctx);

        const session = sessionStore.getSnapshot();
        const sessionId = ctx.sessionId ?? session?.id;
        const projectPath = session?.rootPath;
        const durationMs = finalized.metadata?.durationMs ?? (Date.now() - startTime);
        const guardVerdict = finalized.metadata?.guardVerdict;
        const classifierTier = finalized.metadata?.classifierTier ?? guardVerdict?.tier;
        const classifierCategory = finalized.metadata?.classifierCategory ?? guardVerdict?.category;

        recordToolUsage({
            ...(sessionId ? { sessionId } : {}),
            ...(projectPath ? { projectPath } : {}),
            ...(ctx.agentId ? { agentId: ctx.agentId } : {}),
            ...(ctx.agentRole ? { agentRole: ctx.agentRole } : {}),
            toolName: name,
            status: finalized.status,
            durationMs,
            ...(classifierTier ? { classifierTier } : {}),
            ...(classifierCategory ? { classifierCategory } : {}),
            ...(guardVerdict?.action ? { guardAction: guardVerdict.action } : {}),
            ...(finalized.metadata?.truncated ? { truncated: true } : {}),
        });

        return finalized;
    }

    /**
     * Execute the tool (success, throw, denied, bad-args all return a ToolResult).
     */
    private async run(
        name: string,
        args: Record<string, any>,
        ctx: ToolContext,
        confirm?: ConfirmationCallback
    ): Promise<ToolResult> {
        const spec = this.specs.get(name);
        if (!spec) {
            return {
                content: `There's no tool named ${name}`,
                status: "error",
            };
        }

        const startTime = Date.now();

        // 1. Parse / coerce arguments
        let coercedArgs: Record<string, any>;
        if (spec.parse) {
            coercedArgs = spec.parse(args);
        } else {
            coercedArgs = autoCoerce(args, spec.parameters.properties);
        }

        // 2. Run guard
        const verdict: GuardVerdict | undefined = spec.guard
            ? await spec.guard(coercedArgs, ctx)
            : undefined;

        const guardMetadata = verdict
            ? {
                  guardVerdict: verdict,
                  ...(verdict.tier ? { classifierTier: verdict.tier } : {}),
                  ...(verdict.category ? { classifierCategory: verdict.category } : {}),
              }
            : {};

        // 3. Handle guard verdict
        if (verdict?.action === "deny") {
            return {
                content: verdict.reason,
                status: "denied",
                metadata: {
                    durationMs: Date.now() - startTime,
                    ...guardMetadata,
                },
            };
        }

        if (verdict?.action === "confirm") {
            const session = sessionStore.getSnapshot();
            const isForced = verdict.forceConfirm === true;
            const resolvedSettings = getResolvedSettings(session?.settings);
            const isSkip = resolvedSettings.skipPermissions;
            // Skip confirmation if skip permissions is enabled, or if auto-accept is enabled (UNLESS forceConfirm is set)
            const mustConfirm = !isSkip && (!resolvedSettings.autoAcceptEdits || isForced);
            if (mustConfirm) {
                if (confirm) {
                    const preview = this.getPreview(name, coercedArgs);
                    const confirmed = ctx.signal
                        ? await confirm(name, coercedArgs, preview, verdict, ctx.signal)
                        : await confirm(name, coercedArgs, preview, verdict);
                    if (!confirmed || ctx.signal?.aborted) {
                        const reasonDetail = verdict.reason && verdict.reason !== "Tool execution cancelled by user"
                            ? `. Reason: ${verdict.reason}`
                            : "";
                        return {
                            content: `Tool execution cancelled by user${reasonDetail}`,
                            status: "denied",
                            metadata: {
                                durationMs: Date.now() - startTime,
                                ...guardMetadata,
                            },
                        };
                    }
                } else if (isForced) {
                    return {
                        content: verdict.reason,
                        status: "denied",
                        metadata: {
                            durationMs: Date.now() - startTime,
                            ...guardMetadata,
                        },
                    };
                }
            }
        }

        // 4. Execute handler
        const handlerCtx: ToolContext =
            confirm && !ctx.runtimeOverrides?.requestToolConfirmation
                ? {
                      ...ctx,
                      runtimeOverrides: {
                          ...ctx.runtimeOverrides,
                          requestToolConfirmation: confirm,
                      },
                  }
                : ctx;
        try {
            const result = await spec.handler(coercedArgs, handlerCtx);

            // Attach timing and guard verdict
            result.metadata = {
                ...result.metadata,
                durationMs: Date.now() - startTime,
                ...guardMetadata,
            };

            return result;
        } catch (error: any) {
            const content =
                error instanceof ToolError
                    ? `Error: ${error.message}`
                    : `Error: ${error.message ?? error}`;

            return {
                content,
                status: "error",
                metadata: {
                    durationMs: Date.now() - startTime,
                    ...guardMetadata,
                },
            };
        }
    }

    /**
     * Finalize: sanitize → spill → truncate.
     * Runs on EVERY tool result — success, error, denied, thrown.
     */
    private async finalize(
        name: string,
        result: ToolResult,
        ctx: ToolContext
    ): Promise<ToolResult> {
        const policy = this.policyFor(name);

        // 1. Sanitize (toWellFormed, plus terminal ANSI/CR/dedupe unless disabled for verbatim file reads)
        const rawContent = result.content || '';
        const sanitized = policy.sanitize === false ? rawContent.toWellFormed() : sanitizeOutput(rawContent);

        // 2. Spill to disk if over limit, enabled by policy, and sessionId is available
        let spillPath: string | undefined;
        const sessionId = ctx.sessionId ?? sessionStore.getSnapshot()?.id;
        if (policy.spill !== false && sanitized.length > policy.maxChars && sessionId) {
            try {
                spillPath = await spillToDisk(sanitized, name, sessionId);
            } catch {
                // Non-critical — truncation continues
            }
        }

        // 3. Truncate per policy
        const { text, truncated, originalLength } = truncate(sanitized, policy, spillPath);

        return {
            ...result,
            content: text,
            metadata: {
                ...result.metadata,
                ...(truncated ? { truncated, originalLength, ...(spillPath ? { spillPath } : {}) } : {}),
            },
        };
    }
}

export const toolRegistry = new ToolRegistry();
