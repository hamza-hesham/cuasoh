import { describe, it, expect } from 'vitest';
import { ThinkTagParser } from '../thinkTagParser.js';

describe('ThinkTagParser', () => {
    it('extracts thinking and content from a single chunk with <think> tag', () => {
        const parser = new ThinkTagParser();
        const result = parser.feed('<think>Analyzing the request...</think>The result is 42.');
        expect(result.thinking).toBe('Analyzing the request...');
        expect(result.content).toBe('The result is 42.');
    });

    it('handles <think> split across chunks', () => {
        const parser = new ThinkTagParser();
        expect(parser.feed('<th')).toEqual({});
        expect(parser.feed('ink>Step 1: calculate.')).toEqual({ thinking: 'Step 1: calculate.' });
        expect(parser.feed(' Step 2: verify.</')).toEqual({ thinking: ' Step 2: verify.' });
        expect(parser.feed('think>Done with steps.')).toEqual({ content: 'Done with steps.' });
    });

    it('handles normal stream without <think> tag', () => {
        const parser = new ThinkTagParser();
        const res1 = parser.feed('Hello world');
        expect(res1.content).toBe('Hello world');
        expect(res1.thinking).toBeUndefined();

        const res2 = parser.feed(', how are you?');
        expect(res2.content).toBe(', how are you?');
    });

    it('handles leading whitespace before <think> tag', () => {
        const parser = new ThinkTagParser();
        expect(parser.feed('   \n  <think>Thinking deeply')).toEqual({ thinking: 'Thinking deeply' });
        expect(parser.feed('</think>Answer')).toEqual({ content: 'Answer' });
    });

    it('flushes unclosed think buffer on stream end', () => {
        const parser = new ThinkTagParser();
        parser.feed('<think>Started thought but stream was cut off</');
        const flushed = parser.flush();
        expect(flushed.thinking).toBe('</');
    });

    it('flushes unclosed non-think buffer on stream end', () => {
        const parser = new ThinkTagParser();
        parser.feed('   ');
        const flushed = parser.flush();
        expect(flushed.content).toBe('   ');
    });
});
