import { useState, useEffect } from 'react';
import { useStdout } from 'ink';

export interface TerminalSize {
    columns: number;
    rows: number;
}

export function getTerminalDimensions(stdout?: NodeJS.WriteStream | null): TerminalSize {
    const target = stdout || (typeof process !== 'undefined' ? process.stdout : null);
    return {
        columns: (target?.columns && target.columns > 0) ? target.columns : 80,
        rows: (target?.rows && target.rows > 0) ? target.rows : 24,
    };
}

export function useTerminalSize(debounceMs: number = 50): TerminalSize {
    const { stdout } = useStdout();
    const [size, setSize] = useState<TerminalSize>(() => getTerminalDimensions(stdout));

    useEffect(() => {
        const target = stdout || (typeof process !== 'undefined' ? process.stdout : null);
        if (!target || typeof target.on !== 'function') return;

        let timeoutId: NodeJS.Timeout | null = null;

        const updateSize = () => {
            const next = getTerminalDimensions(target);
            setSize(prev => (prev.columns === next.columns && prev.rows === next.rows ? prev : next));
        };

        const handleResize = () => {
            if (debounceMs > 0) {
                if (timeoutId) clearTimeout(timeoutId);
                timeoutId = setTimeout(updateSize, debounceMs);
            } else {
                updateSize();
            }
        };

        target.on('resize', handleResize);

        return () => {
            if (timeoutId) clearTimeout(timeoutId);
            if (typeof target.off === 'function') {
                target.off('resize', handleResize);
            } else if (typeof (target as any).removeListener === 'function') {
                (target as any).removeListener('resize', handleResize);
            }
        };
    }, [stdout, debounceMs]);

    return size;
}
