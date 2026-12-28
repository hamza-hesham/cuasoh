import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import { SHIMMER_DURATION_MS, ShadedAsciiArt, WelcomeMessage, resetWelcomeMessageCache } from "../message.js";
import { ASCII_ART } from "../../constants/asciiArt.js";

vi.mock("../../helpers/startupEnv.js", () => ({
    getStartupEnv: () => ({
        gitBranch: "ui-tasks",
        unstagedCount: 0,
        ecosystem: "TypeScript",
        suggestedPrompts: ["Explain architecture"],
    }),
}));

vi.mock("../../state/SessionProvider.js", () => ({
    sessionStore: { getSnapshot: () => ({ messages: [] }) },
    useSession: () => ({ session: { messages: [] } }),
}));

const cleanup: Array<() => void> = [];
beforeEach(() => {
    resetWelcomeMessageCache();
});
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

async function renderWelcome(width: number, height: number) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: height });
    let output = "";
    stdout.on("data", chunk => { output += chunk.toString(); });
    const instance = render(
        <WelcomeMessage model="claude-sonnet-4" provider="Anthropic" terminalWidth={width} terminalHeight={height} />,
        { stdout, debug: true, patchConsole: false },
    );
    cleanup.push(() => instance.unmount());
    await flush();
    return output.replace(/\u001b\[[0-9;]*m/g, "");
}

const logoSignature = ASCII_ART.split("\n")[4]!.trim();

describe("WelcomeMessage ASCII logo visibility", () => {
    it("shows the ASCII logo and Cuasoh Code branding on wide and tall screens", async () => {
        const out = await renderWelcome(120, 30);
        expect(out).toContain(logoSignature);
        expect(out).toContain("Cuasoh Code");
        expect(out).not.toContain("☾");
        expect(out).toContain("QUICK KEYS");
    });

    it("hides the ASCII logo when screen width is below 100 columns", async () => {
        const out = await renderWelcome(85, 30);
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("QUICK KEYS");
    });

    it("hides the ASCII logo on narrow compact screens", async () => {
        const out = await renderWelcome(60, 30);
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("QUICK KEYS");
    });

    it("hides the ASCII logo when terminal height is short", async () => {
        const out = await renderWelcome(120, 18);
        expect(out).not.toContain(logoSignature);
        expect(out).toContain("QUICK KEYS");
    });

    it("caps banner shimmer at 15 seconds and stops redrawing once elapsed", async () => {
        expect(SHIMMER_DURATION_MS).toBe(15_000);

        const stdout = new PassThrough();
        Object.assign(stdout, { columns: 120, rows: 30 });
        let writes = 0;
        stdout.on("data", () => { writes++; });

        const instance = render(
            <ShadedAsciiArt content={ASCII_ART} shimmerDurationMs={220} />,
            { stdout: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());

        // Let the shimmer stop and final steady-state frame flush
        await new Promise((resolve) => setTimeout(resolve, 320));
        const writesAfterStop = writes;
        expect(writesAfterStop).toBeGreaterThanOrEqual(2);

        // Confirm no further redraws happen after the shimmer timer has stopped
        await new Promise((resolve) => setTimeout(resolve, 420));
        expect(writes).toBe(writesAfterStop);
    });
});
