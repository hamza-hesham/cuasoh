import { describe, it, expect } from 'vitest';
import { computeSuggestedPrompts } from '../startupEnv.js';

describe('startupEnv', () => {
    describe('computeSuggestedPrompts', () => {
        it('includes unstaged diff and test prompts when dirty and ecosystem has test runner', () => {
            const prompts = computeSuggestedPrompts(3, 'Node.js / npm');
            expect(prompts).toEqual([
                'Review unstaged git diff (3 modified files)',
                'Run tests and fix failing test cases',
                'Explain the architecture of this project',
            ]);
        });

        it('uses singular "file" when unstagedCount is 1', () => {
            const prompts = computeSuggestedPrompts(1, null);
            expect(prompts[0]).toBe('Review unstaged git diff (1 modified file)');
            expect(prompts).toHaveLength(3);
        });

        it('falls back to architecture and code quality prompts when clean and no ecosystem', () => {
            const prompts = computeSuggestedPrompts(0, null);
            expect(prompts).toEqual([
                'Explain the architecture of this project',
                'Review code quality and suggest improvements',
            ]);
        });
    });
});
