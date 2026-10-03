import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import type { Skill, SkillScope } from "./types.js";
import { parseFrontmatter, getStringField } from "./frontmatter.js";

const SKILL_FILENAME = "SKILL.md";

export interface DiscoverSkillsOptions {
    userSkillsDir?: string;
}

/** User scope — shared across every project. */
const userSkillsDir = (): string =>
    process.env.LITE_CODE_USER_SKILLS_DIR || path.join(os.homedir(), ".lite-code", "skills");

/** Project scope — committed alongside the code, shadows user scope by name. */
const projectSkillsDir = (rootPath: string): string =>
    path.join(rootPath, ".lite-code", "skills");

async function buildSignature(dirs: string[]): Promise<string> {
    const parts: string[] = [];
    for (const dir of dirs) {
        parts.push(dir);
        let entries;
        try {
            entries = await fs.readdir(dir);
        } catch {
            continue;
        }
        for (const entry of entries.sort()) {
            const file = path.join(dir, entry, SKILL_FILENAME);
            try {
                const stat = await fs.stat(file);
                parts.push(`${entry}:${stat.size}:${stat.mtimeMs}`);
            } catch {
                // Folder without a SKILL.md, or not readable.
            }
        }
    }
    return parts.join("|");
}

const cache = new Map<string, { signature: string; skills: Skill[] }>();

async function readSkillDir(dir: string, scope: SkillScope): Promise<Skill[]> {
    let entries;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return [];
    }

    const skills: Skill[] = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;

        const skillDir = path.join(dir, entry.name);
        const file = path.join(skillDir, SKILL_FILENAME);

        let raw: string;
        let size: number;
        try {
            const [content, stat] = await Promise.all([
                fs.readFile(file, "utf-8"),
                fs.stat(file),
            ]);
            raw = content;
            size = stat.size;
        } catch {
            // No SKILL.md — a plain helper folder, not a skill. Not an error.
            continue;
        }

        const { data, error } = parseFrontmatter(raw);
        if (error) {
            console.warn(`[lite-code] Skipping skill "${entry.name}" in ${dir}: ${error}`);
            continue;
        }

        const name = getStringField(data, "name");
        const description = getStringField(data, "description");

        if (!name || !description) {
            const missing = [!name && "name", !description && "description"].filter(Boolean).join(" and ");
            console.warn(`[lite-code] Skipping skill "${entry.name}" in ${dir}: frontmatter is missing ${missing}`);
            continue;
        }

        if (name !== entry.name) {
            console.warn(`[lite-code] Skipping skill in ${skillDir}: frontmatter name "${name}" does not match its folder name "${entry.name}"`);
            continue;
        }

        const { name: _n, description: _d, ...rest } = data;
        skills.push({
            name,
            description,
            dir: skillDir,
            scope,
            bodyBytes: size,
            frontmatter: rest,
        });
    }

    return skills;
}

/**
 * Discovers all valid skills for a project, with project scope shadowing user
 * scope when both define the same skill name.
 *
 * A malformed skill is warned about and skipped — it never throws, so one bad
 * file cannot prevent a session from starting.
 */
export async function discoverSkills(
    rootPath: string,
    options?: DiscoverSkillsOptions
): Promise<Skill[]> {
    const userDir = options?.userSkillsDir ?? userSkillsDir();
    const dirs = [userDir, projectSkillsDir(rootPath)];
    const signature = await buildSignature(dirs);

    const cacheKey = `${rootPath}::${userDir}`;
    const cached = cache.get(cacheKey);
    if (cached && cached.signature === signature) {
        return cached.skills;
    }

    const [userSkills, projectSkills] = await Promise.all([
        readSkillDir(dirs[0]!, "user"),
        readSkillDir(dirs[1]!, "project"),
    ]);

    // Project wins: seed with user, then overwrite on collision.
    const byName = new Map<string, Skill>();
    for (const skill of userSkills) byName.set(skill.name, skill);
    for (const skill of projectSkills) byName.set(skill.name, skill);

    const skills = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    cache.set(cacheKey, { signature, skills });
    return skills;
}
