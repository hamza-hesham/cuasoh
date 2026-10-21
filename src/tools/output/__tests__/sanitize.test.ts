import { describe, it, expect } from 'vitest';
import { sanitizeOutput } from '../sanitize.js';

describe('sanitizeOutput', () => {
    it('fixes lone surrogates via toWellFormed', () => {
        // High surrogate without low surrogate
        const badString = 'foo\uD800bar';
        const cleaned = sanitizeOutput(badString);
        expect(cleaned).toBe('foo\uFFFDbar');
        expect(cleaned.toWellFormed()).toBe(cleaned);
    });

    it('strips ANSI color codes and cursor movement', () => {
        const colored = '\x1b[31mError:\x1b[0m \x1b[1mFailed\x1b[0m to compile';
        const cleaned = sanitizeOutput(colored);
        expect(cleaned).toBe('Error: Failed to compile');
    });

    it('collapses carriage return progress bar overwrites', () => {
        const progress = 'Downloading: 0%\rDownloading: 50%\rDownloading: 100%\nDone!';
        const cleaned = sanitizeOutput(progress);
        expect(cleaned).toBe('Downloading: 100%\nDone!');
    });

    it('deduplicates consecutive identical lines with repeat count', () => {
        const noisy = [
            'Normal line',
            'Repeating log error',
            'Repeating log error',
            'Repeating log error',
            'Repeating log error',
            'Next line',
        ].join('\n');

        const cleaned = sanitizeOutput(noisy);
        expect(cleaned).toContain('Normal line');
        expect(cleaned).toContain('Repeating log error');
        expect(cleaned).toContain('[… repeated 3×]');
        expect(cleaned).toContain('Next line');
    });

    it('does not deduplicate empty lines', () => {
        const text = 'Line 1\n\n\n\nLine 2';
        const cleaned = sanitizeOutput(text);
        expect(cleaned).toBe(text);
    });
});
