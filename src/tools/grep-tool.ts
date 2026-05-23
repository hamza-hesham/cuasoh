import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';

const execFileAsync = promisify(execFile);
const BASE_DIR = process.cwd()

export async function grep(pattern: string, directory: string = '.', recursive: "true" | "false" = "true") {
    // Only join with BASE_DIR if directory is relative
    const searchDir = path.isAbsolute(directory) ? directory : path.join(BASE_DIR, directory);

    try {
        const stats = await fs.stat(searchDir);
        const isDir = stats.isDirectory();
        
        if (process.platform === 'win32') {
            const args = ['/N'];
            if (recursive === "true" || isDir) {
                args.push('/S');
            }
            args.push(`/C:${pattern}`);
            
            let targetPath = searchDir;
            if (isDir) {
                targetPath = path.join(searchDir, '*');
            }
            args.push(targetPath);

            try {
                const { stdout } = await execFileAsync('findstr', args, {
                    maxBuffer: 1024 * 1024 * 2
                });

                const lines = stdout.split('\n').filter(line => {
                    const normalized = '/' + line.replace(/\\/g, '/');
                    return !normalized.includes('/.git/') && 
                           !normalized.includes('/node_modules/') && 
                           !normalized.includes('/dist/');
                });

                if (lines.length >= 100) {
                    return lines.slice(0, 100).join("\n") + `\n\n ... (truncated ${lines.length - 100} more lines)`
                }

                return lines.join('\n');
            } catch (error: any) {
                if (error.code === 1) return ""; // findstr returns 1 if no matches found
                return error.message;
            }
        }

        // Unix-like systems
        const args = ['-n'];
        if (recursive === "true" || isDir) {
            args.push('-r');
        }
        args.push(pattern);
        args.push(searchDir);
        args.push("--exclude-dir=.git");
        args.push("--exclude-dir=node_modules");
        args.push("--exclude-dir=dist");

        try {
            const { stdout } = await execFileAsync('grep', args, {
                maxBuffer: 1024 * 1024 * 2 // 2mb buffer size
            });

            const lines = stdout.split('\n');

            if (lines.length >= 100) {
                return lines.slice(0, 100).join("\n") + `\n\n ... (truncated ${lines.length - 100} more lines)`
            }

            return stdout;
        } catch (error: any) {
            if (error.code === 1) return ""; // grep returns 1 if no matches found
            return error.message;
        }
    } catch (error: any) {
        return error.message;
    }
}