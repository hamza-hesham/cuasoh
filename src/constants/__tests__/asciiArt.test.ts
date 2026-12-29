import { describe, it, expect } from "vitest";
import {
    ACTIVE_ASCII_ART_VARIANT,
    ASCII_ART,
    ASCII_ART_VARIANTS,
    CROISSANT_PALETTE,
    CROISSANT_PIXELS,
    buildHalfBlockArt,
} from "../asciiArt.js";

describe("Cuasoh Code ASCII art variants", () => {
    it("uses warmDiagonalCompact as the active 6-row banner art", () => {
        expect(ACTIVE_ASCII_ART_VARIANT).toBe("warmDiagonalCompact");
        expect(CROISSANT_PIXELS).toBe(ASCII_ART_VARIANTS.warmDiagonalCompact.pixels);
        expect(ASCII_ART).toBe(buildHalfBlockArt(ASCII_ART_VARIANTS.warmDiagonalCompact.pixels));
        expect(ASCII_ART.split("\n")).toHaveLength(6);
    });

    it("saves all 8 variants with consistent dimensions and valid palette keys", () => {
        expect(Object.keys(ASCII_ART_VARIANTS)).toEqual([
            "original",
            "classicArch",
            "warmDiagonalSteam",
            "warmDiagonalCompact",
            "brailleStipple",
            "retroShadedBlocks",
            "classicBakeryAscii",
            "codeCroissant",
        ]);

        for (const variant of Object.values(ASCII_ART_VARIANTS)) {
            if (variant.kind === "half-block") {
                expect(variant.pixels.length % 2).toBe(0);
                const width = variant.pixels[0]!.length;
                for (const row of variant.pixels) {
                    expect(row).toHaveLength(width);
                    for (const ch of row) {
                        if (ch !== ".") {
                            expect(CROISSANT_PALETTE[ch]).toMatch(/^#[0-9A-Fa-f]{6}$/);
                        }
                    }
                }
            } else if (variant.kind === "braille" || variant.kind === "ascii") {
                expect(variant.rows).toHaveLength(variant.colorRows.length);
                for (let i = 0; i < variant.rows.length; i++) {
                    const chars = Array.from(variant.rows[i]!);
                    const colors = Array.from(variant.colorRows[i]!);
                    expect(colors).toHaveLength(chars.length);
                    for (const key of colors) {
                        if (key !== ".") {
                            expect(CROISSANT_PALETTE[key]).toMatch(/^#[0-9A-Fa-f]{6}$/);
                        }
                    }
                }
            } else {
                const width = variant.lines[0]!.length;
                for (const line of variant.lines) {
                    expect(Array.from(line)).toHaveLength(width);
                }
            }
        }
    });
});
