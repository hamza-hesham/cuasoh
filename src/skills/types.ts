/**
 * Where a skill was discovered. Project scope shadows user scope when both
 * define the same skill name.
 */
export type SkillScope = "project" | "user";

/**
 * A single `key: value` pair from a SKILL.md frontmatter block.
 *
 * `list` is populated for comma-separated values (`a, b, c`) and for dash
 * items on continuation lines (`- item`). Scalars keep the raw string so an
 * unknown key is never lossy.
 */
export type FrontmatterValue =
    | { kind: "string"; value: string }
    | { kind: "list"; value: string[] };

/**
 * A discovered skill: a folder containing a SKILL.md plus whatever the body
 * points at. Only `name`, `description` and `dir` are needed by the catalog —
 * the body itself is read lazily by the model via `read_file`.
 */
export interface Skill {
    /** Folder name. Must match the frontmatter `name` field. */
    name: string;
    /**
     * The only text the model sees at catalog time, so it must state *when*
     * to use the skill, not just what it is.
     */
    description: string;
    /** Absolute path to the skill folder. */
    dir: string;
    scope: SkillScope;
    /** Byte size of SKILL.md. */
    bodyBytes: number;
    /** Raw frontmatter values, excluding `name` and `description`. */
    frontmatter: Record<string, FrontmatterValue>;
}
