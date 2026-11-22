import { afterEach, describe, it, expect } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import { CommandMessage, resolveCommandVariant } from "../message.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

async function renderMessage(element: React.ReactElement, width = 80) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: width, rows: 24 });
    let lastFrame = "";
    stdout.on("data", chunk => {
        const str = chunk.toString();
        if (str.trim().length > 0) {
            lastFrame = str;
        }
    });
    const instance = render(element, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();
    return lastFrame.replace(/\u001b\[[0-9;]*m/g, "");
}

describe("CommandMessage redesign", () => {
    it("resolves semantic variants explicitly and via fallback inference", () => {
        expect(resolveCommandVariant("Anything", "warning")).toBe("warning");
        expect(resolveCommandVariant("Unknown command: /foo")).toBe("error");
        expect(resolveCommandVariant("Error: connection refused")).toBe("error");
        expect(resolveCommandVariant('Model "x" does not support reasoning effort levels.')).toBe("warning");
        expect(resolveCommandVariant("Auto accept edits enabled.")).toBe("success");
        expect(resolveCommandVariant("Allowed Directories:\n  • Project Root: /tmp")).toBe("info");
    });

    it("renders success variant with tree-branch connector and command label", async () => {
        const out = await renderMessage(
            <CommandMessage
                content='Active model set to "claude-sonnet-4".'
                metadata={{ time: "2026-11-15T19:45:00.000Z", commandType: "success", commandLabel: "/model" }}
            />
        );
        expect(out).toContain("✓ /model · System");
        expect(out).toContain('└ Active model set to "claude-sonnet-4".');
    });

    it("renders error and warning variants distinctly", async () => {
        const errOut = await renderMessage(
            <CommandMessage
                content="Unknown command: /oops. Type / for available commands."
                metadata={{ time: "2026-11-15T19:45:00.000Z", commandType: "error", commandLabel: "/oops" }}
            />
        );
        expect(errOut).toContain("✗ /oops · System · Error");
        expect(errOut).toContain("└ Unknown command: /oops.");

        const warnOut = await renderMessage(
            <CommandMessage
                content="No models available."
                metadata={{ time: "2026-11-15T19:45:00.000Z", commandType: "warning", commandLabel: "/model" }}
            />
        );
        expect(warnOut).toContain("! /model · System · Notice");
        expect(warnOut).toContain("└ No models available.");
    });

    it("renders multi-line info output with tree trunk and narrow width wrapping", async () => {
        const out = await renderMessage(
            <CommandMessage
                content={[
                    "Allowed Directories:",
                    "  • Project Root: /home/hamza/projects/lite-code (default)",
                    "",
                    "Usage:",
                    "  /dirs add <path>       Add an allowed directory",
                ].join("\n")}
                metadata={{ time: "2026-11-15T19:45:00.000Z", commandType: "info", commandLabel: "/dirs" }}
            />,
            52
        );
        expect(out).toContain("◆ /dirs · System");
        expect(out).toContain("│ Allowed Directories:");
        expect(out).toContain("│ Usage:");
        expect(out).toContain("└   /dirs add <path>");
        for (const line of out.split("\n")) {
            expect(line.length).toBeLessThanOrEqual(52);
        }
    });
});
