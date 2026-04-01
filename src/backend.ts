import { stdout } from "process";
import type { Backend, Position, Size, Cell } from "terminui";
import { charWidth } from "terminui";

const colorAnsi = (cell: Cell, fg: boolean): string => {
    const color = fg ? cell.fg : cell.bg;
    if (!color || color.type === 'reset') return fg ? '39' : '49';
    if (color.type === 'indexed') return `${fg ? '38' : '48'};5;${color.index}`;
    if (color.type === 'rgb') return `${fg ? '38' : '48'};2;${color.r};${color.g};${color.b}`;
    // named colors
    const fgMap: Record<string, number> = {
        black: 30, red: 31, green: 32, yellow: 33, blue: 34,
        magenta: 35, cyan: 36, gray: 37, 'dark-gray': 90,
        'light-red': 91, 'light-green': 92, 'light-yellow': 93,
        'light-blue': 94, 'light-magenta': 95, 'light-cyan': 96, white: 97,
    };
    const bgMap: Record<string, number> = Object.fromEntries(
        Object.entries(fgMap).map(([k, v]) => [k, v + 10])
    );
    return String((fg ? fgMap : bgMap)[color.type] ?? (fg ? '39' : '49'));
};


const modifierAnsi = (modifier: number): string[] => {
    const codes: string[] = [];
    if (modifier & 1) codes.push('1');   // bold
    if (modifier & 2) codes.push('2');   // dim
    if (modifier & 4) codes.push('3');   // italic
    if (modifier & 8) codes.push('4');   // underline
    if (modifier & 16) codes.push('5');  // blink
    if (modifier & 32) codes.push('7');  // reverse
    return codes;
};

const styleKey = (cell: Cell) =>
    `${colorAnsi(cell, true)}|${colorAnsi(cell, false)}|${cell.modifier}`;
const styleAnsi = (cell: Cell) => {
    const codes = [colorAnsi(cell, true), colorAnsi(cell, false), ...modifierAnsi(cell.modifier)];
    return `\x1b[0;${codes.join(';')}m`;
};

const moveTo = (x: number, y: number) => `\x1b[${y + 1};${x + 1}H`;

const hideCursor = '\x1b[?25l';
const showCursor = '\x1b[?25h';
const clearScreen = '\x1b[2J\x1b[H';

export function createBackend(): Backend {

    let cursor: Position = { x: 0, y: 0 };
    let pending = ''
    let currentStyle = ''

    const write = (chunk: string) => { stdout.write(chunk); };
    return {
        size: () => {
            return {
                width: process.stdout.columns || 80,
                height: process.stdout.rows || 24
            };
        },
        draw: (content) => {
            const sortedContent = [...content].sort((a, b) => (a.y - b.y) || (a.x - b.x))
            for (const entry of sortedContent) {
                if (cursor.x !== entry.x || cursor.y !== entry.y) {
                    pending += moveTo(entry.x, entry.y);
                    cursor = { x: entry.x, y: entry.y };
                }
                const key = styleKey(entry.cell)
                if (key !== currentStyle) {
                    pending += styleAnsi(entry.cell);
                    currentStyle = key;
                }
                const symbol = entry.cell.symbol === '' ? ' ' : entry.cell.symbol;
                pending += symbol;
                cursor = { x: cursor.x + Math.max(1, charWidth(symbol.codePointAt(0) ?? 0)), y: cursor.y };
            }

        },
        flush: () => {
            if (pending.length > 0) {
                write(pending);
                pending = '';
            }
        },
        hideCursor: () => {
            write(hideCursor);
        },
        showCursor: () => {
            write(showCursor);
        },
        clear: () => {
            write(clearScreen);
        },
        getCursorPosition: () => cursor,
        setCursorPosition: (pos: Position) => {
            cursor = pos;
            write(moveTo(pos.x, pos.y));
        },
    }
}

