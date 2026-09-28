export { readFileTool } from "./read-file.js";
export { writeFileTool } from "./write-file.js";
export { editFileTool } from "./edit-file.js";
export { listDirectoryTool } from "./list-directory.js";
export { createDirectoryTool } from "./create-directory.js";
export { deleteFileTool } from "./delete-file.js";

import { readFileTool } from "./read-file.js";
import { writeFileTool } from "./write-file.js";
import { editFileTool } from "./edit-file.js";
import { listDirectoryTool } from "./list-directory.js";
import { createDirectoryTool } from "./create-directory.js";
import { deleteFileTool } from "./delete-file.js";
import type { ToolSpec } from "../types.js";

export const allFileTools: ToolSpec[] = [
    readFileTool,
    writeFileTool,
    editFileTool,
    listDirectoryTool,
    createDirectoryTool,
    deleteFileTool,
];