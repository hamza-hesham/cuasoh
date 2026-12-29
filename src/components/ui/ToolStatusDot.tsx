import React, { useState, useEffect } from "react";
import { Text } from "ink";
import { COLORS } from "../../constants/theme.js";

export type ToolStatus = "success" | "error" | "denied" | "pending";

const PENDING_FRAMES = ["○", "◐", "●", "◐"] as const;

interface ToolStatusDotProps {
    status?: ToolStatus | undefined;
}

export const ToolStatusDot = React.memo(function ToolStatusDot({ status }: ToolStatusDotProps) {
    const [frameIndex, setFrameIndex] = useState(0);

    useEffect(() => {
        if (status !== "pending") return;
        const id = setInterval(() => {
            setFrameIndex((prev) => (prev + 1) % PENDING_FRAMES.length);
        }, 150);
        return () => clearInterval(id);
    }, [status]);

    if (status === undefined) {
        return <Text color={COLORS.muted}>○</Text>;
    }

    if (status === "pending") {
        return <Text color={COLORS.focus}>{PENDING_FRAMES[frameIndex]}</Text>;
    }

    const color = status === "success" ? COLORS.plan : status === "error" ? COLORS.danger : COLORS.focus;
    return <Text color={color}>●</Text>;
});
