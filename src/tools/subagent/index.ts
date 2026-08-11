import { dispatchSubagent } from "./dispatch-subagent.js";
import { getSubagentResults } from "./get-subagent-results.js";
import { abortSubagent } from "./abort-subagent.js";

import type { ToolDefinition, ToolContext } from "../registry.js";
import type { SubAgentPermissions } from "./types.js";

export { subAgentManager } from "./manager.js";
export { executeSubAgent } from "./runner.js";

const dispatchSubagentHandler = async (
    { role, prompt, permissions }: Record<string, any>,
    _ctx: ToolContext,
    getTools: () => Promise<ToolDefinition[]>
) => {
    const allTools = await getTools();
    const perm = (permissions ?? "read_only") as SubAgentPermissions;
    return dispatchSubagent(role!, prompt!, perm, allTools);
};

const getSubagentResultsHandler = async (
    { ids }: Record<string, any>,
    _ctx: ToolContext
) => {
    const idList = (typeof ids === "string" ? JSON.parse(ids) : ids) as string[];
    return getSubagentResults(idList);
};

const abortSubagentHandler = async (
    { id }: Record<string, any>,
    _ctx: ToolContext
) => abortSubagent(id!);

export function getSubagentToolHandlers(getTools: () => Promise<ToolDefinition[]>) {
    return {
        dispatch_subagent: (args: Record<string, any>, ctx: ToolContext) =>
            dispatchSubagentHandler(args, ctx, getTools),
        get_subagent_results: getSubagentResultsHandler,
        abort_subagent: abortSubagentHandler,
    } as const;
}

import { getDispatchSubagentToolDefinition } from "./dispatch-subagent.js";
import { getGetSubagentResultsToolDefinition } from "./get-subagent-results.js";
import { getAbortSubagentToolDefinition } from "./abort-subagent.js";

export async function getAllSubagentToolDefinitions(): Promise<ToolDefinition[]> {
    return [
        await getDispatchSubagentToolDefinition(),
        await getGetSubagentResultsToolDefinition(),
        await getAbortSubagentToolDefinition(),
    ];
}
