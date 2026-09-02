import { executeShellHandler, getExecuteShellDefinition } from './execute-shell.js';
import { checkShellHandler, getCheckShellDefinition } from './check-shell.js';
import { killShellHandler, getKillShellDefinition } from './kill-shell.js';
import { listShellHandler, getListShellDefinition } from './list-shell.js';
import type { ToolDefinition } from "../registry.js";

export function getShellToolHandlers() {
    return {
        execute_shell: executeShellHandler,
        check_shell: checkShellHandler,
        kill_shell: killShellHandler,
        list_shell: listShellHandler,
    } as const;
}

export function getAllShellToolDefinitions(): ToolDefinition[] {
    return [
        getExecuteShellDefinition(),
        getCheckShellDefinition(),
        getKillShellDefinition(),
        getListShellDefinition(),
    ];
}
