import type { AppConfig } from '../config.js';

export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export function defaultBaseUrlFor(providerName: string): string {
    return providerName === 'ollama' ? DEFAULT_OLLAMA_BASE_URL : DEFAULT_OPENAI_BASE_URL;
}

/**
 * Ensure that `existingConfig` has a `providers` map and a slot for
 * `providerName`. Used by first-run SetupWizard, which builds the
 * initial config from scratch.
 */
export function withProviderEntry(
    existingConfig: AppConfig | null | undefined,
    providerName: string,
): AppConfig {
    const base: AppConfig = existingConfig
        ? { ...existingConfig, providers: { ...(existingConfig.providers ?? {}) } }
        : {
            activeProvider: providerName,
            model: '',
            providers: {},
        };
    base.providers = base.providers ?? {};
    base.providers[providerName] = base.providers[providerName] ?? {};
    return base;
}
