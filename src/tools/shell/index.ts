export { runShellTool } from './run-shell.js';
export { manageShellTool } from './manage-shell.js';
export { listShellTool } from './list-shell.js';

import { runShellTool } from './run-shell.js';
import { manageShellTool } from './manage-shell.js';
import { listShellTool } from './list-shell.js';
import type { ToolSpec } from '../types.js';

export const allShellTools: ToolSpec[] = [
    runShellTool,
    manageShellTool,
    listShellTool,
];
