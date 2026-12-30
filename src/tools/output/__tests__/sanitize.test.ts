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

    it('preserves CRLF line endings', () => {
        expect(sanitizeOutput('a\r\nb')).toBe('a\r\nb');
        expect(sanitizeOutput('a\r\n')).toBe('a\r\n');
    });

    it('collapses bare CR overwrites while preserving CRLF', () => {
        expect(sanitizeOutput('a\rb\r\nc')).toBe('b\r\nc');
        expect(sanitizeOutput('a\r\r\nb')).toBe('\r\nb');
    });

    it('removes a trailing bare CR at EOF', () => {
        expect(sanitizeOutput('a\r')).toBe('');
    });

    it('leaves multi-line strings without carriage returns unchanged', () => {
        const text = 'line one\nline two\nline three';
        expect(sanitizeOutput(text)).toBe(text);
    });

    it('handles a 1,000,000-char line without CR in linear time', () => {
        const longLine = 'a'.repeat(1_000_000);
        const started = performance.now();
        const cleaned = sanitizeOutput(longLine);
        const elapsed = performance.now() - started;

        expect(cleaned).toBe(longLine);
        expect(elapsed).toBeLessThan(500);
    });

    it('handles a 1,000,000-char CRLF line in linear time', () => {
        const line = 'a'.repeat(1_000_000) + '\r\n';
        const started = performance.now();
        const cleaned = sanitizeOutput(line);
        const elapsed = performance.now() - started;

        expect(cleaned).toBe(line);
        expect(elapsed).toBeLessThan(500);
    });

    it('strips charset selection sequences', () => {
        expect(sanitizeOutput('a\x1b(Ab\x1b)0c')).toBe('abc');
    });

    it('strips OSC sequences and leaves unclosed ones intact', () => {
        expect(sanitizeOutput('a\x1b]0;title\x07b')).toBe('ab');
        expect(sanitizeOutput('\x1b]unclosed\x1b[31mred\x1b[0m')).toBe('\x1b]unclosedred');
        expect(sanitizeOutput('a\x1b]closed\x07b\x1b]unclosed\x1b]still')).toBe(
            'ab\x1b]unclosed\x1b]still'
        );
    });

    it('does not rescan unclosed OSC sequences quadratically', () => {
        const input = '\x1b]'.repeat(500_000);
        const started = performance.now();
        const cleaned = sanitizeOutput(input);
        const elapsed = performance.now() - started;

        expect(cleaned).toBe(input);
        expect(elapsed).toBeLessThan(500);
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
