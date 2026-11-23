import * as fs from 'fs/promises';
import * as path from 'path';
import { getCacheDir } from '../state/paths.js';
import { updateDynamicModelCatalog, getDynamicModelCatalogSize } from './models.js';
import { updateDynamicProviderRegistry } from './providerRegistry.js';

export const CACHE_DIR = getCacheDir();
export const CACHE_FILE = path.join(CACHE_DIR, 'models-dev.json');
export const META_FILE = path.join(CACHE_DIR, 'models-dev.meta.json');
export const MODELS_DEV_URL = 'https://models.dev/api.json?type=all';
export const SYNC_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface CacheMeta {
    etag?: string | undefined;
    lastChecked: number;
    url?: string | undefined;
}

/**
 * Initializes the model catalog from local disk cache on startup.
 * Entirely local, synchronous/fast, and never makes a network request.
 */
export async function initializeModelCache(customCacheFile = CACHE_FILE): Promise<boolean> {
    try {
        const raw = await fs.readFile(customCacheFile, 'utf-8');
        const parsed = JSON.parse(raw);
        updateDynamicModelCatalog(parsed);
        updateDynamicProviderRegistry(parsed);
        return true;
    } catch {
        // Cache miss: static bundled constants will be used seamlessly
        return false;
    }
}

/**
 * Performs a non-blocking background check against models.dev using HTTP ETags.
 * Uses HTTP 304 Not Modified to verify cache freshness with 0 bytes transferred.
 * Fails silently if offline or on network error.
 */
export async function syncModelsInBackground(options?: {
    force?: boolean;
    cacheDir?: string;
    cacheFile?: string;
    metaFile?: string;
    url?: string;
    fetchFn?: typeof fetch;
}): Promise<{ status: 'fresh' | 'not_modified' | 'updated' | 'failed'; modelCount?: number }> {
    const cacheDir = options?.cacheDir ?? CACHE_DIR;
    const cacheFile = options?.cacheFile ?? CACHE_FILE;
    const metaFile = options?.metaFile ?? META_FILE;
    const url = options?.url ?? MODELS_DEV_URL;
    const fetchImpl = options?.fetchFn ?? fetch;
    const force = options?.force ?? false;

    try {
        await fs.mkdir(cacheDir, { recursive: true });

        let meta: CacheMeta = { lastChecked: 0 };
        try {
            const metaRaw = await fs.readFile(metaFile, 'utf-8');
            meta = JSON.parse(metaRaw);
        } catch {
            // No meta file yet
        }

        const now = Date.now();
        const urlMatches = meta.url === url;
        if (!force && urlMatches && now - meta.lastChecked < SYNC_INTERVAL_MS) {
            return { status: 'fresh', modelCount: getDynamicModelCatalogSize() };
        }

        const headers: Record<string, string> = {
            'Accept-Encoding': 'gzip, deflate, br',
        };
        if (urlMatches && meta.etag) {
            headers['If-None-Match'] = meta.etag;
        }

        const response = await fetchImpl(url, {
            headers,
            signal: AbortSignal.timeout(10000), // 10s timeout
        });

        if (response.status === 304) {
            meta.lastChecked = now;
            meta.url = url;
            await fs.writeFile(metaFile, JSON.stringify(meta), 'utf-8');
            return { status: 'not_modified', modelCount: getDynamicModelCatalogSize() };
        }

        if (response.ok) {
            const newEtag = response.headers.get('etag') || undefined;
            const data = await response.json();

            await fs.writeFile(cacheFile, JSON.stringify(data), 'utf-8');
            meta.etag = newEtag;
            meta.lastChecked = now;
            meta.url = url;
            await fs.writeFile(metaFile, JSON.stringify(meta), 'utf-8');

            // Hot-update in-memory registry
            updateDynamicModelCatalog(data);
            updateDynamicProviderRegistry(data);
            return { status: 'updated', modelCount: getDynamicModelCatalogSize() };
        }

        return { status: 'failed' };
    } catch {
        // Network errors / timeouts in background are non-fatal
        return { status: 'failed' };
    }
}
