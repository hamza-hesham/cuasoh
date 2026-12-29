import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AppConfig, SystemOneConfig } from "../config.js";
import { loadConfig, saveConfig } from "../config.js";
import { useSession } from "../state/SessionProvider.js";
import {
    getSettingSource,
    globalSettingsStore,
    resolveSettings,
    sanitizeSettings,
    type ResolvedSettings,
    type SettingKey,
    type SettingSource,
    type SettingsValues,
} from "../helpers/settings.js";
import { resolveModel } from "../helpers/models.js";
import { withActiveModelConfig, withToggledPinnedModel } from "../helpers/modelSelection.js";
import { withSystemOneProviderAndModel } from "../helpers/systemOne.js";

export type SettingsScope = "global" | "session";

export type SettingValue = boolean | number | string | undefined;

/** Subscribes a React component to the single global settings store. */
export function useGlobalSettings(): SettingsValues {
    return useSyncExternalStore(
        globalSettingsStore.subscribe,
        globalSettingsStore.getSnapshot,
        globalSettingsStore.getSnapshot,
    );
}

/** Subscribes a React component to effective (session → global → default) settings. */
export function useResolvedSettings(): ResolvedSettings {
    const globalSettings = useGlobalSettings();
    const { session } = useSession();
    return useMemo(
        () => resolveSettings(globalSettings, session.settings),
        [globalSettings, session.settings],
    );
}

interface UseSettingsOptions {
    scope: SettingsScope;
    /** Active model, used to restore a model-derived context window on reset. */
    model: string;
    onConfigChange: (config: AppConfig) => void;
}

export interface UseSettingsReturn {
    values: SettingsValues;
    globalValues: SettingsValues;
    effective: ResolvedSettings;
    globalEffective: ResolvedSettings;
    sourceFor: (key: SettingKey) => SettingSource;
    setValue: (key: SettingKey, value: SettingValue) => Promise<void>;
    resetValue: (key: SettingKey) => Promise<void>;
    setActiveProviderAndModel: (providerName: string, modelName: string) => Promise<void>;
    togglePinnedModel: (providerName: string | undefined, modelName: string) => Promise<void>;
    setSystemOneProviderAndModel: (providerName: string | undefined, modelName: string | undefined) => Promise<void>;
    setSystemOneValue: (field: keyof SystemOneConfig, value: string | number | undefined) => Promise<void>;
    setReasoningEffort: (effort: string | undefined) => void;
    saving: boolean;
    error: string | null;
    clearError: () => void;
}

function writeSetting(target: Record<string, any>, key: SettingKey, value: SettingValue): void {
    if (value === undefined) {
        delete target[key];
    } else {
        target[key] = value;
    }
}

