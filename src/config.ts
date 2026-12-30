import * as fs from "fs/promises";
import { getCoreDir, getConfigFile } from "./state/paths.js";
import { setGlobalSettings, type GlobalSettings } from "./helpers/settings.js";

export interface SystemOneConfig {
    /** Configured provider name, e.g. "openrouter", "vercel", "ollama" */
    provider?: string;
    /** Model identifier, e.g. "typesafe/jev-1.13" or "clef-flash" */
    model?: string;
    /** Probability threshold (0..1) above which `is_risky` rejects the command (default: 0.3) */
    threshold?: number;
    /** Lower probability bound (0..1) below which System One confidently allows without LLM escalation (default: 0.15) */
    lowThreshold?: number;
    /** Upper probability bound (0..1) above which System One confidently denies without LLM escalation (default: 0.6) */
    highThreshold?: number;
}

export interface AppConfig {
    activeProvider: string;
    model: string;
    providers: {
        [providerName: string]: {
            apiKey?: string;
            baseUrl?: string;
            customModels?: string;
            maxTokens?: number;
        }
    };
    settings?: GlobalSettings & {
        newChatAfterPlanning?: boolean;
        /** Global output limit. Positive integer, clamped to [1000, 500_000]. */
        toolOutputLimit?: number;
        /** Optional System One decision model configuration for fast classification */
        systemOne?: SystemOneConfig;
        /** User-starred models keyed as "provider/model" (or "model" without provider). */
        pinnedModels?: string[] | undefined;
        /** Recently selected models (most recent first), keyed as "provider/model". */
        recentModels?: string[] | undefined;
        [key: string]: any;
    };
}

const DEFAULT_CONFIG: AppConfig = {
    activeProvider: "ollama",
    model: "qwen3:4b",
    providers: {
        ollama: {}
    }
};

export async function loadConfig(): Promise<AppConfig> {
    try {
        const raw = await fs.readFile(getConfigFile(), "utf-8");
        const parsed = JSON.parse(raw);
        const config = { ...DEFAULT_CONFIG, ...parsed };
        setGlobalSettings(config.settings);
        return config;
    } catch {
        setGlobalSettings(DEFAULT_CONFIG.settings);
        return { ...DEFAULT_CONFIG };
    }
}

export async function saveConfig(config: AppConfig): Promise<void> {
    const configDir = getCoreDir();
    const configFile = getConfigFile();
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(configFile, JSON.stringify(config, null, 2), {
        encoding: "utf-8",
        mode: 0o600,
    });
    if (process.platform !== "win32") {
        await fs.chmod(configDir, 0o700).catch(() => {});
        await fs.chmod(configFile, 0o600).catch(() => {});
    }
    setGlobalSettings(config.settings);
}

/**
 * Validates and clamps a tool output limit value.
 * Returns undefined if the value is invalid or not provided.
 */
export function validateToolOutputLimit(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.max(1_000, Math.min(500_000, Math.round(n)));
}

export async function isConfigured(): Promise<boolean> {
    try {
        await fs.access(getConfigFile());
        return true;
    } catch {
        return false;
    }
}
