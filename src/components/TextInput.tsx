import React, { useRef, useState } from 'react';
import { Text, useInput } from 'ink';
import chalk from 'chalk';

interface TextInputProps {
    value?: string;
    defaultValue?: string;
    onChange?: (value: string) => void;
    onSubmit?: (value: string) => void;
    placeholder?: string;
    focus?: boolean;
    showCursor?: boolean;
    tokenizePaste?: boolean;
    mask?: string;
}

function findPrevWordBoundary(text: string, cursor: number): number {
    let pos = cursor;
    // Skip whitespace going left
    while (pos > 0 && /\s/.test(text[pos - 1]!)) pos--;
    // Skip word chars going left
    while (pos > 0 && !/\s/.test(text[pos - 1]!)) pos--;
    return pos;
}

function findNextWordBoundary(text: string, cursor: number): number {
    let pos = cursor;
    // Skip word chars going right
    while (pos < text.length && !/\s/.test(text[pos]!)) pos++;
    // Skip whitespace going right
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
    return pos;
}

/**
 * When the parent rewrites the value (e.g. swaps pasted text for a token),
 * find the single changed region via common prefix/suffix and move the cursor:
 *  - before the region: unchanged
 *  - inside or at the end of the region: end of the replacement
 *  - after the region: shifted by the length difference
 */
function remapCursor(oldText: string, newText: string, cursor: number): number {
    const maxCommon = Math.min(oldText.length, newText.length);
    let prefix = 0;
    while (prefix < maxCommon && oldText[prefix] === newText[prefix]) prefix++;
    let suffix = 0;
    while (
        suffix < maxCommon - prefix &&
        oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
    ) suffix++;

    const oldRegionEnd = oldText.length - suffix;
    const newRegionEnd = newText.length - suffix;

    let result = cursor;
    if (cursor >= oldRegionEnd) result = cursor + (newText.length - oldText.length);
    else if (cursor > prefix) result = newRegionEnd;
    return Math.max(0, Math.min(newText.length, result));
}

