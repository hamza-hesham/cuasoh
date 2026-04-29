import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import { stat } from 'node:fs';

const execFileAsync = promisify(execFile);
const BASE_DIR = process.cwd()

export async function grep(pattern: string, directory: string = '.', recursive: "true" | "false" = "true") {
    // Only join with BASE_DIR if directory is relative
    const searchDir = path.isAbsolute(directory) ? directory : path.join(BASE_DIR, directory);

    const args = ['-n'];
    if (recursive === "true") {
        args.push('-r');
    }
    args.push(pattern);
    args.push(searchDir);
    args.push("--exclude-dir=.git");
    args.push("--exclude-dir=node_modules");
    args.push("--exclude-dir=dist");

    try {
        const stats = await fs.stat(searchDir);

        if (stats.isDirectory() && !args.includes("-r")) {
            args.push("-r");
        }

        const { stdout } = await execFileAsync('grep', args, {
            maxBuffer: 1024 * 1024 * 2 // 2mb buffer size
        });

        const lines = stdout.split('\n');

        if (lines.length >= 100) {
            return lines.slice(0, 100).join("\n") + `\n\n ... (truncated ${lines.length - 100} more lines)`
        }

        return stdout;

    } catch (error: any) {
        return error.message;
    }
}