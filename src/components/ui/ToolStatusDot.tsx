import React, { useState, useEffect } from "react";
import { Text } from "ink";

export type ToolStatus = "success" | "error" | "denied" | "pending";

const PENDING_FRAMES = ["○", "◐", "●", "◐"] as const;

interface ToolStatusDotProps {
    status: ToolStatus;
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

    if (status === "pending") {
        return <Text color="cyan">{PENDING_FRAMES[frameIndex]}</Text>;
    }

    const color = status === "success" ? "green" : status === "error" ? "red" : "yellow";
    return <Text color={color}>●</Text>;
});
