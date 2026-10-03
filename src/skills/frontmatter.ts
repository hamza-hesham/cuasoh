import type { FrontmatterValue } from "./types.js";

export interface ParsedFrontmatter {
    data: Record<string, FrontmatterValue>;
    body: string;
    /** Set when the block is structurally broken. `data` is still populated. */
    error: string | undefined;
}

const FENCE = "---";

function unquote(s: string): string {
    const trimmed = s.trim();
    if (
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
    ) {
        const quote = trimmed[0];
        const inner = trimmed.slice(1, -1);
        if (quote === '"') {
            return inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        } else {
            return inner.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
        }
    }
    return trimmed;
}

function isQuoted(s: string): boolean {
    const trimmed = s.trim();
    return (
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
    );
}

function parseBracketedList(s: string): string[] {
    const inner = s.trim().slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let current = "";
    let inQuote: string | null = null;
    for (let i = 0; i < inner.length; i++) {
        const char = inner[i]!;
        if (inQuote) {
            if (char === inQuote && inner[i - 1] !== "\\") {
                inQuote = null;
            }
            current += char;
        } else if (char === '"' || char === "'") {
            inQuote = char;
            current += char;
        } else if (char === ",") {
            const val = unquote(current);
            if (val) items.push(val);
            current = "";
        } else {
            current += char;
        }
    }
    const val = unquote(current);
    if (val) items.push(val);
    return items;
}

/**
 * Parses the `---`-fenced frontmatter block at the top of a SKILL.md.
 *
 * Deliberately supports only the subset the skill format needs, so no YAML
 * dependency is pulled in (see DESIGN.md §12.2 on adding dependencies):
 *
 *   key: scalar            → string
 *   key: "quoted scalar"   → string
 *   key: [a, b, c]         → list
 *   key: a, b, c           → list (for non-description/name keys)
 *   key: first line        → string, extended by indented continuations
 *     continued here
 *     - dash item          → list
 *
 * A missing or unterminated block is reported through `error` rather than
 * thrown, because one malformed skill must never abort session start.
 */
export function parseFrontmatter(content: string): ParsedFrontmatter {
    const data: Record<string, FrontmatterValue> = {};

    // Normalize line endings and strip a UTF-8 BOM so Windows-authored files
    // don't fail the opening-fence check.
    const text = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const lines = text.split("\n");

    if (lines[0]?.trim() !== FENCE) {
        return { data, body: text, error: "missing opening `---` frontmatter fence" };
    }

    let closingIndex = -1;
    for (let i = 1; i < lines.length; i++) {
        if (lines[i]!.trim() === FENCE) {
            closingIndex = i;
            break;
        }
    }

    if (closingIndex === -1) {
        return { data, body: text, error: "unterminated frontmatter block (no closing `---`)" };
    }

    const body = lines.slice(closingIndex + 1).join("\n").replace(/^\n+/, "");

    let currentKey: string | null = null;
    let currentScalar = "";
    let currentList: string[] | null = null;

    const flush = (): void => {
        if (currentKey === null) return;
        if (currentList !== null) {
            data[currentKey] = currentList.length > 0
                ? { kind: "list", value: currentList }
                : { kind: "string", value: unquote(currentScalar.trim()) };
        } else {
            let scalar = currentScalar.trim();
            if (scalar === ">" || scalar === "|") {
                scalar = "";
            } else if (scalar.startsWith(">") || scalar.startsWith("|")) {
                scalar = scalar.slice(1).trim();
            }

            if (scalar.startsWith("[") && scalar.endsWith("]")) {
                data[currentKey] = { kind: "list", value: parseBracketedList(scalar) };
            } else if (
                currentKey !== "name" &&
                currentKey !== "description" &&
                !isQuoted(scalar) &&
                scalar.includes(",")
            ) {
                data[currentKey] = {
                    kind: "list",
                    value: scalar.split(",").map((v) => unquote(v)).filter(Boolean),
                };
            } else {
                data[currentKey] = { kind: "string", value: unquote(scalar) };
            }
        }
        currentKey = null;
        currentScalar = "";
        currentList = null;
    };

    for (let i = 1; i < closingIndex; i++) {
        const line = lines[i]!;

        // Blank line ends the current entry.
        if (line.trim() === "") {
            flush();
            continue;
        }

        // Comment line.
        if (line.trim().startsWith("#")) {
            continue;
        }

        // Continuation of the previous key.
        if (/^\s/.test(line)) {
            if (currentKey === null) continue;

            const trimmed = line.trim();
            if (trimmed.startsWith("- ")) {
                currentList ??= [];
                currentList.push(unquote(trimmed.slice(2).trim()));
            } else {
                // A non-dash continuation makes the value multi-line text.
                currentList = null;
                const cleanTrimmed = unquote(trimmed);
                if (currentScalar === ">" || currentScalar === "|") {
                    currentScalar = cleanTrimmed;
                } else {
                    currentScalar = currentScalar ? `${currentScalar} ${cleanTrimmed}` : cleanTrimmed;
                }
            }
            continue;
        }

        const separator = line.indexOf(":");
        if (separator === -1) {
            // Unparseable top-level line. Keep the rest of the block usable.
            continue;
        }

        flush();

        const key = line.slice(0, separator).trim();
        const rawValue = line.slice(separator + 1).trim();
        if (!key) continue;

        currentKey = key;
        currentScalar = rawValue;
        currentList = null;
    }

    flush();

    return { data, body, error: undefined };
}

/** Reads a string field, tolerating both scalar and single-element list forms. */
export function getStringField(
    data: Record<string, FrontmatterValue>,
    key: string
): string | undefined {
    const value = data[key];
    if (!value) return undefined;
    if (value.kind === "string") return value.value.trim() || undefined;
    return value.value.join(", ").trim() || undefined;
}
