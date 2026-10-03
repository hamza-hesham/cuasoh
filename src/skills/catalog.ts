import type { Skill } from "./types.js";
import { discoverSkills, type DiscoverSkillsOptions } from "./discovery.js";

const SKILL_FILENAME = "SKILL.md";

/**
 * Builds the always-on `<skills>` catalog block for the system prompt.
 *
 * Only each skill's name, description and absolute directory are included —
 * the body is read on demand via the existing `read_file` tool, which keeps
 * the permanent prompt cost to roughly a line per skill.
 *
 * Returns an empty string when no valid skills exist so the caller can omit
 * the block entirely rather than spending tokens on an empty section.
 */
export async function getSkillsCatalog(
    rootPath: string,
    options?: DiscoverSkillsOptions
): Promise<string> {
    const skills = await discoverSkills(rootPath, options);
    if (skills.length === 0) {
        return "";
    }

    // A shadowed user-scope skill is already absent from this list, so the
    // header note below is the only place the precedence rule needs stating.
    const entries = skills.map((skill) =>
        `      - ${skill.name}  (${skill.scope})
        ${skill.description}
        Read ${skill.dir}/${SKILL_FILENAME} for the full instructions.`
    );

    return `
<skills>
    Skills are reusable instruction packs. Each entry below gives you a directory.
    The catalog deliberately lists only each skill's name and description so it
    stays small — you have not read a skill's instructions yet.

    When a task matches a skill's description, read its SKILL.md BEFORE acting.
    Do not guess at a skill's contents from its name, and do not act on the
    description alone. Once you have read SKILL.md, follow whatever it points
    you at (reference files, scripts, templates) using read_file, list_directory
    and run_shell.

    Available skills (project scope shadows a user-scope skill of the same name):
${entries.join("\n")}
</skills>
`.trim();
}
