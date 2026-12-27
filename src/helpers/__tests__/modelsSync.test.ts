import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import {
    initializeModelCache,
    syncModelsInBackground,
    MODELS_DEV_URL,
    type CacheMeta,
} from '../modelsSync.js';
import {
    clearDynamicModelCatalog,
    getDynamicModelCatalogSize,
    getModelCatalogVersion,
    resolveModelReasoning,
    subscribeModelCatalog,
} from '../models.js';

describe('modelsSync', () => {
    const testDir = path.join(os.tmpdir(), `lite-code-sync-test-${Date.now()}`);
    const testCacheFile = path.join(testDir, 'models-dev.json');
    const testMetaFile = path.join(testDir, 'models-dev.meta.json');

    beforeEach(async () => {
        clearDynamicModelCatalog();
        await fs.mkdir(testDir, { recursive: true });
    });

    afterEach(async () => {
        try {
            await fs.rm(testDir, { recursive: true, force: true });
        } catch {}
    });

    describe('initializeModelCache', () => {
        it('returns false gracefully when cache file does not exist', async () => {
            const result = await initializeModelCache(path.join(testDir, 'non-existent.json'));
            expect(result).toBe(false);
            expect(getDynamicModelCatalogSize()).toBe(0);
        });

        it('hydrates dynamic catalog from valid cached JSON', async () => {
            const mockCatalog = {
                openai: {
                    models: {
                        'gpt-custom-test': {
                            id: 'gpt-custom-test',
                            reasoning: true,
                            reasoning_options: [{ type: 'effort', values: ['high'] }],
                        },
                    },
                },
            };
            await fs.writeFile(testCacheFile, JSON.stringify(mockCatalog), 'utf-8');

            const versionBefore = getModelCatalogVersion();
            const onUpdate = vi.fn();
            const unsubscribe = subscribeModelCatalog(onUpdate);
            try {
                const result = await initializeModelCache(testCacheFile);
                expect(result).toBe(true);
                expect(getDynamicModelCatalogSize()).toBeGreaterThan(0);
                expect(getModelCatalogVersion()).toBeGreaterThan(versionBefore);
                expect(onUpdate).toHaveBeenCalledTimes(1);
            } finally {
                unsubscribe();
            }

            const resolved = resolveModelReasoning('gpt-custom-test');
            expect(resolved.reasoning).toBe(true);
            expect(resolved.reasoning_options?.[0]).toEqual({ type: 'effort', values: ['high'] });
        });
    });

    describe('syncModelsInBackground', () => {
        it('skips network fetch when cache is fresh, url matches, and not forced', async () => {
            const mockMeta: CacheMeta = {
                etag: 'test-etag-1',
                lastChecked: Date.now(), // fresh
                url: MODELS_DEV_URL,
            };
            await fs.writeFile(testMetaFile, JSON.stringify(mockMeta), 'utf-8');

            const mockFetch = vi.fn();
            const result = await syncModelsInBackground({
                cacheDir: testDir,
                cacheFile: testCacheFile,
                metaFile: testMetaFile,
                fetchFn: mockFetch as any,
            });

            expect(result.status).toBe('fresh');
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('invalidates fresh cache and omits stale ETag when models.dev URL changes', async () => {
            const mockMeta: CacheMeta = {
                etag: 'old-url-etag',
                lastChecked: Date.now(), // fresh timestamp, but old/missing URL
            };
            await fs.writeFile(testMetaFile, JSON.stringify(mockMeta), 'utf-8');

            const mockFetch = vi.fn().mockResolvedValueOnce({
                status: 200,
                ok: true,
                headers: {
                    get: (name: string) => (name.toLowerCase() === 'etag' ? 'new-url-etag' : null),
                },
                json: async () => ({}),
            });

            const result = await syncModelsInBackground({
                cacheDir: testDir,
                cacheFile: testCacheFile,
                metaFile: testMetaFile,
                fetchFn: mockFetch as any,
            });

            expect(result.status).toBe('updated');
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch.mock.calls[0]![1].headers['If-None-Match']).toBeUndefined();

            const updatedMeta: CacheMeta = JSON.parse(await fs.readFile(testMetaFile, 'utf-8'));
            expect(updatedMeta.url).toBe(MODELS_DEV_URL);
            expect(updatedMeta.etag).toBe('new-url-etag');
        });

        it('handles HTTP 304 Not Modified without rewriting cache file', async () => {
            const mockMeta: CacheMeta = {
                etag: 'etag-304',
                lastChecked: 0, // stale
                url: MODELS_DEV_URL,
            };
            await fs.writeFile(testMetaFile, JSON.stringify(mockMeta), 'utf-8');
            await fs.writeFile(testCacheFile, JSON.stringify({ old: true }), 'utf-8');

            const mockFetch = vi.fn().mockResolvedValueOnce({
                status: 304,
                ok: false,
            });

            const result = await syncModelsInBackground({
                force: true,
                cacheDir: testDir,
                cacheFile: testCacheFile,
                metaFile: testMetaFile,
                fetchFn: mockFetch as any,
            });

            expect(result.status).toBe('not_modified');
            expect(mockFetch).toHaveBeenCalled();
            const headers = mockFetch.mock.calls[0][1].headers;
            expect(headers['If-None-Match']).toBe('etag-304');

            // Meta lastChecked was updated
            const updatedMeta: CacheMeta = JSON.parse(await fs.readFile(testMetaFile, 'utf-8'));
            expect(updatedMeta.lastChecked).toBeGreaterThan(0);
        });

        it('handles HTTP 200 OK by updating cache, metadata, and dynamic catalog', async () => {
            const mockNewData = {
                google: {
                    models: {
                        'gemini-future-99': {
                            id: 'gemini-future-99',
                            reasoning: true,
                            reasoning_options: [{ type: 'budget_tokens', min: 1024 }],
                        },
                    },
                },
            };

            const mockFetch = vi.fn().mockResolvedValueOnce({
                status: 200,
                ok: true,
                headers: {
                    get: (name: string) => (name.toLowerCase() === 'etag' ? 'new-etag-200' : null),
                },
                json: async () => mockNewData,
            });

            const result = await syncModelsInBackground({
                force: true,
                cacheDir: testDir,
                cacheFile: testCacheFile,
                metaFile: testMetaFile,
                fetchFn: mockFetch as any,
            });

            expect(result.status).toBe('updated');

            const cached = JSON.parse(await fs.readFile(testCacheFile, 'utf-8'));
            expect(cached.google.models['gemini-future-99']).toBeDefined();

            const meta: CacheMeta = JSON.parse(await fs.readFile(testMetaFile, 'utf-8'));
            expect(meta.etag).toBe('new-etag-200');

            // In-memory catalog hot-updated
            const resolved = resolveModelReasoning('gemini-future-99');
            expect(resolved.reasoning).toBe(true);
            expect(resolved.reasoning_options?.[0]).toEqual({ type: 'budget_tokens', min: 1024 });
        });

        it('fails gracefully without throwing when network fails', async () => {
            const mockFetch = vi.fn().mockRejectedValueOnce(new Error('Network offline'));

            const result = await syncModelsInBackground({
                force: true,
                cacheDir: testDir,
                cacheFile: testCacheFile,
                metaFile: testMetaFile,
                fetchFn: mockFetch as any,
            });

            expect(result.status).toBe('failed');
        });
    });
});
