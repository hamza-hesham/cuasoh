import * as fs from 'fs/promises';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { getSessionDir } from '../../state/paths.js';

/** Spill directory lives inside the session dir, mode 0o700, outside the repo. */
function getSpillDir(sessionId: string): string {
    return path.join(getSessionDir(sessionId), 'tool_output');
}

/**
 * Writes the full output to a spill file. Returns the absolute path.
 * Creates the spill directory if it doesn't exist (mode 0o700).
 */
export async function spillToDisk(
    content: string,
    toolName: string,
    sessionId: string,
): Promise<string> {
    const dir = getSpillDir(sessionId);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const filename = `${toolName}_${Date.now()}_${randomUUID().slice(0, 6)}.txt`;
    const filePath = path.join(dir, filename);
    await fs.writeFile(filePath, content, 'utf-8');
    return filePath;
}

/**
 * Cleanup: remove spill files older than `maxAgeMs` (default: 7 days).
 */
export async function cleanupSpillFiles(sessionId: string, maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<void> {
    const dir = getSpillDir(sessionId);
    try {
        const entries = await fs.readdir(dir);
        const now = Date.now();
        for (const entry of entries) {
            const filePath = path.join(dir, entry);
            try {
                const stat = await fs.stat(filePath);
                if (now - stat.mtimeMs >= maxAgeMs || (maxAgeMs === 0 && now >= Math.floor(stat.mtimeMs))) {
                    await fs.unlink(filePath);
                }
            } catch { /* ignore individual file errors */ }
        }
    } catch { /* directory doesn't exist yet — fine */ }
}