export function useSettings({
    scope,
    model,
    onConfigChange,
}: UseSettingsOptions): UseSettingsReturn {
    const { session, updateSession } = useSession();
    const globalSettings = useGlobalSettings();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
    const pendingWritesRef = useRef(0);

    const enqueueGlobalWrite = useCallback((task: () => Promise<void>): Promise<void> => {
        pendingWritesRef.current += 1;
        setSaving(true);
        setError(null);
        const run = writeQueueRef.current.then(async () => {
            try {
                await task();
            } catch (err: any) {
                setError(err?.message || String(err));
            } finally {
                pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
                if (pendingWritesRef.current === 0) setSaving(false);
            }
        });
        writeQueueRef.current = run;
        return run;
    }, []);

    const sessionSettings = session.settings;
    const values: SettingsValues = scope === "global" ? globalSettings : sessionSettings;
    const globalEffective = useMemo(
        () => resolveSettings(globalSettings, undefined),
        [globalSettings],
    );
    const effective = useMemo(
        () => (scope === "global"
            ? globalEffective
            : resolveSettings(globalSettings, sessionSettings)),
        [scope, globalEffective, globalSettings, sessionSettings],
    );

    const defaultContextWindow = useCallback(
        () => resolveModel(model).contextLength ?? 131_072,
        [model],
    );

    const setValue = useCallback(async (key: SettingKey, value: SettingValue) => {
        if (scope === "global") {
            return enqueueGlobalWrite(async () => {
                const disk = await loadConfig();
                const prevGlobalResolved = resolveSettings(disk.settings, undefined);
                const nextSettings: Record<string, any> = { ...(disk.settings ?? {}) };
                writeSetting(nextSettings, key, value);
                const nextConfig: AppConfig = { ...disk, settings: nextSettings };
                await saveConfig(nextConfig);
                onConfigChange(nextConfig);

                if (key === "contextWindow") {
                    const nextGlobalContext = sanitizeSettings(nextConfig.settings).contextWindow;
                    updateSession(prev => {
                        if (!prev) return prev!;
                        const sessionContext = sanitizeSettings(prev.settings).contextWindow;
                        const contextLength = sessionContext ?? nextGlobalContext ?? defaultContextWindow();
                        return { ...prev, contextLength };
                    });
                }

                // Clear legacy session defaults that matched the previous global value so
                // global changes propagate without turning into session overrides or
                // clobbering an explicit session divergence.
                if (key === "autoAcceptEdits" || key === "skipPermissions") {
                    updateSession(prev => {
                        if (!prev) return prev!;
                        const prevSessionVal = key === "skipPermissions"
                            ? prev.settings?.skipPermissions
                            : prev.settings?.autoAcceptEdits;
                        const prevGlobalVal = key === "skipPermissions"
                            ? prevGlobalResolved.skipPermissions
                            : prevGlobalResolved.autoAcceptEdits;
                        if (prevSessionVal === undefined || prevSessionVal !== prevGlobalVal) {
                            return prev;
                        }
                        const next: Record<string, any> = { ...prev.settings };
                        writeSetting(next, key, undefined);
                        return { ...prev, settings: next };
                    });
                }
            });
        }

        setError(null);
        try {
            updateSession(prev => {
                if (!prev) return prev!;
                const next: Record<string, any> = { ...prev.settings };
                writeSetting(next, key, value);
                const nextContextLength = key === "contextWindow"
                    ? (resolveSettings(globalSettingsStore.getSnapshot(), next).contextWindow ?? defaultContextWindow())
                    : prev.contextLength;
                return { ...prev, settings: next, contextLength: nextContextLength };
            });
        } catch (err: any) {
            setError(err?.message || String(err));
        }
    }, [scope, enqueueGlobalWrite, onConfigChange, updateSession, defaultContextWindow]);

    const resetValue = useCallback(async (key: SettingKey) => {
        await setValue(key, undefined);
    }, [setValue]);

    const updateGlobalConfig = useCallback(
        (updater: (disk: AppConfig) => AppConfig) =>
            enqueueGlobalWrite(async () => {
                const disk = await loadConfig();
                const nextConfig = updater(disk);
                await saveConfig(nextConfig);
                onConfigChange(nextConfig);
            }),
        [enqueueGlobalWrite, onConfigChange],
    );

    const setActiveProviderAndModel = useCallback(
        (providerName: string, modelName: string) =>
            updateGlobalConfig(disk => withActiveModelConfig(disk, providerName, modelName)),
        [updateGlobalConfig],
    );

    const togglePinnedModelSetting = useCallback(
        (providerName: string | undefined, modelName: string) =>
            updateGlobalConfig(disk => withToggledPinnedModel(disk, providerName, modelName)),
        [updateGlobalConfig],
    );

    const setSystemOneProviderAndModel = useCallback(async (
        providerName: string | undefined,
        modelName: string | undefined,
    ) => {
        await updateGlobalConfig(disk => withSystemOneProviderAndModel(disk, providerName, modelName));
    }, [updateGlobalConfig]);

    const setSystemOneValue = useCallback(async (
        field: keyof SystemOneConfig,
        value: string | number | undefined,
    ) => {
        await updateGlobalConfig(disk => {
            const nextSystemOne: Record<string, any> = { ...(disk.settings?.systemOne ?? {}) };
            const normalized = typeof value === "string" ? value.trim() : value;
            if (normalized === undefined || normalized === "") {
                delete nextSystemOne[field];
            } else {
                nextSystemOne[field] = normalized;
            }
            const nextSettings: Record<string, any> = { ...(disk.settings ?? {}) };
            if (Object.keys(nextSystemOne).length === 0) {
                delete nextSettings.systemOne;
            } else {
                nextSettings.systemOne = nextSystemOne;
            }
            return { ...disk, settings: nextSettings };
        });
    }, [updateGlobalConfig]);

    const setReasoningEffort = useCallback((effort: string | undefined) => {
        updateSession(prev => {
            if (!prev) return prev!;
            const nextSettings: Record<string, any> = { ...prev.settings };
            if (effort === undefined) {
                delete nextSettings.reasoningEffort;
            } else {
                nextSettings.reasoningEffort = effort;
            }
            return { ...prev, settings: nextSettings };
        });
    }, [updateSession]);

    const sourceFor = useCallback(
        (key: SettingKey) => getSettingSource(key, globalSettings, sessionSettings),
        [globalSettings, sessionSettings],
    );

    return {
        values,
        globalValues: globalSettings,
        effective,
        globalEffective,
        sourceFor,
        setValue,
        resetValue,
        setActiveProviderAndModel,
        togglePinnedModel: togglePinnedModelSetting,
        setSystemOneProviderAndModel,
        setSystemOneValue,
        setReasoningEffort,
        saving,
        error,
        clearError: () => setError(null),
    };
}
