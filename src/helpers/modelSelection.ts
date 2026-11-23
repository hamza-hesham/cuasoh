import type { ModelInfo, ModelPurpose, ProviderConnectionConfig } from "../providers/types.js";
import { getProvider } from "../providers/registry.js";
import { getRegistryProviderModels, getRegistryProviderModelType } from "./providerRegistry.js";
import { filterModelsByPurpose } from "./modelTypes.js";

function isModelsEndpointUnsupported(err: unknown): boolean {
    const status = (err as { status?: unknown } | null)?.status;
    return status === 404 || status === 405 || status === 501;
}

/**
 * Loads deduplicated models for a provider and selection purpose (`chat` or `decision`),
 * falling back to configured `customModels` and—when the live listing returns empty or
 * `/models` is unsupported—the local `models.dev` registry cache.
 */
export async function fetchModelsForProvider(
    providerName: string,
    providerConfig?: ProviderConnectionConfig,
    purpose: ModelPurpose = "chat",
): Promise<ModelInfo[]> {
    let fetchError: unknown;
    let models: ModelInfo[] = [];

    try {
        models = await getProvider(providerName).listModels(providerConfig, { purpose });
    } catch (err) {
        fetchError = err;
        models = [];
    }

    if (models.length === 0 && providerConfig?.customModels) {
        const custom = providerConfig.customModels
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean)
            .map((name): ModelInfo => {
                const modelType = getRegistryProviderModelType(providerName, name);
                return {
                    name,
                    displayName: name,
                    ...(modelType ? { modelType } : {}),
                };
            });
        models = filterModelsByPurpose(custom, purpose);
    }

    if (models.length === 0 && (!fetchError || isModelsEndpointUnsupported(fetchError))) {
        models = getRegistryProviderModels(providerName, purpose).map((name) => {
            const modelType = getRegistryProviderModelType(providerName, name);
            return {
                name,
                ...(modelType ? { modelType } : {}),
            };
        });
    }

    const seen = new Set<string>();
    const unique = models.filter((m) => m.name && !seen.has(m.name) && seen.add(m.name));

    if (unique.length === 0 && fetchError) {
        throw fetchError;
    }

    return unique;
}
