import React, { useEffect, useState, useMemo } from 'react';
import { Text } from 'ink';

export interface PulseStep {
    color: string;
    dimColor?: boolean;
    bold?: boolean;
}

export function getPulseSteps(baseColor: string = 'green'): PulseStep[] {
    const brightColor = `${baseColor}Bright`;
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
    color?: string;
    label?: string;
    interval?: number;
}

export default function Spinner({
    glyph = '★',
    color = 'green',
    label,
    interval,
}: SpinnerProps) {
    const [frameIndex, setFrameIndex] = useState(0);
    const [dots, setDots] = useState(0);

    const steps = useMemo(() => getPulseSteps(color), [color]);
    const animInterval = interval ?? 150;

    useEffect(() => {
        const cycleLength = steps.length;
        const id = setInterval(() => {
            setFrameIndex((prev) => (prev + 1) % cycleLength);
        }, animInterval);
        return () => clearInterval(id);
    }, [steps.length, animInterval]);

    useEffect(() => {
        if (!label) return;
        const id = setInterval(() => {
            setDots((prev) => (prev + 1) % 4);
        }, 400);
        return () => clearInterval(id);
    }, [label]);

    const suffix = label ? ` ${label}${'.'.repeat(dots)}` : '';

    const currentStep = steps[frameIndex] ?? steps[0]!;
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
            {glyph}{suffix}
        </Text>
    );
}
