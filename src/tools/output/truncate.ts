import type { OutputPolicy } from '../types.js';

export interface TruncateResult {
    /** The (possibly truncated) text. */
    text: string;
    /** Whether truncation occurred. */
    truncated: boolean;
    /** Original character count. */
    originalLength: number;
}

/**
 * Truncates text according to the given policy.
 *
 * - Cuts at line boundaries (never mid-line, never mid-surrogate).
 * - For 'head-tail', keeps 25% head + 75% tail (tail-heavy because
 *   build failures, test summaries and exit codes live at the end).
 */
export function truncate(text: string, policy: OutputPolicy, spillPath?: string): TruncateResult {
    const originalLength = text.length;
    if (originalLength <= policy.maxChars) {
        return { text, truncated: false, originalLength };
    }

    const hint = policy.hint.replace('{spillPath}', spillPath ?? '(not saved)');
    const noteTemplate = (n: number) =>
        `\n\n[… ${n.toLocaleString()} chars omitted. ${hint}]\n`;

    // Reserve space for the notice itself
    const budget = Math.max(policy.maxChars - noteTemplate(originalLength).length, 0);
    const note = noteTemplate(originalLength - budget);

    let result: string;
    switch (policy.strategy) {
        case 'head':
            result = cutAtLine(text, 0, budget) + note;
            break;
        case 'tail':
            result = note + cutAtLineFromEnd(text, budget);
            break;
        case 'head-tail': {
            const headBudget = Math.floor(budget * 0.25);
            const tailBudget = budget - headBudget;
            result = cutAtLine(text, 0, headBudget) + note + cutAtLineFromEnd(text, tailBudget);
            break;
        }
    }

    return { text: result.toWellFormed(), truncated: true, originalLength };
}

/**
 * Cuts text from offset, up to `budget` chars, snapping to line boundaries.
 * Bounded by budget (plus small snap allowance). Never scans unbounded across long lines.
 */
function cutAtLine(text: string, offset: number, budget: number): string {
    if (budget <= 0) return '';
    const end = Math.min(offset + budget, text.length);
    const slice = text.slice(offset, end);
    if (end < text.length) {
        const lastNl = slice.lastIndexOf('\n');
        if (lastNl >= 0) {
            return slice.slice(0, lastNl + 1).replace(/^[\uDC00-\uDFFF]/, '');
        }
        // Only snap forward if the next newline is within 10% of budget or 100 chars (min 20 chars)
        const MAX_SNAP_AHEAD = Math.max(20, Math.min(100, Math.floor(budget * 0.1)));
        const nextNl = text.indexOf('\n', end);
        if (nextNl >= 0 && (nextNl - end) <= MAX_SNAP_AHEAD) {
            return text.slice(offset, nextNl + 1).replace(/^[\uDC00-\uDFFF]/, '');
        }
    }
    // Safeguard surrogate boundary at cut point
    return slice.replace(/^[\uDC00-\uDFFF]/, '').replace(/[\uD800-\uDBFF]$/, '');
}

/** Cuts `budget` chars from the end, snapping to line boundaries. */
function cutAtLineFromEnd(text: string, budget: number): string {
    if (budget <= 0) return '';
    const start = Math.max(text.length - budget, 0);
    const slice = text.slice(start);
    if (start > 0) {
        const firstNl = slice.indexOf('\n');
        if (firstNl >= 0 && firstNl < slice.length - 1) {
            return slice.slice(firstNl + 1).replace(/[\uD800-\uDBFF]$/, '');
        }
        // Only snap backward if previous newline is within 10% of budget or 100 chars (min 20 chars)
        const MAX_SNAP_BEHIND = Math.max(20, Math.min(100, Math.floor(budget * 0.1)));
        const prevNl = text.lastIndexOf('\n', start - 1);
        if (prevNl >= 0 && (start - prevNl) <= MAX_SNAP_BEHIND) {
            return text.slice(prevNl + 1);
        }
    }
    // Safeguard surrogate boundary at start point
    return slice.replace(/^[\uDC00-\uDFFF]/, '').replace(/[\uD800-\uDBFF]$/, '');
}
