import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { sessionStore } from "../../state/SessionProvider.js";
import type { Session } from "../../state/sessions.js";
import {
    addAllowedDir,
    getUserAllowedDirs,
} from "../../tools/guards/path-safety.js";
import { formatPath } from "../../hooks/useDirectoryBrowser.js";
import { DirsManager } from "../DirsManager.js";

// Both DirsManager (list) and DirBrowser (browse) register via ink's useInput; the
// last-mounted wins, so the handler is looked up at press time to match the view on
// screen.
const inputHandler = vi.hoisted(() => ({ current: undefined as ((input: string, key: Key) => void) | undefined }));
vi.mock("ink", async (importOriginal) => {
    const actual = await importOriginal<typeof import("ink")>();
    return {
        ...actual,
        useInput: (handler: (input: string, key: Key) => void) => { inputHandler.current = handler; },
    };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

function makeSession(rootPath: string): Session {
    return {
        id: "test-dirs-manager-sess",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tokensIn: 0,
        tokensOut: 0,
        lastPromptTokens: 0,
        contextLength: 128000,
        messages: [],
        tasks: [],
        flags: [],
        agentMode: "build",
        rootPath,
        settings: { autoAcceptEdits: true },
    };
}

describe("DirsManager", () => {
    let tempBase: string;
    let projectRoot: string;
    let outsideDir: string;
    let nestedDir: string;

    beforeEach(async () => {
        tempBase = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-dirs-manager-"));
        projectRoot = path.join(tempBase, "project");
        outsideDir = path.join(tempBase, "outside-shared");
        nestedDir = path.join(outsideDir, "nested");
        await fs.mkdir(projectRoot, { recursive: true });
        await fs.mkdir(nestedDir, { recursive: true });
        sessionStore._setSession(makeSession(projectRoot));
    });

    afterEach(async () => {
        sessionStore._setSession(null);
        await fs.rm(tempBase, { recursive: true, force: true }).catch(() => {});
    });

    async function mount(terminalWidth = 200, terminalHeight = 30) {
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: terminalWidth, rows: terminalHeight });
        let output = "";
        let lastFrame = "";
        stdout.on("data", (chunk) => {
            const text = chunk.toString();
            output += text;
            if (text.length > 0) lastFrame = text;
        });
        const props = {
            onClose: vi.fn(),
            terminalHeight,
            terminalWidth,
        };
        const instance = render(<DirsManager {...props} />, { stdout, debug: true, patchConsole: false });
        cleanup.push(() => instance.unmount());
        await flush();
        return {
            props,
            output: () => output.replace(/\u001b\[[0-9;]*m/g, ""),
            frame: () => lastFrame.replace(/\u001b\[[0-9;]*m/g, ""),
            async press(inputText = "", key: Partial<Key> = {}) {
                output = "";
                inputHandler.current?.(inputText, key as Key);
                await flush();
            },
        };
    }

    it("renders always-allowed roots and the numbered additional directories", async () => {
        addAllowedDir(outsideDir);
        const view = await mount();
        const output = view.output();
        expect(output).toContain("Allowed Directories");
        expect(output).toContain("(project root)");
        expect(output).toContain("(session data)");
        expect(output).toContain(`1. ${formatPath(outsideDir)}`);
    });

    it("browses to a sibling directory and adds it with Enter", async () => {
        const view = await mount();
        await view.press("n");
        expect(view.output()).toContain("Add Allowed Directory");
        // Browser opens at the project root; outside-shared is a sibling, so climb up.
        await view.press("", { backspace: true });
        expect(view.output()).toContain("outside-shared");
        await view.press("", { return: true }); // add the highlighted directory
        expect(getUserAllowedDirs()).toContain(outsideDir);
        expect(view.output()).toContain(`Added allowed directory: ${outsideDir}`);
    });

    it("browses into a nested directory and adds it", async () => {
        const view = await mount();
        await view.press("n");
        await view.press("", { backspace: true }); // up to tempBase
        expect(view.output()).toContain("outside-shared");
        await view.press("", { rightArrow: true }); // into outside-shared
        await view.press("", { rightArrow: true }); // into nested
        await view.press("", { return: true });
        expect(getUserAllowedDirs()).toContain(nestedDir);
    });

    it("rejects a duplicate directory with a visible message", async () => {
        addAllowedDir(outsideDir);
        const view = await mount();
        await view.press("n");
        await view.press("", { backspace: true }); // up to tempBase
        await view.press("", { return: true }); // add outside-shared (already allowed)
        expect(view.output()).toContain("Already allowed");
        expect(getUserAllowedDirs()).toEqual([outsideDir]);
    });

    it("removes the selected directory with d then y", async () => {
        addAllowedDir(outsideDir);
        const view = await mount();
        await view.press("d");
        expect(view.output()).toContain("Remove allowed directory");
        await view.press("y");
        expect(getUserAllowedDirs()).toEqual([]);
        expect(view.output()).toContain("Removed allowed directory");
    });

    it("clears all directories with c then y", async () => {
        addAllowedDir(outsideDir);
        const view = await mount();
        await view.press("c");
        expect(view.output()).toContain("Remove all 1 additional");
        await view.press("y");
        expect(getUserAllowedDirs()).toEqual([]);
    });

    it("closes the page on Escape", async () => {
        const view = await mount();
        await view.press("", { escape: true });
        expect(view.props.onClose).toHaveBeenCalledOnce();
    });

    it("opens path mode with p and adds a directory by typing its path", async () => {
        const view = await mount();
        await view.press("n");
        expect(view.output()).toContain("Add Allowed Directory");
        await view.press("p");
        // Path-mode footer is shown instead of the browse footer.
        expect(view.output()).toContain("complete");
        // Type the outside path character by character.
        for (const ch of outsideDir) {
            await view.press(ch);
        }
        await view.press("", { return: true });
        expect(getUserAllowedDirs()).toContain(outsideDir);
        expect(view.output()).toContain(`Added allowed directory: ${outsideDir}`);
    });

    it("Esc from path mode returns to browse without adding", async () => {
        const view = await mount();
        await view.press("n");
        await view.press("p");
        expect(view.output()).toContain("complete");
        await view.press("", { escape: true });
        expect(view.output()).not.toContain("complete");
        expect(getUserAllowedDirs()).toEqual([]);
    });

    it("goes to home with ~ and to root with /", async () => {
        const view = await mount();
        await view.press("n");
        expect(view.output()).toContain("Add Allowed Directory");
        await view.press("~");
        // The current path line now shows the home as ~.
        expect(view.output()).toContain("~");
        await view.press("/");
        expect(view.output()).toContain("Add Allowed Directory");
    });

    it("toggles hidden entries with . (shows a dotdir that was hidden)", async () => {
        const hiddenDir = path.join(projectRoot, ".secret");
        await fs.mkdir(hiddenDir, { recursive: true });
        const view = await mount();
        await view.press("n");
        await view.press(".");
        expect(view.output()).toContain(".secret");
        await view.press(".");
        expect(view.output()).not.toContain(".secret");
    });

    it("typing searches the filesystem (progressive results stay navigable)", async () => {
        const view = await mount();
        await view.press("n");
        expect(view.output()).toContain("Add Allowed Directory");
        // Single-character query kicks off the debounced system walk; the UI must
        // stay responsive and keep the browser chrome visible.
        await view.press("o");
        await new Promise((r) => setTimeout(r, 350));
        expect(view.output()).not.toBe("");
    });

    it("removes the filtered directory rather than dirs[0] when search is active", async () => {
        const secondDir = path.join(tempBase, "second-target");
        await fs.mkdir(secondDir, { recursive: true });
        addAllowedDir(outsideDir);
        addAllowedDir(secondDir);
        const view = await mount();

        await view.press("/");
        for (const ch of "second-target") {
            await view.press(ch);
        }
        await view.press("", { return: true }); // exit search editing
        await view.press("d");
        await view.press("y");
        expect(getUserAllowedDirs()).toEqual([outsideDir]);
    });

    it("tab-completes partial paths and cycles candidates in path mode", async () => {
        const alphaDir = path.join(tempBase, "tab-alpha");
        const betaDir = path.join(tempBase, "tab-beta");
        await fs.mkdir(alphaDir, { recursive: true });
        await fs.mkdir(betaDir, { recursive: true });
        const view = await mount();

        await view.press("n");
        await view.press("p");
        for (const ch of path.join(tempBase, "tab-")) {
            await view.press(ch);
        }
        await view.press("", { tab: true });
        expect(view.output()).toContain("tab-alpha");
        await view.press("", { tab: true });
        expect(view.output()).toContain("tab-beta");
        await view.press("", { return: true });
        expect(getUserAllowedDirs()).toContain(betaDir);
    });

    it("restores directory navigation after backspacing a search query to empty", async () => {
        const view = await mount();
        await view.press("n");
        await view.press("z");
        await view.press("", { backspace: true });
        // Now query is empty and isSearching should be false, so Backspace climbs up.
        await view.press("", { backspace: true });
        expect(view.output()).toContain("outside-shared");
    });

    it("supports Ctrl+P/N and PgUp/PgDn navigation, clears search on Esc before closing, and shows inspector status", async () => {
        const thirdDir = path.join(tempBase, "third-dir");
        const missingDir = path.join(tempBase, "missing-dir");
        await fs.mkdir(thirdDir, { recursive: true });
        addAllowedDir(outsideDir);
        addAllowedDir(thirdDir);
        addAllowedDir(missingDir);

        const view = await mount(100, 28);
        expect(view.output()).toContain("accessible");
        expect(view.output()).toContain("missing");

        await view.press("n", { ctrl: true });
        await view.press("n", { ctrl: true });
        expect(view.output()).toContain("missing on disk — guard will still resolve it");

        await view.press("p", { ctrl: true });
        expect(view.output()).toContain("accessible");

        // Search + Enter exits search mode; first Esc clears filter, second Esc closes.
        await view.press("/");
        await view.press("t");
        await view.press("h");
        await view.press("", { return: true });
        expect(view.output()).toContain("1/3");
        await view.press("", { escape: true });
        expect(view.props.onClose).not.toHaveBeenCalled();
        expect(view.output()).toContain("3");
        await view.press("", { escape: true });
        expect(view.props.onClose).toHaveBeenCalledOnce();
    });

    function assertResponsiveFrame(output: string, cols: number, rows: number, expectedEsc = "Esc") {
        expect(output).not.toContain("│");
        expect(output).not.toContain("┌");
        expect(output).not.toContain("╭");
        expect(output).not.toContain("╮");
        expect(output).toContain("─");
        expect(output).toContain(expectedEsc);
        const lines = output.split("\n");
        expect(lines.length).toBeLessThanOrEqual(rows);
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(cols);
        }
    }

    it.each([
        [120, 35],
        [80, 24],
        [60, 20],
    ])("renders DirsManager and confirmations cleanly at %dx%d", async (cols, rows) => {
        for (let i = 1; i <= 18; i++) {
            const dir = path.join(tempBase, `extra-allowed-directory-${String(i).padStart(2, "0")}-with-longer-name`);
            await fs.mkdir(dir, { recursive: true });
            addAllowedDir(dir);
        }
        addAllowedDir(path.join(tempBase, "gone-missing-directory"));

        const view = await mount(cols, rows);
        assertResponsiveFrame(view.frame(), cols, rows, "Esc close");
        expect(view.frame()).toContain("Allowed Directories (19 added)");

        // Trigger delete confirm and verify responsive danger frame
        await view.press("d");
        assertResponsiveFrame(view.frame(), cols, rows, "Esc cancel");
        expect(view.frame()).toContain("Remove allowed directory");

        // Confirm delete to produce a transient status line and verify frame still fits
        await view.press("y");
        assertResponsiveFrame(view.frame(), cols, rows, "Esc close");
        expect(view.frame()).toContain("Removed allowed directory");

        // Trigger clear confirm and verify responsive danger frame
        await view.press("c");
        assertResponsiveFrame(view.frame(), cols, rows, "Esc cancel");
        expect(view.frame()).toContain("Remove all 18 additional");
    });

    it.each([
        [120, 35],
        [80, 24],
        [60, 20],
    ])("renders DirBrowser in browse and path modes cleanly at %dx%d", async (cols, rows) => {
        for (let i = 1; i <= 20; i++) {
            await fs.mkdir(path.join(projectRoot, `subdir-${String(i).padStart(2, "0")}-sample-workspace`), { recursive: true });
        }

        const view = await mount(cols, rows);
        await view.press("n");
        assertResponsiveFrame(view.frame(), cols, rows, "Esc back");
        expect(view.frame()).toContain("Add Allowed Directory");
        expect(view.frame()).toContain("Enter allow");

        // Navigate with PgDn / Ctrl+N in browse mode
        await view.press("", { pageDown: true });
        assertResponsiveFrame(view.frame(), cols, rows, "Esc back");

        // Switch to path mode and verify responsive frame
        await view.press("p");
        assertResponsiveFrame(view.frame(), cols, rows, "Esc back");
        expect(view.frame()).toContain("Tab complete");
        expect(view.frame()).toContain("Enter allow");
    });
});
