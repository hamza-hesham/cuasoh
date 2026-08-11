import { readFile } from "./read-file.js";
import { writeFile } from "./write-file.js";
import { listDirectory } from "./list-directory.js";
import { createDirectory } from "./create-directory.js";
import { deleteFile } from "./delete-file.js";
import { fileExists } from "./file-exists.js";
import { editFile } from "./edit-file.js";

import type { ToolDefinition, ToolContext } from "../registry.js";

const readFileHandler = ({ filePath, startLine, endLine }: Record<string, string>, _ctx: ToolContext) => 
    readFile(filePath!, startLine ? parseInt(startLine) : undefined, endLine ? parseInt(endLine) : undefined);

const writeFileHandler = ({ filePath, content }: Record<string, string>, _ctx: ToolContext) => 
    writeFile(filePath!, content!);

const listDirectoryHandler = ({ dirPath }: Record<string, string>, _ctx: ToolContext) => 
    listDirectory(dirPath!);

const createDirectoryHandler = ({ dirPath }: Record<string, string>, _ctx: ToolContext) => 
    createDirectory(dirPath!);

const deleteFileHandler = ({ filePath }: Record<string, string>, _ctx: ToolContext) => 
    deleteFile(filePath!);

const fileExistsHandler = ({ filePath }: Record<string, string>, _ctx: ToolContext) => 
    fileExists(filePath!);

const editFileHandler = ({ filePath, diff }: Record<string, any>, _ctx: ToolContext) => {
    let parsedDiff = diff;
    if (typeof diff === "string") {
        try {
            parsedDiff = JSON.parse(diff);
        } catch {
            // Keep it as is
        }
    }
    return editFile(filePath!, parsedDiff);
};

export const fileToolHandlers = {
    read_file: readFileHandler,
    write_file: writeFileHandler,
    list_directory: listDirectoryHandler,
    create_directory: createDirectoryHandler,
    delete_file: deleteFileHandler,
    file_exists: fileExistsHandler,
    edit_file: editFileHandler,
} as const;

import { getReadFileToolDefinition } from "./read-file.js";
import { getWriteFileToolDefinition } from "./write-file.js";
import { getListDirectoryToolDefinition } from "./list-directory.js";
import { getCreateDirectoryToolDefinition } from "./create-directory.js";
import { getDeleteFileToolDefinition } from "./delete-file.js";
import { getFileExistsToolDefinition } from "./file-exists.js";
import { getEditFileToolDefinition } from "./edit-file.js";

export async function getAllFileToolDefinitions(): Promise<ToolDefinition[]> {
    return [
        await getReadFileToolDefinition(),
        await getWriteFileToolDefinition(),
        await getListDirectoryToolDefinition(),
        await getCreateDirectoryToolDefinition(),
        await getDeleteFileToolDefinition(),
        await getFileExistsToolDefinition(),
        await getEditFileToolDefinition(),
    ];
}