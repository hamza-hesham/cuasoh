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

// Pre-allocate all 256 grayscale chalk styling functions to avoid high-frequency allocations during animation.
const grayscaleChalks = Array.from({ length: 256 }, (_, i) => chalk.rgb(i, i, i));

const brightWave = (text: string, t: number, options = {
    color: "whiteBright",
    speed: 2,
    intensity: 1,
    frequency: 0.25,
    minBrightness: 30
} as WaveTextOptions) => {
    return text.split("").map((char, index) => {
        const raw = Math.sin(index * options.frequency - t * options.speed)
        const brightness = Math.round(options.minBrightness + ((raw + 1) / 2) * (255 - options.minBrightness))
        // Direct O(1) lookup to avoid dynamic function instantiation and color parsing
        return grayscaleChalks[brightness]!(char)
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