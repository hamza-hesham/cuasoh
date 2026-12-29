import { useCallback, useEffect, useRef } from 'react';
import type { AppConfig } from '../config.js';
import type { ModelInfo, ModelPurpose } from '../providers/types.js';
import {
    areModelListsEqual,
    fetchModelsForAllProviders,
    formatProviderFailuresNotice,
    type ComparableModel,
} from '../helpers/modelSelection.js';

export interface AllProviderModelsPatch {
    models?: ModelInfo[];
    /**
     * When a refresh returns 0 live models alongside provider errors, only previously
     * rendered rows from these failed providers are kept (cleanly empty providers clear).
     */
    preserveProviders?: readonly string[];
    notice?: string | null;
    isRefreshing: boolean;
}

/** Applies a loader patch while dropping rows from providers that cleanly refreshed to empty. */
export function resolveAllProviderModelsPatch<T extends ComparableModel>(
    prev: T[],
    patch: AllProviderModelsPatch,
): (T | ModelInfo)[] {
    const next = patch.models !== undefined
        ? patch.models
        : patch.preserveProviders !== undefined
            ? prev.filter((m) => Boolean(m.provider && patch.preserveProviders!.includes(m.provider)))
            : prev;
    return areModelListsEqual(prev, next) ? prev : next;
}

export interface UseAllProviderModelsLoaderOptions {
    getConfig: () => AppConfig | Promise<AppConfig>;
    emptyMessage: string;
    formatError?: (message: string) => string;
    formatRefreshError?: (message: string) => string;
    onStart?: (alreadyOpen: boolean) => void;
    onApply: (patch: AllProviderModelsPatch, openedNow: boolean) => void;
    onClosedError: (message: string, isError: boolean) => void;
    onFinally?: () => void;
}

/** Coordinates progressive multi-provider model loading, cancellation, and refresh state. */
export function useAllProviderModelsLoader(options: UseAllProviderModelsLoaderOptions) {
    const optionsRef = useRef(options);
    optionsRef.current = options;
    const requestIdRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);

    const cancel = useCallback((): boolean => {
        const hadActive = abortRef.current !== null;
        requestIdRef.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        return hadActive;
    }, []);

    useEffect(() => () => { cancel(); }, [cancel]);

    const load = useCallback(async (opts?: { forceRefresh?: boolean; purpose?: ModelPurpose }) => {
        const forceRefresh = opts?.forceRefresh ?? false;
        cancel();
        const requestId = requestIdRef.current;
        const controller = new AbortController();
        abortRef.current = controller;
        const isStale = () => requestIdRef.current !== requestId || controller.signal.aborted;

        let opened = forceRefresh;
        const o = optionsRef.current;
        const fmtErr = o.formatError ?? ((m: string) => m);
        const fmtRefreshErr = o.formatRefreshError ?? fmtErr;
        o.onStart?.(opened);
        if (opened) o.onApply({ isRefreshing: true }, false);

        const applyResult = (models: ModelInfo[], notice: string | null, isRefreshing: boolean) => {
            const openedNow = !opened;
            opened = true;
            optionsRef.current.onApply({ models, notice, isRefreshing }, openedNow);
        };

        try {
            const config = await o.getConfig();
            if (isStale()) return;

            const result = await fetchModelsForAllProviders(config, {
                purpose: opts?.purpose ?? 'chat',
                useCache: true,
                ...(forceRefresh ? { forceRefresh: true } : {}),
                signal: controller.signal,
                onUpdate: (u) => {
                    // Intermediate progress only; the post-await block below handles finalization once.
                    if (isStale() || u.pendingProviders === 0) return;
                    const notice = formatProviderFailuresNotice(u.failures, u.models);
                    if (u.models.length > 0) applyResult(u.models, notice, true);
                    else if (opened) optionsRef.current.onApply({ notice, isRefreshing: true }, false);
                },
            });

            if (isStale()) return;
            abortRef.current = null;

            if (result.models.length > 0) {
                applyResult(result.models, formatProviderFailuresNotice(result.failures, result.models), false);
                return;
            }

            const summary = result.failures.map((f) => `${f.displayName}: ${f.error}`).join('; ');
            const hasFailures = result.failures.length > 0;
            const message = hasFailures
                ? (opened ? fmtRefreshErr(summary) : fmtErr(summary))
                : optionsRef.current.emptyMessage;

            if (opened) {
                optionsRef.current.onApply(
                    {
                        ...(hasFailures
                            ? { preserveProviders: result.failures.map((f) => f.provider) }
                            : { models: [] }),
                        notice: message,
                        isRefreshing: false,
                    },
                    false,
                );
            } else {
                optionsRef.current.onClosedError(message, hasFailures);
            }
        } catch (err) {
            if (isStale()) return;
            abortRef.current = null;
            const raw = err instanceof Error ? err.message : String(err);
            if (opened) optionsRef.current.onApply({ notice: fmtRefreshErr(raw), isRefreshing: false }, false);
            else optionsRef.current.onClosedError(fmtErr(raw), true);
        } finally {
            if (requestIdRef.current === requestId) {
                abortRef.current = null;
                optionsRef.current.onFinally?.();
            }
        }
    }, [cancel]);

    return { load, cancel };
}