export function isTerminalControlInput(input: string): boolean {
    if (!input) return false;
    // Terminal focus reports (ESC[I / ESC[O, or [I / [O after Ink strips ESC)
    if (/^(?:\x1b?\[[IO])+$/.test(input)) return true;
    // Bracketed paste markers (ESC[200~ / ESC[201~)
    if (/^(?:\x1b?\[20[01]~)+$/.test(input)) return true;
    return false;
}

/** Strips embedded terminal focus reporting and bracketed paste control sequences. */
export function stripTerminalEscapes(input: string): string {
    return input.replace(/\x1b\[[IO]|\x1b?\[20[01]~/g, '');
}

export default function TextInput({
    value,
    defaultValue = '',
    onChange,
    onSubmit,
    placeholder = '',
    focus = true,
    showCursor = true,
    tokenizePaste = false,
    mask,
}: TextInputProps) {
    const isControlled = value !== undefined;
    const initialValue = isControlled ? value : defaultValue;

    // Refs are the source of truth for keystroke handling.
    // Updated synchronously so rapid keystrokes always see the latest state,
    // unlike props/useState which lag behind due to React batching.
    const valueRef = useRef(initialValue);
    const cursorRef = useRef(initialValue.length);

    // Paste tokens storage and continuation tracking
    const pastedTextsRef = useRef<{ id: number; token: string; content: string }[]>([]);
    const activePasteRef = useRef<{ id: number; lastTime: number } | null>(null);
    const nextPasteIdRef = useRef<number>(1);

    // Only used to trigger re-renders for visual updates
    const [, setTick] = useState(0);

    // Sync from prop when the parent overrides the value externally
    // (e.g. replacing pasted text with a token, or clearing on submit).
    // This runs during render, before any useInput callbacks can fire.
    if (isControlled && valueRef.current !== value) {
        if (value === '') {
            pastedTextsRef.current = [];
            activePasteRef.current = null;
        } else if (pastedTextsRef.current.length > 0) {
            // Keep only tokens that still exist in the new value
            pastedTextsRef.current = pastedTextsRef.current.filter(pt => value.includes(pt.token));
        }
        cursorRef.current = remapCursor(valueRef.current, value, cursorRef.current);
        valueRef.current = value;
    }

    useInput((input, key) => {
        // Filter out non-text keys, but allow:
        //   - Ctrl+Arrow, Meta+Arrow for word navigation
        //   - Shift+Enter, Alt+Enter, Ctrl+Enter, Ctrl+J for newline insertion
        //   - Plain Enter for submit
        //   - Ctrl+Backspace, Ctrl+W, Meta+Backspace for backward word deletion
        //   - Ctrl+Delete, Meta+Delete for forward word deletion
        if (isTerminalControlInput(input)) return;
        if (input === '\u000f' || (key.ctrl && input === 'o')) return;
        if (key.upArrow || key.downArrow) return;
        if (key.tab || (key.shift && key.tab)) return;
        if (key.escape) return;
        if (key.meta && !key.return && !key.backspace && !key.delete && !key.leftArrow && !key.rightArrow) return;
        if (
            key.ctrl &&
            !key.return &&
            !key.leftArrow &&
            !key.rightArrow &&
            !key.backspace &&
            !key.delete &&
            input !== 'j' &&
            input !== '\n' &&
            input !== 'w' &&
            input !== '\x17'
        ) {
            return;
        }

        const current = valueRef.current;
        const cursor = cursorRef.current;
        let next = current;
        let nextCursor = cursor;

        const findTokenAt = (pos: number) => {
            if (!tokenizePaste || pastedTextsRef.current.length === 0) return null;
            for (const pt of pastedTextsRef.current) {
                const start = current.indexOf(pt.token);
                if (start !== -1) {
                    const end = start + pt.token.length;
                    if (pos >= start && pos <= end) {
                        return { pt, start, end };
                    }
                }
            }
            return null;
        };

        const isBackspace = key.backspace || key.delete;

        const isWordDeleteBackward =
            ((key.ctrl || key.meta) && isBackspace) ||
            (key.ctrl && (input === 'w' || input === '\x17')) ||
            input === '\x17';

        const isWordDeleteForward = false;

        const isNewline =
            (key.return && (key.shift || key.meta || key.ctrl)) ||
            (key.ctrl && (input === 'j' || input === '\n')) ||
            (!key.return && (input === '\n' || input === '\r\n'));

        // Fallback for terminals that can't report Shift+Enter:
        // a trailing backslash followed by Enter inserts a newline.
        const isBackslashNewline =
            key.return && !isNewline && cursor > 0 && current[cursor - 1] === '\\';

        if (key.return && !isNewline && !isBackslashNewline) {
            activePasteRef.current = null;
            let finalValue = valueRef.current;
            if (tokenizePaste && pastedTextsRef.current.length > 0) {
                for (const pt of pastedTextsRef.current) {
                    finalValue = finalValue.replaceAll(pt.token, () => pt.content);
                }
            }
            pastedTextsRef.current = [];
            onSubmit?.(finalValue);
            return;
        }

        if (isBackslashNewline) {
            activePasteRef.current = null;
            next = current.slice(0, cursor - 1) + '\n' + current.slice(cursor);
            nextCursor = cursor;
        } else if (isNewline) {
            activePasteRef.current = null;
            next = current.slice(0, cursor) + '\n' + current.slice(cursor);
            nextCursor = cursor + 1;
        } else if (isWordDeleteBackward) {
            activePasteRef.current = null;
            const tokenMatch = findTokenAt(cursor);
            if (tokenMatch && cursor > tokenMatch.start) {
                next = current.slice(0, tokenMatch.start) + current.slice(tokenMatch.end);
                nextCursor = tokenMatch.start;
                pastedTextsRef.current = pastedTextsRef.current.filter(p => p.id !== tokenMatch.pt.id);
            } else if (cursor > 0) {
                const prevBoundary = findPrevWordBoundary(current, cursor);
                next = current.slice(0, prevBoundary) + current.slice(cursor);
                nextCursor = prevBoundary;
            }
        } else if (isWordDeleteForward) {
            activePasteRef.current = null;
            if (cursor < current.length) {
                const nextBoundary = findNextWordBoundary(current, cursor);
                next = current.slice(0, cursor) + current.slice(nextBoundary);
                nextCursor = cursor;
            }
        } else if (key.leftArrow) {
            activePasteRef.current = null;
            const tokenMatch = findTokenAt(cursor);
            if (tokenMatch && cursor === tokenMatch.end && !key.ctrl && !key.meta) {
                nextCursor = tokenMatch.start;
            } else if (key.ctrl || key.meta) {
                nextCursor = findPrevWordBoundary(current, cursor);
            } else {
                nextCursor = Math.max(0, cursor - 1);
            }
        } else if (key.rightArrow) {
            activePasteRef.current = null;
            const tokenMatch = findTokenAt(cursor);
            if (tokenMatch && cursor === tokenMatch.start && !key.ctrl && !key.meta) {
                nextCursor = tokenMatch.end;
            } else if (key.ctrl || key.meta) {
                nextCursor = findNextWordBoundary(current, cursor);
            } else {
                nextCursor = Math.min(current.length, cursor + 1);
            }
        } else if (isBackspace) {
            activePasteRef.current = null;
            const tokenMatch = findTokenAt(cursor);
            if (tokenMatch && cursor > tokenMatch.start) {
                next = current.slice(0, tokenMatch.start) + current.slice(tokenMatch.end);
                nextCursor = tokenMatch.start;
                pastedTextsRef.current = pastedTextsRef.current.filter(p => p.id !== tokenMatch.pt.id);
            } else if (cursor > 0) {
                next = current.slice(0, cursor - 1) + current.slice(cursor);
                nextCursor = cursor - 1;
            }
        } else {
            if (!input) return;

            // Strip terminal focus reporting and bracketed paste control codes if embedded
            const cleanedInput = stripTerminalEscapes(input);
            if (!cleanedInput) return;

            // Normalize newlines (\r\n and \r to \n)
            const normalizedInput = cleanedInput.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

            if (tokenizePaste) {
                // Check if this input is a fast continuation chunk of an existing paste
                const isContinuation = activePasteRef.current && (Date.now() - activePasteRef.current.lastTime < 300);
                const activePaste = isContinuation
                    ? pastedTextsRef.current.find(p => p.id === activePasteRef.current?.id)
                    : null;

                if (activePaste) {
                    activePaste.content += normalizedInput;
                    activePasteRef.current = { id: activePaste.id, lastTime: Date.now() };
                    setTick(n => n + 1);
                    return;
                }

                // Check if this input should initiate a new paste token
                const isNewPaste = normalizedInput.includes('\n') || normalizedInput.length > 80;
                if (isNewPaste) {
                    const tokenId = nextPasteIdRef.current++;
                    const token = `[Pasted Text #${tokenId}]`;
                    pastedTextsRef.current.push({ id: tokenId, token, content: normalizedInput });
                    activePasteRef.current = { id: tokenId, lastTime: Date.now() };

                    next = current.slice(0, cursor) + token + current.slice(cursor);
                    nextCursor = cursor + token.length;
                } else {
                    activePasteRef.current = null;
                    next = current.slice(0, cursor) + normalizedInput + current.slice(cursor);
                    nextCursor = cursor + normalizedInput.length;
                }
            } else {
                activePasteRef.current = null;
                next = current.slice(0, cursor) + normalizedInput + current.slice(cursor);
                nextCursor = cursor + normalizedInput.length;
            }
        }

        // Update refs synchronously — the next keystroke will see these
        // immediately, even if React hasn't re-rendered yet.
        valueRef.current = next;
        cursorRef.current = nextCursor;

        // Trigger re-render for visual update
        setTick(n => n + 1);

        // Notify parent of value change
        if (next !== current) {
            onChange?.(next);
        }
    }, { isActive: focus });

    // --- Rendering ---
    const rawValue = valueRef.current;
    const displayValue = mask ? mask.repeat(rawValue.length) : rawValue;
    const cursor = cursorRef.current;

    // Hide cursor if showCursor is disabled
    if (!showCursor) {
        if (displayValue.length > 0) {
            return <Text>{displayValue}</Text>;
        }
        return placeholder ? <Text>{chalk.grey(placeholder)}</Text> : <Text>{''}</Text>;
    }

    // Unfocused: no cursor, dimmed text
    if (!focus) {
        if (displayValue.length > 0) {
            return <Text dimColor>{displayValue}</Text>;
        }
        return <Text dimColor>{placeholder ? chalk.grey(placeholder) : ''}</Text>;
    }

    // Format cursor based on focus state: solid inverse when focused, dimmed subtle inverse when unfocused
    const renderCursor = (char: string) => {
        return focus ? chalk.inverse(char) : chalk.dim.grey.inverse(char);
    };

    // Empty with placeholder
    if (displayValue.length === 0) {
        if (placeholder.length > 0) {
            return <Text>{renderCursor(placeholder[0]!) + chalk.grey(placeholder.slice(1))}</Text>;
        }
        return <Text>{renderCursor(' ')}</Text>;
    }

    // Value with block cursor — handles newlines by showing cursor
    // as an inverse space at end of line when cursor sits on a '\n'
    let rendered = '';
    for (let i = 0; i < displayValue.length; i++) {
        if (i === cursor) {
            if (displayValue[i] === '\n') {
                rendered += renderCursor(' ') + '\n';
            } else {
                rendered += renderCursor(displayValue[i]!);
            }
        } else {
            rendered += displayValue[i];
        }
    }
    if (cursor === displayValue.length) {
        rendered += renderCursor(' ');
    }

    return <Text>{rendered}</Text>;
}
