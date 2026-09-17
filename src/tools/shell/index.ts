import { runShellHandler, getRunShellDefinition } from './run-shell.js';
import { manageShellHandler, getManageShellDefinition } from './manage-shell.js';
import { listShellHandler, getListShellDefinition } from './list-shell.js';
import type { ToolDefinition } from "../registry.js";

export function getShellToolHandlers() {
    return {
        run_shell: runShellHandler,
        manage_shell: manageShellHandler,
        list_shell: listShellHandler,
    } as const;
}

export function getAllShellToolDefinitions(): ToolDefinition[] {
    return [
        getRunShellDefinition(),
        getManageShellDefinition(),
        getListShellDefinition(),
    ];
}

