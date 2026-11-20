import * as fs from "fs/promises";
import { getCoreDir, getConfigFile } from "./state/paths.js";
import { setGlobalSettings, type GlobalSettings } from "./helpers/settings.js";

export interface SystemOneConfig {
    /** Model identifier, e.g. "typesafe/jev-1.13" or "clef-flash" */
    model?: string;
    /** Endpoint URL, defaults to "https://openrouter.ai/api/v1/systemone" */
    baseUrl?: string;
    /** Optional dedicated API key; falls back to OpenRouter/active provider key or env vars */
    apiKey?: string;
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
        }
    };
    settings?: GlobalSettings & {
        newChatAfterPlanning?: boolean;
        /** Global output limit. Positive integer, clamped to [1000, 500_000]. */
        toolOutputLimit?: number;
        /** Optional System One decision model configuration for fast classification */
        systemOne?: SystemOneConfig;
        [key: string]: any;
    };
}

const CONFIG_DIR = getCoreDir();
const CONFIG_FILE = getConfigFile();

const DEFAULT_CONFIG: AppConfig = {
    activeProvider: "ollama",
    model: "qwen3:4b",
    providers: {
        ollama: {}
    }
};

export async function loadConfig(): Promise<AppConfig> {
    try {
        const raw = await fs.readFile(CONFIG_FILE, "utf-8");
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
    await fs.mkdir(CONFIG_DIR, { recursive: true });
    await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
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
        await fs.access(CONFIG_FILE);
        return true;
    } catch {
        return false;
    }
}
