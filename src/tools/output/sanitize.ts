/** ANSI escape sequence pattern (CSI sequences, OSC, etc.) */
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][AB012]|\x1b\[[\d;]*m/g;

/** Carriage-return progress overwrite: keep only the final state of each CR-delimited line */
const CR_OVERWRITE_RE = /[^\n]*\r(?!\n)/g;

/**
 * Sanitize raw tool output before truncation.
 *
 * 1. toWellFormed() — replace lone surrogates with U+FFFD (Node 20+).
 * 2. Strip ANSI escape sequences (color, cursor movement).
 * 3. Collapse \r progress-bar rewrites to their final state.
 * 4. Dedupe consecutive identical lines ("… repeated N×").
 */
export function sanitizeOutput(raw: string): string {
    // 1. Fix lone surrogates
    let text = raw.toWellFormed();

    // 2. Strip ANSI
    text = text.replace(ANSI_RE, '');

    // 3. Collapse CR overwrites (progress bars: `\rDownloading 50%\rDownloading 100%` → `Downloading 100%`)
    text = text.replace(CR_OVERWRITE_RE, '');

    // 4. Dedupe consecutive identical lines
    text = dedupeConsecutiveLines(text);

    return text;
}

function dedupeConsecutiveLines(text: string): string {
    const lines = text.split('\n');
    const result: string[] = [];
    let lastLine = '';
    let repeatCount = 0;

    for (const line of lines) {
        if (line === lastLine && line.trim().length > 0) {
            repeatCount++;
        } else {
            if (repeatCount > 0) {
                result.push(`  [… repeated ${repeatCount}×]`);
            }
            result.push(line);
            lastLine = line;
            repeatCount = 0;
        }
    }
    if (repeatCount > 0) {
        result.push(`  [… repeated ${repeatCount}×]`);
    }

    return result.join('\n');
}
