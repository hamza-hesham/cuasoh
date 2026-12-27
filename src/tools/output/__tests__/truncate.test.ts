import { describe, it, expect } from 'vitest';
import { truncate } from '../truncate.js';
import type { OutputPolicy } from '../../types.js';

describe('truncate', () => {
    it('returns original text when within limit', () => {
        const policy: OutputPolicy = {
            maxChars: 100,
            strategy: 'head',
            hint: 'Use a range.',
        };
        const res = truncate('Hello world', policy);
        expect(res.truncated).toBe(false);
        expect(res.text).toBe('Hello world');
        expect(res.originalLength).toBe(11);
    });

    it('truncates head strategy correctly and snaps to newline', () => {
        const policy: OutputPolicy = {
            maxChars: 50,
            strategy: 'head',
            hint: 'Use a range.',
        };
        const text = 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8';
        const res = truncate(text, policy);
        expect(res.truncated).toBe(true);
        expect(res.text).toContain('Line 1');
        expect(res.text).toContain('chars omitted. Use a range.');
        expect(res.text.length).toBeLessThanOrEqual(50 + 40); // Within reasonable budget including notice
    });

    it('truncates tail strategy correctly', () => {
        const policy: OutputPolicy = {
            maxChars: 60,
            strategy: 'tail',
            hint: 'Check prior logs.',
        };
        const text = 'First line\nSecond line\nThird line\nFourth line\nFifth line\nEnd of output';
        const res = truncate(text, policy);
        expect(res.truncated).toBe(true);
        expect(res.text).toContain('End of output');
        expect(res.text).toContain('Check prior logs.');
    });

    it('truncates head-tail strategy preserving both ends (25/75)', () => {
        const policy: OutputPolicy = {
            maxChars: 120,
            strategy: 'head-tail',
            hint: 'Saved at {spillPath}.',
        };
        const lines = Array.from({ length: 40 }, (_, i) => `Step ${i + 1}: doing work`).join('\n');
        const res = truncate(lines, policy, '/path/to/spill.txt');
        expect(res.truncated).toBe(true);
        expect(res.text).toContain('Step 1: doing work'); // head
        expect(res.text).toContain('Step 40: doing work'); // tail
        expect(res.text).toContain('Saved at /path/to/spill.txt.');
    });

    it('substitutes default when spillPath is not provided', () => {
        const policy: OutputPolicy = {
            maxChars: 40,
            strategy: 'head',
            hint: 'Check {spillPath}',
        };
        const res = truncate('A very long text that exceeds the max characters threshold definitely', policy);
        expect(res.text).toContain('Check (not saved)');
    });

    describe('CRIT-02: long lines and boundary snapping safety', () => {
        it('does not bypass budget on a 100,000 char line (head strategy)', () => {
            const policy: OutputPolicy = {
                maxChars: 1_000,
                strategy: 'head',
                hint: 'See full output.',
            };
            const longLineText = 'a'.repeat(100_000) + '\n';
            const res = truncate(longLineText, policy);
            expect(res.truncated).toBe(true);
            expect(res.originalLength).toBe(100_001);
            // Budget should be strictly respected near 1,000 chars, NOT 100,000+ chars!
            expect(res.text.length).toBeLessThanOrEqual(1_100);
            expect(res.text).toContain('chars omitted.');
        });

        it('does not bypass budget on a 100,000 char line (tail strategy)', () => {
            const policy: OutputPolicy = {
                maxChars: 1_000,
                strategy: 'tail',
                hint: 'See full output.',
            };
            const longLineText = 'a'.repeat(100_000) + '\n';
            const res = truncate(longLineText, policy);
            expect(res.truncated).toBe(true);
            expect(res.originalLength).toBe(100_001);
            expect(res.text.length).toBeLessThanOrEqual(1_100);
            expect(res.text).toContain('chars omitted.');
        });

        it('does not bypass budget on a 100,000 char line (head-tail strategy)', () => {
            const policy: OutputPolicy = {
                maxChars: 2_000,
                strategy: 'head-tail',
                hint: 'Saved at {spillPath}.',
            };
            const longLineText = 'a'.repeat(100_000) + '\n';
            const res = truncate(longLineText, policy);
            expect(res.truncated).toBe(true);
            expect(res.originalLength).toBe(100_001);
            expect(res.text.length).toBeLessThanOrEqual(2_100);
            expect(res.text).toContain('chars omitted.');
        });

        it('handles 5MB single-line minified bundle without exhausting memory or exceeding budget', () => {
            const policy: OutputPolicy = {
                maxChars: 2_000,
                strategy: 'head-tail',
                hint: 'Bundle saved.',
            };
            const bundleText = 'x'.repeat(5_000_000);
            const res = truncate(bundleText, policy);
            expect(res.truncated).toBe(true);
            expect(res.originalLength).toBe(5_000_000);
            expect(res.text.length).toBeLessThanOrEqual(2_100);
            expect(res.text).toContain('chars omitted.');
        });

        it('safely handles surrogate pairs and never produces broken surrogates', () => {
            const policy: OutputPolicy = {
                maxChars: 70,
                strategy: 'head',
                hint: 'Check full.',
            };
            // 4-byte emoji (surrogate pairs) repeated
            const textWithSurrogates = '🎉'.repeat(500);
            const res = truncate(textWithSurrogates, policy);
            expect(res.truncated).toBe(true);
            // Verify well-formed UTF-16
            expect(res.text.toWellFormed()).toBe(res.text);
            expect(res.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
            expect(res.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        });

        it('preserves long line content after a short header instead of snapping back to header-only', () => {
            const policy: OutputPolicy = {
                maxChars: 500,
                strategy: 'head',
                hint: 'Use startLine/endLine.',
            };
            const header = 'file: /app/min.js | lines: 1-1 of 1\n';
            const body = '1: ' + 'x'.repeat(10_000);
            const res = truncate(header + body, policy);
            expect(res.truncated).toBe(true);
            expect(res.text.startsWith(header + '1: xxxxxx')).toBe(true);
            expect(res.text.length).toBeGreaterThan(400);
            expect(res.text.length).toBeLessThanOrEqual(520);
        });
    });
});
