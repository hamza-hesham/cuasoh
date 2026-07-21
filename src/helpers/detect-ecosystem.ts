import * as fs from "fs/promises";
import * as path from "path";
import { ECOSYSTEM_MARKERS, MANIFEST_FALLBACKS } from "../constants/ecosystems.js";

const fileExistsAt = async (root: string, file: string): Promise<boolean> => {
    try {
        await fs.access(path.join(root, file));
        return true;
    } catch {
        return false;
    }
};

export const detectProjectEcosystem = async (rootPath: string): Promise<string> => {
    const found: string[] = [];

    for (const [marker, ecosystem, tool] of ECOSYSTEM_MARKERS) {
        if (await fileExistsAt(rootPath, marker)) found.push(`${ecosystem} (${tool})`);
    }
    if (found.length === 0) {
        for (const [marker, label] of MANIFEST_FALLBACKS) {
            if (await fileExistsAt(rootPath, marker)) found.push(label);
        }
    }
    return found.length > 0
        ? found.join(", ")
        : "unknown — no recognized project manifest at root; verify tooling before assuming any";
};