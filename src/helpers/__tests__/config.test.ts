import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import * as paths from '../../state/paths.js';
import { loadConfig } from '../../config.js';

describe('config defaults', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns empty activeProvider, model, and providers when config file does not exist (no ollama default)', async () => {
        const missingFile = path.join(os.tmpdir(), `cuasoh-missing-config-${Date.now()}.json`);
        vi.spyOn(paths, 'getConfigFile').mockReturnValue(missingFile);

        const cfg = await loadConfig();
        expect(cfg).toEqual({
            activeProvider: '',
            model: '',
            providers: {},
        });
    });

    it('does not inject ollama into providers when loading a config without providers', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cuasoh-cfg-test-'));
        try {
            const cfgFile = path.join(tempDir, 'config.json');
            await fs.writeFile(
                cfgFile,
                JSON.stringify({ activeProvider: 'openai', model: 'gpt-4o', providers: { openai: { apiKey: 'sk-test' } } }),
                'utf-8',
            );
            vi.spyOn(paths, 'getConfigFile').mockReturnValue(cfgFile);

            const cfg = await loadConfig();
            expect(cfg.activeProvider).toBe('openai');
            expect(cfg.model).toBe('gpt-4o');
            expect(Object.keys(cfg.providers)).toEqual(['openai']);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    });
});
