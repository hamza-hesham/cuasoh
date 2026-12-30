/**
 * Strip ANSI escape sequences (CSI, OSC, and charset selection) in a single
 * linear pass. Regex-based OSC matching (`\x1b\][^\x07]*\x07`) backtracks
 * quadratically on many unclosed `\x1b]` sequences.
 */
function stripAnsi(text: string): string {
    if (!text.includes('\x1b')) return text;

    let result = '';
    let i = 0;
    let noBel = false;

    while (i < text.length) {
        const esc = text.indexOf('\x1b', i);
        if (esc === -1) {
            result += text.slice(i);
            break;
        }
        result += text.slice(i, esc);
        i = esc;

        const next = text[i + 1];
        if (next === '[') {
            let j = i + 2;
            while (j < text.length) {
                const code = text.charCodeAt(j);
                if ((code >= 48 && code <= 57) || code === 59) {
                    j++;
                } else {
                    break;
                }
            }
            const code = text.charCodeAt(j);
            if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
                i = j + 1;
                continue;
            }
        } else if (next === ']') {
            if (!noBel) {
                const bel = text.indexOf('\x07', i + 2);
                if (bel !== -1) {
                    i = bel + 1;
                    continue;
                }
                // No BEL exists anywhere after this point, so later OSC starts
                // cannot terminate either. Avoid rescanning to EOF per sequence.
                noBel = true;
            }
        } else if (next === '(' || next === ')') {
            const third = text[i + 2];
            if (third === 'A' || third === 'B' || third === '0' || third === '1' || third === '2') {
                i += 3;
                continue;
            }
        }

        // Not a recognized escape sequence; keep the ESC and continue scanning.
        result += '\x1b';
        i++;
    }

    return result;
}

/**
 * Collapse carriage-return progress overwrites to the final state of each line
 * while preserving CRLF (`\r\n`) line endings. Linear in the input length.
 */
function collapseCarriageReturns(text: string): string {
    if (!text.includes('\r')) return text;

    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line.includes('\r')) continue;

        // Preserve trailing \r when followed by \n (CRLF); collapse bare \r overwrites
        const isCrlf = i < lines.length - 1 && line.endsWith('\r');
        const body = isCrlf ? line.slice(0, -1) : line;
        const lastCr = body.lastIndexOf('\r');
        if (lastCr >= 0) {
            lines[i] = body.slice(lastCr + 1) + (isCrlf ? '\r' : '');
        }
    }
    return lines.join('\n');
}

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
    text = stripAnsi(text);

    // 3. Collapse CR overwrites (progress bars: `\rDownloading 50%\rDownloading 100%` → `Downloading 100%`)
    text = collapseCarriageReturns(text);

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
