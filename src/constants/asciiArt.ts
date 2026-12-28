import { ASCII_ART_VARIANTS } from "./asciiArtVariants.js";
import { getActiveTheme, isAnsi16Color } from "./theme.js";

export {
    ASCII_ART_VARIANTS,
    type AsciiArtVariant,
    type AsciiArtVariantId,
    type ColoredCellArtVariant,
    type HalfBlockArtVariant,
    type ShadedBlockArtVariant,
} from "./asciiArtVariants.js";

export const DARK_CROISSANT_PALETTE: Readonly<Record<string, string>> = {
    "1": "#4A2308", // deep roasted crust outline
    "2": "#7C3A0E", // caramelized fold crevice
    "3": "#A84E10", // toasted sienna shadow
    "4": "#CF6D17", // rich amber crust
    "5": "#E68B1F", // golden baked body
    "6": "#F5B041", // warm butter-gold
    "7": "#FCD56C", // flaky butter highlight
    "8": "#FFF3C4", // glossy egg-wash glint
    "s": "#5A493A", // faint warm steam tail
    "S": "#A88F73", // soft warm steam core
    "b": "#7C3A0E", // code bracket crust shadow
    "B": "#D97706", // code bracket toasted amber
    "G": "#F5B041", // code bracket warm gold highlight
};

/**
 * Light-terminal croissant ramp shifted deeper so folds, crust, highlights, and
 * steam stay crisp on white and warm off-white terminal backgrounds.
 */
export const LIGHT_CROISSANT_PALETTE: Readonly<Record<string, string>> = {
    "1": "#2E1203", // deep espresso crust outline
    "2": "#4A2007", // dark caramelized fold crevice
    "3": "#6E310B", // toasted sienna shadow
    "4": "#92400E", // rich amber crust
    "5": "#B45309", // golden baked body
    "6": "#D97706", // warm butter-gold
    "7": "#E69517", // flaky butter highlight
    "8": "#F5B841", // visible golden glint on white
    "s": "#9CA3AF", // faint warm steam tail
    "S": "#6B7280", // soft warm steam core
    "b": "#4A2007", // code bracket crust shadow
    "B": "#92400E", // code bracket toasted amber
    "G": "#B45309", // code bracket warm gold highlight
};

export const ANSI16_DARK_CROISSANT_PALETTE: Readonly<Record<string, string>> = {
    "1": "yellow",
    "2": "yellow",
    "3": "yellow",
    "4": "yellow",
    "5": "yellowBright",
    "6": "yellowBright",
    "7": "yellowBright",
    "8": "whiteBright",
    "s": "gray",
    "S": "gray",
    "b": "yellow",
    "B": "yellow",
    "G": "yellowBright",
};

export const ANSI16_LIGHT_CROISSANT_PALETTE: Readonly<Record<string, string>> = {
    "1": "black",
    "2": "yellow",
    "3": "yellow",
    "4": "yellow",
    "5": "yellow",
    "6": "yellow",
    "7": "yellow",
    "8": "black",
    "s": "gray",
    "S": "gray",
    "b": "black",
    "B": "yellow",
    "G": "yellow",
};

export const DARK_CROISSANT_SHIMMER_MAP: Readonly<Record<string, string>> = {
    "4": "5",
    "5": "6",
    "6": "7",
    "7": "8",
    "8": "#FFFBEB",
    "B": "G",
    "G": "#FFFBEB",
};

export const LIGHT_CROISSANT_SHIMMER_MAP: Readonly<Record<string, string>> = {
    "4": "5",
    "5": "6",
    "6": "7",
    "7": "8",
    "8": "#FDE047",
    "B": "G",
    "G": "#D97706",
};

export const ANSI16_CROISSANT_SHIMMER_MAP: Readonly<Record<string, string>> = {
    "4": "5",
    "5": "6",
    "6": "7",
    "7": "8",
    "8": "8",
    "B": "G",
    "G": "8",
};

export function getActiveCroissantPalette(): Readonly<Record<string, string>> {
    if (isAnsi16Color()) {
        return getActiveTheme() === "light"
            ? ANSI16_LIGHT_CROISSANT_PALETTE
            : ANSI16_DARK_CROISSANT_PALETTE;
    }
    return getActiveTheme() === "light" ? LIGHT_CROISSANT_PALETTE : DARK_CROISSANT_PALETTE;
}

export function getActiveCroissantShimmerMap(): Readonly<Record<string, string>> {
    if (isAnsi16Color()) {
        return ANSI16_CROISSANT_SHIMMER_MAP;
    }
    return getActiveTheme() === "light" ? LIGHT_CROISSANT_SHIMMER_MAP : DARK_CROISSANT_SHIMMER_MAP;
}

/** Live proxy reading from the currently active dark, light, or 16-color croissant palette. */
export const CROISSANT_PALETTE: Readonly<Record<string, string>> = new Proxy(
    {} as Record<string, string>,
    {
        get(_target, prop) {
            if (typeof prop !== "string") return undefined;
            return getActiveCroissantPalette()[prop];
        },
        has(_target, prop) {
            return typeof prop === "string" && prop in getActiveCroissantPalette();
        },
        ownKeys() {
            return Object.keys(getActiveCroissantPalette());
        },
        getOwnPropertyDescriptor(_target, prop) {
            if (typeof prop !== "string") return undefined;
            const palette = getActiveCroissantPalette();
            if (!(prop in palette)) return undefined;
            return { enumerable: true, configurable: true, value: palette[prop] };
        },
    },
);

/** Live proxy reading from the currently active dark, light, or 16-color shimmer map. */
export const CROISSANT_SHIMMER_MAP: Readonly<Record<string, string>> = new Proxy(
    {} as Record<string, string>,
    {
        get(_target, prop) {
            if (typeof prop !== "string") return undefined;
            return getActiveCroissantShimmerMap()[prop];
        },
        has(_target, prop) {
            return typeof prop === "string" && prop in getActiveCroissantShimmerMap();
        },
        ownKeys() {
            return Object.keys(getActiveCroissantShimmerMap());
        },
        getOwnPropertyDescriptor(_target, prop) {
            if (typeof prop !== "string") return undefined;
            const map = getActiveCroissantShimmerMap();
            if (!(prop in map)) return undefined;
            return { enumerable: true, configurable: true, value: map[prop] };
        },
    },
);

export const ACTIVE_ASCII_ART_VARIANT = "warmDiagonalSteam" as const;

/** Active 32x24 pixel-art croissant grid (Variant 2: Warm Diagonal + Steam, rendered at 32x12 using Unicode half-blocks). */
export const CROISSANT_PIXELS: readonly string[] = ASCII_ART_VARIANTS[ACTIVE_ASCII_ART_VARIANT].pixels;

export function buildHalfBlockArt(pixels: readonly string[]): string {
    const rows: string[] = [];
    for (let y = 0; y < pixels.length; y += 2) {
        const topRow = pixels[y] ?? "";
        const botRow = pixels[y + 1] ?? "";
        const width = Math.max(topRow.length, botRow.length);
        let line = "";
        for (let x = 0; x < width; x++) {
            const top = topRow[x] ?? ".";
            const bot = botRow[x] ?? ".";
            if (top === "." && bot === ".") {
                line += " ";
            } else if (top !== "." && bot === ".") {
                line += "▀";
            } else if (top === "." && bot !== ".") {
                line += "▄";
            } else if (top === bot) {
                line += "█";
            } else {
                line += "▀";
            }
        }
        rows.push(line);
    }
    return rows.join("\n");
}

export const ASCII_ART = buildHalfBlockArt(CROISSANT_PIXELS);
