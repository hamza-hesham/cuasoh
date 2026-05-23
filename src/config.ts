import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";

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
    settings?: {
        autoCompact?: boolean;
        newChatAfterPlanning?: boolean;
        [key: string]: any;
    };
}

const CONFIG_DIR = path.join(os.homedir(), ".lite-code");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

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
        return { ...DEFAULT_CONFIG, ...parsed };
    } catch {
        return { ...DEFAULT_CONFIG };
    }
}

export async function saveConfig(config: AppConfig): Promise<void> {
    await fs.mkdir(CONFIG_DIR, { recursive: true });
    await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

export async function isConfigured(): Promise<boolean> {
    try {
        await fs.access(CONFIG_FILE);
        return true;
    } catch {
        return false;
    }
}
