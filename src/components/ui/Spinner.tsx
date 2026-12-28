import React, { useEffect, useState, useMemo } from 'react';
import { Text } from 'ink';
import { BRAND, getGoldenPulseColors } from '../../constants/theme.js';

export interface PulseStep {
    color: string;
    dimColor?: boolean;
    bold?: boolean;
}

export function getPulseSteps(baseColor: string = 'green'): PulseStep[] {
    if (baseColor === 'gold' || baseColor === 'amber') {
        return getGoldenPulseColors().map((color, idx) => ({
            color,
            ...(idx === 0 ? { dimColor: true } : {}),
            ...(idx === 4 ? { bold: true } : {}),
        }));
    }
    if (baseColor.startsWith('#')) {
        return [
            { color: baseColor, dimColor: true },
            { color: baseColor },
            { color: baseColor, bold: true },
            { color: BRAND.cream, bold: true },
            { color: baseColor, bold: true },
            { color: baseColor },
        ];
    }
    const brightColor = baseColor.endsWith('Bright') || baseColor === 'gray' || baseColor === 'grey'
        ? baseColor
        : `${baseColor}Bright`;
    return [
        { color: baseColor, dimColor: true },
        { color: baseColor },
        { color: brightColor },
        { color: brightColor, bold: true },
        { color: brightColor },
        { color: baseColor },
    ];
}

export const PULSE_STEPS: PulseStep[] = getPulseSteps('green');

export interface SpinnerProps {
    glyph?: string;
    frames?: readonly string[];
    color?: string;
    label?: string;
    interval?: number;
}

export default function Spinner({
    glyph = '★',
    frames,
    color = 'green',
    label,
    interval,
}: SpinnerProps) {
    const [frameIndex, setFrameIndex] = useState(0);
    const [dots, setDots] = useState(0);

    const steps = useMemo(() => getPulseSteps(color), [color]);
    const cycleLength = frames && frames.length > 0 ? Math.max(steps.length, frames.length) : steps.length;
    const animInterval = interval ?? 150;

    useEffect(() => {
        const id = setInterval(() => {
            setFrameIndex((prev) => (prev + 1) % cycleLength);
        }, animInterval);
        return () => clearInterval(id);
    }, [cycleLength, animInterval]);

    useEffect(() => {
        if (!label) return;
        const id = setInterval(() => {
            setDots((prev) => (prev + 1) % 4);
        }, 400);
        return () => clearInterval(id);
    }, [label]);

    const suffix = label ? ` ${label}${'.'.repeat(dots)}` : '';

    const currentStep = steps[frameIndex % steps.length] ?? steps[0]!;
    const activeGlyph = frames && frames.length > 0 ? frames[frameIndex % frames.length]! : glyph;
    const textProps: { color: string; dimColor?: boolean; bold?: boolean } = {
        color: currentStep.color,
    };
    if (currentStep.dimColor) {
        textProps.dimColor = true;
    }
    if (currentStep.bold) {
        textProps.bold = true;
    }

    return (
        <Text {...textProps}>
            {activeGlyph}{suffix}
        </Text>
    );
}
