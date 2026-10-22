import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { truncate } from '../truncate.js';
import { spillToDisk, cleanupSpillFiles } from '../spill.js';
import type { OutputPolicy } from '../../types.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getSessionDir } from '../../../state/paths.js';

describe('Spill & Needle Test', () => {
    const testSessionId = `test-spill-${Date.now()}`;
    const testSessionDir = getSessionDir(testSessionId);

    afterEach(async () => {
        try {
            await fs.rm(testSessionDir, { recursive: true, force: true });
        } catch {}
    });

    it('spills full output to disk and records correct spill path', async () => {
        const content = 'X'.repeat(50_000);
        const spillPath = await spillToDisk(content, 'test_tool', testSessionId);

        expect(spillPath).toBeDefined();
        const saved = await fs.readFile(spillPath, 'utf-8');
        expect(saved).toBe(content);
    });

    it('cleans up old spill files based on maxAgeMs', async () => {
        const content = 'Old data';
        const spillPath = await spillToDisk(content, 'test_tool', testSessionId);

        // Verify it was created
        expect(await fs.stat(spillPath)).toBeDefined();

        // Cleanup with 0ms max age -> should be deleted
        await cleanupSpillFiles(testSessionId, 0);

        await expect(fs.stat(spillPath)).rejects.toThrow();
    });

    it('needle test: head and tail needles survive head-tail truncation, middle needle is saved in spill file', async () => {
        const headNeedle = 'NEEDLE_AT_HEAD: Build starting with commit abc';
        const middleNeedle = 'NEEDLE_AT_MIDDLE: Transient worker node restarted';
        const tailNeedle = 'NEEDLE_AT_TAIL: Tests failed with exit code 1';

        const lines: string[] = [headNeedle];
        for (let i = 0; i < 500; i++) {
            lines.push(`Normal log line ${i} filler data for length test`);
            if (i === 250) {
                lines.push(middleNeedle);
            }
        }
        lines.push(tailNeedle);

        const fullText = lines.join('\n');
        expect(fullText.length).toBeGreaterThan(20_000);

        // Spill full text to disk
        const spillPath = await spillToDisk(fullText, 'build_cmd', testSessionId);

        const policy: OutputPolicy = {
            maxChars: 2_000,
            strategy: 'head-tail',
            hint: 'Full output saved at {spillPath}. Use read_file to view omitted sections.',
        };

        const res = truncate(fullText, policy, spillPath);

        // 1. Truncated output contains head needle
        expect(res.text).toContain(headNeedle);

        // 2. Truncated output contains tail needle
        expect(res.text).toContain(tailNeedle);

        // 3. Truncated output omits middle needle
        expect(res.text).not.toContain(middleNeedle);

        // 4. Truncated output provides hint with spill file path
        expect(res.text).toContain(spillPath);

        // 5. Spill file contains all three needles including the middle needle
        const onDisk = await fs.readFile(spillPath, 'utf-8');
        expect(onDisk).toContain(headNeedle);
        expect(onDisk).toContain(middleNeedle);
        expect(onDisk).toContain(tailNeedle);
    });
});
