import { useState, useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';
import { loadConfig, saveConfig, type AppConfig } from '../config.js';
import { listProviders, getProvider, registerProvider, unregisterProvider } from '../providers/registry.js';
import type { ProviderConnectionConfig, ModelInfo, AIProvider } from '../providers/types.js';
import { invalidateProviderModelsCache, preloadModelsForAllProviders } from '../helpers/modelSelection.js';
import { OpenAIProvider } from '../providers/openai.js';

export interface ManagedProvider {
    name: string;
    displayName: string;
    isBuiltIn: boolean;
    isConfigured: boolean;
    isActive: boolean;
    config: ProviderConnectionConfig;
    builtInConfig: ProviderConnectionConfig | undefined;
}

interface UseProviderManagerOptions {
    activeProvider: string;
    activeModel: string;
    initialConfig: AppConfig;
    onConfigChange: (config: AppConfig) => void;
}

interface UseProviderManagerReturn {
    providers: ManagedProvider[];
    selectedIndex: number;
    setSelectedIndex: Dispatch<SetStateAction<number>>;
    editingProvider: string | null;
    setEditingProvider: (name: string | null) => void;
    testingProvider: string | null;
    testResult: { name: string; success: boolean; message: string; models?: ModelInfo[] } | null;
    clearTestResult: () => void;
    deleteConfirm: string | null;
    setDeleteConfirm: (name: string | null) => void;
    showAddProvider: boolean;
    setShowAddProvider: (show: boolean) => void;
    updateProviderConfig: (name: string, config: Partial<ProviderConnectionConfig>) => Promise<void>;
    deleteProvider: (name: string) => Promise<void>;
    setActiveProvider: (name: string, model?: string) => Promise<void>;
    testProvider: (name: string) => Promise<void>;
    addCustomProvider: (params: { name: string; displayName: string; baseUrl: string; apiKey?: string; modelName?: string }) => Promise<void>;
}

const BUILT_IN_NAMES = new Set(['ollama', 'openai', 'gemini', 'anthropic']);

function getBuiltInConfig(name: string): ProviderConnectionConfig | undefined {
    switch (name) {
        case 'ollama':
            return { baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434' };
        case 'openai': {
            const cfg: ProviderConnectionConfig = {};
            if (process.env.OPENAI_API_KEY) cfg.apiKey = process.env.OPENAI_API_KEY;
            if (process.env.OPENAI_BASE_URL) cfg.baseUrl = process.env.OPENAI_BASE_URL;
            if (process.env.OPENAI_CUSTOM_MODELS) cfg.customModels = process.env.OPENAI_CUSTOM_MODELS;
            return Object.keys(cfg).length > 0 ? cfg : undefined;
        }
        case 'gemini': {
            const cfg: ProviderConnectionConfig = {};
            const key = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
            if (key) cfg.apiKey = key;
            return Object.keys(cfg).length > 0 ? cfg : undefined;
        }
        case 'anthropic': {
            const cfg: ProviderConnectionConfig = {};
            if (process.env.ANTHROPIC_API_KEY) cfg.apiKey = process.env.ANTHROPIC_API_KEY;
            return Object.keys(cfg).length > 0 ? cfg : undefined;
        }
        default:
            return undefined;
    }
}

function isProviderConfigured(provider: AIProvider, config?: ProviderConnectionConfig): boolean {
    return provider.isConfigured(config);
}

function mergeConfig(base: ProviderConnectionConfig | undefined, override: ProviderConnectionConfig): ProviderConnectionConfig {
    if (!base) {
        const clean: ProviderConnectionConfig = {};
        if (override.apiKey) clean.apiKey = override.apiKey;
        if (override.baseUrl) clean.baseUrl = override.baseUrl;
        if (override.customModels) clean.customModels = override.customModels;
        if (override.defaultHeaders !== undefined) clean.defaultHeaders = override.defaultHeaders;
        return clean;
    }
    const result: ProviderConnectionConfig = { ...base };
    if (override.apiKey !== undefined) {
        if (override.apiKey === '') delete result.apiKey;
        else result.apiKey = override.apiKey;
    }
    if (override.baseUrl !== undefined) {
        if (override.baseUrl === '') delete result.baseUrl;
        else result.baseUrl = override.baseUrl;
    }
    if (override.customModels !== undefined) {
        if (override.customModels === '') delete result.customModels;
        else result.customModels = override.customModels;
    }
    if (override.defaultHeaders !== undefined) result.defaultHeaders = override.defaultHeaders;
    return result;
}

function createConfigFromPartial(partial: Partial<ProviderConnectionConfig>): ProviderConnectionConfig {
    const result: ProviderConnectionConfig = {};
    if (partial.apiKey !== undefined) result.apiKey = partial.apiKey;
    if (partial.baseUrl !== undefined) result.baseUrl = partial.baseUrl;
    if (partial.customModels !== undefined) result.customModels = partial.customModels;
    if (partial.defaultHeaders !== undefined) result.defaultHeaders = partial.defaultHeaders;
    return result;
}

export function useProviderManager({
    activeProvider,
    activeModel,
    initialConfig,
    onConfigChange,
}: UseProviderManagerOptions): UseProviderManagerReturn {
    const [providers, setProviders] = useState<ManagedProvider[]>([]);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [editingProvider, setEditingProvider] = useState<string | null>(null);
    const [testingProvider, setTestingProvider] = useState<string | null>(null);
    const [testResult, setTestResult] = useState<{ name: string; success: boolean; message: string; models?: ModelInfo[] } | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
    const [showAddProvider, setShowAddProvider] = useState(false);

    // Build provider list from registry + config
    const rebuildProviderList = useCallback((config: AppConfig) => {
        const registryProviders = listProviders();
        const configProviders = config.providers || {};

        const merged: ManagedProvider[] = registryProviders.map((p) => {
            const isBuiltIn = BUILT_IN_NAMES.has(p.name);
            const savedConfig = configProviders[p.name] || {};
            const builtInConfig = isBuiltIn ? getBuiltInConfig(p.name) : undefined;
            const effectiveConfig = mergeConfig(builtInConfig, savedConfig);
            const providerInstance = getProvider(p.name);

            return {
                name: p.name,
                displayName: p.displayName,
                isBuiltIn,
                isConfigured: isProviderConfigured(providerInstance, effectiveConfig),
                isActive: p.name === activeProvider,
                config: savedConfig,
                builtInConfig,
            };
        });

        // Add custom providers from config that aren't in registry yet
        for (const [name, cfg] of Object.entries(configProviders)) {
            if (!BUILT_IN_NAMES.has(name) && !registryProviders.some(p => p.name === name)) {
                merged.push({
                    name,
                    displayName: name,
                    isBuiltIn: false,
                    isConfigured: isProviderConfigured(new OpenAIProvider(), cfg),
                    isActive: name === activeProvider,
                    config: cfg,
                    builtInConfig: undefined,
                });
            }
        }

        setProviders(merged);
    }, [activeProvider]);

    // Initial build
    useEffect(() => {
        rebuildProviderList(initialConfig);
    }, [initialConfig, rebuildProviderList]);

    // Rebuild when active provider changes
    useEffect(() => {
        setProviders(prev => prev.map(p => ({ ...p, isActive: p.name === activeProvider })));
    }, [activeProvider]);

    const updateProviderConfig = useCallback(async (name: string, partialConfig: Partial<ProviderConnectionConfig>) => {
        const config = await loadConfig();
        if (!config.providers) config.providers = {};
        config.providers[name] = mergeConfig(config.providers[name], createConfigFromPartial(partialConfig));
        await saveConfig(config);
        invalidateProviderModelsCache(name);
        onConfigChange(config);
        rebuildProviderList(config);
    }, [onConfigChange, rebuildProviderList]);

    const deleteProvider = useCallback(async (name: string) => {
        const config = await loadConfig();
        if (config.providers?.[name]) {
            delete config.providers[name];
            unregisterProvider(name);
            // If we deleted the active provider, fall back to another
            // configured one so config never points at an unregistered name.
            if (config.activeProvider === name) {
                const remaining = Object.keys(config.providers).filter(n => n !== name);
                config.activeProvider = remaining[0] ?? 'ollama';
                config.model = '';
            }
            await saveConfig(config);
            invalidateProviderModelsCache(name);
            onConfigChange(config);
            rebuildProviderList(config);
        }
        setDeleteConfirm(null);
    }, [onConfigChange, rebuildProviderList]);

    const setActiveProvider = useCallback(async (name: string, model?: string) => {
        const config = await loadConfig();
        config.activeProvider = name;
        if (model) {
            config.model = model;
        }
        await saveConfig(config);
        onConfigChange(config);
        rebuildProviderList(config);
    }, [onConfigChange, rebuildProviderList]);

    const testProvider = useCallback(async (name: string) => {
        setTestingProvider(name);
        setTestResult(null);

        const provider = getProvider(name);
        const providerConfig = providers.find(p => p.name === name)?.config;

        try {
            const models = await provider.listModels(providerConfig);
            setTestResult({ name, success: true, message: `Found ${models.length} models`, models });
        } catch (error: any) {
            setTestResult({ name, success: false, message: error.message || String(error) });
        } finally {
            setTestingProvider(null);
        }
    }, [providers]);

    const addCustomProvider = useCallback(async (params: { name: string; displayName: string; baseUrl: string; apiKey?: string; modelName?: string }) => {
        const { name, displayName, baseUrl, apiKey, modelName } = params;

        // Register in memory
        const provider = new OpenAIProvider();
        provider.name = name;
        provider.displayName = displayName;
        registerProvider(name, provider);

        // Persist to config
        const config = await loadConfig();
        if (!config.providers) config.providers = {};
        const newConfig: ProviderConnectionConfig = { baseUrl };
        if (apiKey) newConfig.apiKey = apiKey;
        config.providers[name] = newConfig;
        if (modelName) {
            config.activeProvider = name;
            config.model = modelName;
        }
        await saveConfig(config);
        invalidateProviderModelsCache(name);
        void preloadModelsForAllProviders(config, { purpose: 'chat' });
        onConfigChange(config);
        rebuildProviderList(config);
    }, [onConfigChange, rebuildProviderList]);

    return {
        providers,
        selectedIndex,
        setSelectedIndex,
        editingProvider,
        setEditingProvider,
        testingProvider,
        testResult,
        clearTestResult: () => setTestResult(null),
        deleteConfirm,
        setDeleteConfirm,
        showAddProvider,
        setShowAddProvider,
        updateProviderConfig,
        deleteProvider,
        setActiveProvider,
        testProvider,
        addCustomProvider,
    };
}