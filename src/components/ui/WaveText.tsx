import chalk from "chalk";
import { Box, Text } from "ink";
import { useEffect, useState } from "react";


chalk.level = 3

interface WaveTextOptions {
    color: string;
    speed: number;
    intensity: number;
    frequency: number;
    minBrightness: number;
}

function buildGradientPalette(
    stops: readonly (readonly [number, number, number])[],
): ((char: string) => string)[] {
    return Array.from({ length: 256 }, (_, i) => {
        const scaled = (i / 255) * (stops.length - 1);
        const idx = Math.min(stops.length - 2, Math.floor(scaled));
        const frac = scaled - idx;
        const [r1, g1, b1] = stops[idx]!;
        const [r2, g2, b2] = stops[idx + 1]!;
        return chalk.rgb(
            Math.round(r1 + (r2 - r1) * frac),
            Math.round(g1 + (g2 - g1) * frac),
            Math.round(b1 + (b2 - b1) * frac),
        );
    });
}

// Pre-allocate 256 chalk styling functions per supported color to avoid high-frequency allocations during animation.
const colorChalks: Record<string, ((char: string) => string)[]> = {
    white: Array.from({ length: 256 }, (_, i) => chalk.rgb(i, i, i)),
    cyan: Array.from({ length: 256 }, (_, i) => chalk.rgb(0, i, i)),
    magenta: Array.from({ length: 256 }, (_, i) => chalk.rgb(i, 0, i)),
    yellow: Array.from({ length: 256 }, (_, i) => chalk.rgb(i, i, 0)),
    green: Array.from({ length: 256 }, (_, i) => chalk.rgb(0, i, 0)),
    blue: Array.from({ length: 256 }, (_, i) => chalk.rgb(0, 0, i)),
    red: Array.from({ length: 256 }, (_, i) => chalk.rgb(i, 0, 0)),
    gold: buildGradientPalette([[92, 40, 6], [217, 119, 6], [245, 176, 65], [255, 241, 204]]),
    amber: buildGradientPalette([[74, 30, 4], [180, 83, 9], [245, 158, 11], [253, 230, 138]]),
};

const brightWave = (text: string, t: number, options = {
    color: "white",
    speed: 2,
    intensity: 1,
    frequency: 0.25,
    minBrightness: 30
} as WaveTextOptions) => {
    const colorKey = options.color && options.color in colorChalks ? options.color : "white";
    const chalks = colorChalks[colorKey]!;
    return text.split("").map((char, index) => {
        const raw = Math.sin(index * options.frequency - t * options.speed)
        const brightness = Math.round(options.minBrightness + ((raw + 1) / 2) * (255 - options.minBrightness))
        // Direct O(1) lookup to avoid dynamic function instantiation and color parsing
        return chalks[brightness]!(char)
    }).join("")
}


export default function WaveText({ text, options }: { text: string, options: WaveTextOptions }) {
    const [t, setT] = useState(0)
    useEffect(() => {
        const start = Date.now();
        const id = setInterval(() => setT((Date.now() - start) / 1000), 100);
        return () => clearInterval(id);
    }, []);
    return (
        <Text>
            {brightWave(text, t, options)}
        </Text>
    );
}