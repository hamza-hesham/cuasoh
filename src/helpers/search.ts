/**
 * Shared search helpers for the provider/model list views.
 *
 * Matching is case-insensitive and substring based, so "gpt" finds
 * "GPT-4o-mini" and "o3" finds "o3-mini".
 */

/** Normalizes a raw query for comparison. */
export function normalizeQuery(query: string): string {
    return query.trim().toLowerCase();
}

function termsMatchNormalized(normalizedQuery: string, terms: readonly (string | undefined)[]): boolean {
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return tokens.every((token) =>
        terms.some((term) => typeof term === 'string' && term.toLowerCase().includes(token)),
    );
}

/**
 * Returns true when the normalized query matches any of the given terms.
 * An empty query matches everything.
 */
export function matchesSearch(query: string, terms: readonly (string | undefined)[]): boolean {
    const normalized = normalizeQuery(query);
    if (!normalized) return true;
    return termsMatchNormalized(normalized, terms);
}

/**
 * Filters items whose searchable terms match the query.
 * An empty query returns every item.
 */
export function filterBySearch<T>(
    items: readonly T[],
    query: string,
    getTerms: (item: T) => readonly (string | undefined)[],
): T[] {
    const normalized = normalizeQuery(query);
    if (!normalized) return [...items];
    return items.filter((item) => termsMatchNormalized(normalized, getTerms(item)));
}
