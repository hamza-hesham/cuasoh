import { useEffect, useState } from 'react';
import { useStdin, useStdout } from 'ink';

/**
 * Tracks whether the terminal window itself has focus, using xterm focus
 * reporting (DECSET 1004). The terminal sends ESC[I on focus-in and ESC[O on
 * focus-out. Terminals that don't support it never send either, so we stay
 * "focused" by default.
 */
export function useTerminalFocus(): boolean {
    const { stdin } = useStdin();
    const { stdout } = useStdout();
    const [focused, setFocused] = useState(true);

    useEffect(() => {
        if (!stdin || !stdout?.isTTY) return;

        const onData = (chunk: Buffer | string) => {
            const text = chunk.toString();
            const lastIn = text.lastIndexOf('\x1b[I');
            const lastOut = text.lastIndexOf('\x1b[O');
            if (lastIn === -1 && lastOut === -1) return;
            setFocused(lastIn > lastOut);
        };

        stdout.write('\x1b[?1004h');
        stdin.on('data', onData);
        return () => {
            stdin.off('data', onData);
            stdout.write('\x1b[?1004l');
        };
    }, [stdin, stdout]);

    return focused;
}
