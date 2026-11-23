import { describe, it, expect, vi, beforeEach } from 'vitest';

let capturedInputHandler: ((input: string, key: any) => void) | null = null;

vi.mock('ink', () => ({
    useInput: (handler: (input: string, key: any) => void) => {
        capturedInputHandler = handler;
    },
    Text: ({ children }: any) => children,
}));

// Simple hook harness to allow calling TextInput as a pure function in Node
const refStore = new Map<number, { current: any }>();
let refIndex = 0;

vi.mock('react', async () => {
    const actual = await vi.importActual<any>('react');
    return {
        ...actual,
        useRef: (initialValue: any) => {
            const idx = refIndex++;
            if (!refStore.has(idx)) {
                refStore.set(idx, { current: initialValue });
            }
            return refStore.get(idx)!;
        },
        useState: (initial: any) => [initial, () => {}],
    };
});

import TextInput from '../TextInput.js';

describe('TextInput paste tokenization and long message handling', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        capturedInputHandler = null;
        refStore.clear();
        refIndex = 0;
    });

    function mountTextInput(props: {
        value: string;
        onChange: (v: string) => void;
        onSubmit?: (v: string) => void;
        tokenizePaste?: boolean;
    }) {
        refIndex = 0;
        TextInput(props);
        return capturedInputHandler!;
    }

    it('handles normal typing of single characters', () => {
        const onChange = vi.fn();
        const handler = mountTextInput({ value: '', onChange, tokenizePaste: true });

        handler('h', {});
        expect(onChange).toHaveBeenCalledWith('h');
    });

    it('tokenizes multi-line pastes into [Pasted Text #1]', () => {
        const onChange = vi.fn();
        const handler = mountTextInput({ value: '', onChange, tokenizePaste: true });

        handler('line 1\nline 2', {});
        expect(onChange).toHaveBeenCalledWith('[Pasted Text #1]');
    });

    it('tokenizes long single-line pastes (> 80 chars) into [Pasted Text #1]', () => {
        const onChange = vi.fn();
        const handler = mountTextInput({ value: '', onChange, tokenizePaste: true });

        const longText = 'a'.repeat(100);
        handler(longText, {});
        expect(onChange).toHaveBeenCalledWith('[Pasted Text #1]');
    });

    it('does not tokenize short single-line pastes (<= 80 chars)', () => {
        const onChange = vi.fn();
        const handler = mountTextInput({ value: '', onChange, tokenizePaste: true });

        const shortText = 'fix login button';
        handler(shortText, {});
        expect(onChange).toHaveBeenCalledWith('fix login button');
    });

    it('concatenates multi-chunk pastes without duplicating or slicing content', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: true });

        // Simulating 3 chunks arriving from terminal
        handler('first chunk of code\n', {});
        handler('second chunk of code\n', {});
        handler('third chunk of code\n', {});

        // UI shows token
        expect(onChange).toHaveBeenCalledWith('[Pasted Text #1]');

        // Submit via Enter
        handler('\r', { return: true });

        expect(onSubmit).toHaveBeenCalledWith(
            'first chunk of code\nsecond chunk of code\nthird chunk of code\n'
        );
    });

    it('does not corrupt special characters ($1, $PATH, $&, $\') upon expansion', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: true });

        const codeWithDollars = 'const regex = /(\\w+)/;\nconst replace = "$1 and $& and $` and $PATH";';
        handler(codeWithDollars, {});

        // Submit
        handler('\r', { return: true });

        expect(onSubmit).toHaveBeenCalledWith(codeWithDollars);
    });

    it('normalizes carriage returns (\\r\\n and \\r) to \\n', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: true });

        handler('line 1\r\nline 2\rline 3', {});
        handler('\r', { return: true });

        expect(onSubmit).toHaveBeenCalledWith('line 1\nline 2\nline 3');
    });

    it('filters bracketed paste escape sequences', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: true });

        handler('\x1b[200~', {});
        expect(onChange).not.toHaveBeenCalled();

        handler('\x1b[201~', {});
        expect(onChange).not.toHaveBeenCalled();
    });

    it('atomically deletes [Pasted Text #1] when backspace is pressed', () => {
        const onChange = vi.fn();
        const handler = mountTextInput({ value: '', onChange, tokenizePaste: true });

        handler('some long text\nwith newlines', {});
        expect(onChange).toHaveBeenCalledWith('[Pasted Text #1]');

        // Backspace right after the token
        handler('', { backspace: true });
        expect(onChange).toHaveBeenCalledWith('');
    });

    it('allows typing text around paste tokens and expands correctly', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: true });

        // User types prefix
        handler('prefix: ', {});
        expect(onChange).toHaveBeenCalledWith('prefix: ');

        // User pastes multi-line code
        handler('function test() {\n  return true;\n}', {});
        expect(onChange).toHaveBeenCalledWith('prefix: [Pasted Text #1]');

        // Advance time past continuation window (300ms)
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 400);

        // User types suffix
        handler(' and suffix', {});
        expect(onChange).toHaveBeenCalledWith('prefix: [Pasted Text #1] and suffix');

        // Submit
        handler('\r', { return: true });
        expect(onSubmit).toHaveBeenCalledWith('prefix: function test() {\n  return true;\n} and suffix');

        vi.restoreAllMocks();
    });

    it('filters terminal focus reporting sequences ([O, [I, [O[I, ESC[O, ESC[I)', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        const handler = mountTextInput({ value: '', onChange, onSubmit, tokenizePaste: false });

        handler('[O', {});
        handler('[I', {});
        handler('[O[I', {});
        handler('\x1b[O', {});
        handler('\x1b[I', {});
        expect(onChange).not.toHaveBeenCalled();

        handler('groq', {});
        handler('[O', {});
        handler('[I', {});
        handler('\r', { return: true });
        expect(onSubmit).toHaveBeenCalledWith('groq');
    });

    it('supports uncontrolled mode with onSubmit', () => {
        const onChange = vi.fn();
        const onSubmit = vi.fn();
        refIndex = 0;
        TextInput({ onChange, onSubmit, mask: '*' });
        const handler = capturedInputHandler!;

        handler('sk-secret', {});
        handler('[I', {});
        expect(onChange).toHaveBeenCalledWith('sk-secret');

        handler('\r', { return: true });
        expect(onSubmit).toHaveBeenCalledWith('sk-secret');
    });
});
