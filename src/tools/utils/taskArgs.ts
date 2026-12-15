export function parseStringArrayArg(raw: unknown): string[] | null {
    let arr: unknown = raw;
    if (typeof arr === "string") {
        try {
            arr = JSON.parse(arr);
        } catch {
            return null;
        }
    }
    if (!Array.isArray(arr)) return null;
    return arr
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map(v => v.trim());
}

export function parseTaskArrayArg(raw: unknown): Array<Record<string, any>> | null {
    if (Array.isArray(raw)) {
        return raw as Array<Record<string, any>>;
    }
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed as Array<Record<string, any>>;
            }
        } catch {
            return null;
        }
    }
    return null;
}
