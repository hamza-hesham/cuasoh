import type { ToolSpec, GuardVerdict, ToolContext } from "./types.js";

/**
 * Define a tool with sensible defaults.
 * This is the primary way to create a ToolSpec.
 */
export function defineTool<TArgs extends Record<string, any> = Record<string, any>>(
    spec: ToolSpec<TArgs>
): ToolSpec<TArgs> {
    return { tags: [], ...spec };
}

/** Always requires confirmation with a static reason */
export function alwaysConfirm(reason: string) {
    return (): GuardVerdict => ({ action: "confirm", reason });
}

/** Denies execution if a required field is missing */
export function requireField(field: string) {
    return (args: Record<string, any>): GuardVerdict => {
        if (!args[field]) return { action: "deny", reason: `${field} is required` };
        return { action: "allow" };
    };
}

/**
 * Composes multiple guards — first non-"allow" verdict wins.
 * Supports both sync and async guards.
 */
export function composeGuards<TArgs extends Record<string, any> = Record<string, any>>(
    ...guards: NonNullable<ToolSpec<TArgs>["guard"]>[]
): NonNullable<ToolSpec<TArgs>["guard"]> {
    return async (args: TArgs, ctx: ToolContext): Promise<GuardVerdict> => {
        for (const guard of guards) {
            const verdict = await guard(args, ctx);
            if (verdict.action !== "allow") return verdict;
        }
        return { action: "allow" };
    };
}
