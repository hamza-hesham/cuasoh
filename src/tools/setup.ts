import { toolRegistry } from "./registry.js";
import { allFileTools } from "./file-tools/index.js";
import { allShellTools } from "./shell/index.js";
import { getAllSubagentTools } from "./subagent/index.js";
import { grepTool } from "./grep-tool.js";
import { allTaskTools } from "./tasks-tools.js";
import { allAgentTools } from "./agent-tools.js";
import { waitTool } from "./wait-tool.js";
import type { ToolDefinition } from "./types.js";

/**
 * Registers all built-in tools with the global tool registry.
 * Call this once at startup before the agent loop runs.
 *
 * Subagent tools need a `getTools` closure to pass tool definitions
 * to spawned subagents, so we wire that up here.
 */
export function setupTools(): void {
    // getTools closure for subagent tools — reads from the registry itself
    const getTools = (): Promise<ToolDefinition[]> =>
        Promise.resolve(toolRegistry.getDefinitions());

    const subagentTools = getAllSubagentTools(getTools);

    toolRegistry.registerAll([
        ...allFileTools,
        ...allShellTools,
        ...subagentTools,
        grepTool,
        ...allTaskTools,
        ...allAgentTools,
        waitTool,
    ]);
}
