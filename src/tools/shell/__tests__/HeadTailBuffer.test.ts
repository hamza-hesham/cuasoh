import { describe, it, expect } from 'vitest';
import { HeadTailBuffer, NOTIFY_THROTTLE_MS } from '../ShellTaskManager.js';
import { performance } from 'perf_hooks';

describe('HeadTailBuffer - Streaming Limiter & Unicode Integrity', () => {
    it('preserves complete output when within budget', () => {
        const buffer = new HeadTailBuffer(1000);
        buffer.append('Hello ');
        buffer.append('World!');
        expect(buffer.toString()).toBe('Hello World!');
        expect(buffer.totalBytes).toBe(12);
    });

    it('truncates middle output and emits exact omission notice when exceeding budget', () => {
        const buffer = new HeadTailBuffer(100, 0.25); // head: 25 bytes, tail: 75 bytes
        buffer.append('HEAD_START_1234567890_END'); // 25 bytes
        buffer.append('MIDDLE_DISCARDED_CHUNK_SHOULD_NOT_APPEAR_IN_FINAL_OUTPUT'); // 55 bytes
        buffer.append('TAIL_START_1234567890_1234567890_1234567890_END'); // 48 bytes

        const result = buffer.toString();
        expect(result).toContain('HEAD_START');
        expect(result).toContain('bytes omitted from middle');
        expect(result).toContain('TAIL_START');
        expect(result).not.toContain('MIDDLE_DISCARDED_CHUNK');

        // Check format of omitted notice
        const match = result.match(/\[… (\d+) bytes omitted from middle …\]/);
        expect(match).not.toBeNull();
        const omitted = parseInt(match![1], 10);
        expect(omitted).toBeGreaterThan(0);
        expect(buffer.totalBytes).toBe(25 + 55 + 48);
    });

    it('handles multi-byte UTF-8 and surrogate pairs without corruption', () => {
        // 4-byte emojis
        const buffer = new HeadTailBuffer(50, 0.5); // head: 25 bytes, tail: 25 bytes
        const emojis = '🎉🚀🔥✨🌟🎈🎉🚀🔥✨🌟🎈'; // 12 emojis * 4 bytes = 48 bytes
        buffer.append(emojis);
        buffer.append(emojis);

        const result = buffer.toString();
        expect(result.isWellFormed()).toBe(true);
        expect(result).not.toContain('\uFFFD');
        expect(result).toContain('bytes omitted from middle');
    });

    it('handles single chunk larger than total budget without crashing or memory explosion', () => {
        const buffer = new HeadTailBuffer(1000, 0.25);
        const hugeChunk = 'A'.repeat(50000);
        buffer.append(hugeChunk);

        const result = buffer.toString();
        expect(result.length).toBeLessThanOrEqual(1200);
        expect(buffer.totalBytes).toBe(50000);
        expect(result).toContain('bytes omitted from middle');
    });

    it('CRIT-03 regression test: 50,000 streaming chunks append in under 200ms', () => {
        const buffer = new HeadTailBuffer(1024 * 1024); // 1 MB
        const chunk = 'Line with log output data 123\n'; // 30 bytes
        const numChunks = 50000;

        const start = performance.now();
        for (let i = 0; i < numChunks; i++) {
            buffer.append(chunk);
        }
        const duration = performance.now() - start;

        expect(buffer.totalBytes).toBe(numChunks * 30);
        // CRIT-03 originally took 9,600ms - 11,000ms. Our optimized buffer finishes in < 50ms.
        expect(duration).toBeLessThan(200);

        const result = buffer.toString();
        expect(result).toContain('bytes omitted from middle');
        expect(result.length).toBeLessThan(1024 * 1024 + 200);
    });

    it('does not prematurely truncate tail when head budget has unused bytes and total input is within budget', () => {
        const buffer = new HeadTailBuffer(20, 0.25); // head: 5 bytes, tail: 15 bytes
        buffer.append('abc'); // 3 bytes (headRemaining = 2)
        buffer.append('🎉defghijklmnop'); // 4-byte emoji + 13 ASCII = 17 bytes. Total = 20 bytes (within budget)

        const result = buffer.toString();
        expect(result).toBe('abc🎉defghijklmnop');
        expect(buffer.totalBytes).toBe(20);
        expect(result).not.toContain('bytes omitted');
    });

    it('preserves head, omission notice, and tail when appending timeout/error to saturated buffer', () => {
        const buffer = new HeadTailBuffer(100, 0.25); // head: 25 bytes, tail: 75 bytes
        buffer.append('HEAD_PREFIX_1234567890_AB'); // 25 bytes
        buffer.append('DISCARDED_CHUNK_IN_MIDDLE_0123456789'); // 36 bytes
        buffer.append('TAIL_SUFFIX_1234567890_1234567890_END'); // 37 bytes

        // Append a timeout message directly as done in appendOutput
        buffer.append('\nCommand timed out after 5000ms.');

        const result = buffer.toString();
        expect(result.startsWith('HEAD_PREFIX')).toBe(true);
        expect(result).toContain('bytes omitted from middle');
        expect(result.endsWith('Command timed out after 5000ms.')).toBe(true);
        expect(result).not.toContain('[...truncated...]');
        expect(result.isWellFormed()).toBe(true);
    });

    it('exports NOTIFY_THROTTLE_MS as 200ms', () => {
        expect(NOTIFY_THROTTLE_MS).toBe(200);
    });
});
