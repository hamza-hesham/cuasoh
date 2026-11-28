import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { isDirectory, homeDir, formatPath, listDirEntries, startSystemDirSearch } from "../useDirectoryBrowser.js";

describe("useDirectoryBrowser", () => {
    let base: string;
    let visibleDir: string;
    let hiddenDir: string;
    let fileName: string;

    beforeEach(async () => {
        base = await fs.mkdtemp(path.join(os.tmpdir(), "lite-code-dirbrowser-"));
        visibleDir = path.join(base, "visible");
        hiddenDir = path.join(base, ".hidden");
        fileName = path.join(base, "file.txt");
        await fs.mkdir(visibleDir, { recursive: true });
        await fs.mkdir(hiddenDir, { recursive: true });
        await fs.writeFile(fileName, "hello");
    });

    afterEach(async () => {
        await fs.rm(base, { recursive: true, force: true }).catch(() => {});
    });

    it("isDirectory distinguishes dirs, files, and missing paths", () => {
        expect(isDirectory(visibleDir)).toBe(true);
        expect(isDirectory(fileName)).toBe(false);
        expect(isDirectory(path.join(base, "nope"))).toBe(false);
    });

    it("homeDir returns the OS home", () => {
        expect(homeDir()).toBe(os.homedir());
    });

    it("formatPath collapses home only on a path segment boundary", () => {
        expect(formatPath("/home/ham", "/home/ham")).toBe("~");
        expect(formatPath("/home/ham/projects", "/home/ham")).toBe("~/projects");
        expect(formatPath("/home/hamza/projects", "/home/ham")).toBe("/home/hamza/projects");
    });

    it("listDirEntries hides dotfiles by default and includes them when asked", () => {
        expect(listDirEntries(base).map(e => e.name)).toContain("visible");
        expect(listDirEntries(base).map(e => e.name)).not.toContain(".hidden");
        expect(listDirEntries(base, true).map(e => e.name)).toContain(".hidden");
    });

    it("listDirEntries yields [] for missing/unreadable dirs", () => {
        expect(listDirEntries(path.join(base, "nope"))).toEqual([]);
        expect(listDirEntries(fileName)).toEqual([]);
    });

    it("startSystemDirSearch finds nested dirs from a custom root", async () => {
        const nested = path.join(base, "visible", "nested");
        await fs.mkdir(nested, { recursive: true });
        const controller = startSystemDirSearch(() => {}, { root: base, timeBudgetMs: 5000 });
        const found = await controller.done;
        const paths = found.map(d => d.absolutePath);
        expect(paths).toContain(visibleDir);
        expect(paths).toContain(nested);
    });

    it("startSystemDirSearch skips names that would be huge to descend into", async () => {
        // node_modules is still listed as a result but its children are not walked.
        const huge = path.join(visibleDir, "node_modules");
        const deepChild = path.join(huge, "child");
        await fs.mkdir(deepChild, { recursive: true });
        const controller = startSystemDirSearch(() => {}, { root: base, timeBudgetMs: 5000 });
        const paths = (await controller.done).map(d => d.absolutePath);
        expect(paths).toContain(huge);
        expect(paths).not.toContain(deepChild);
    });

    it("startSystemDirSearch respects maxVisited + cancels cleanly", async () => {
        const controller = startSystemDirSearch(() => {}, { root: base, maxVisited: 2, timeBudgetMs: 5000 });
        const found = await controller.done;
        expect(found.length).toBeLessThanOrEqual(3);
        controller.cancel(); // no throw
    });

    it("startSystemDirSearch streams batches progressively", async () => {
        const many = path.join(base, "many");
        await fs.mkdir(many, { recursive: true });
        for (let i = 0; i < 60; i++) {
            await fs.mkdir(path.join(many, `d${i}`), { recursive: true });
        }
        const batches: number[] = [];
        const controller = startSystemDirSearch((batch) => { batches.push(batch.length); }, { root: base, timeBudgetMs: 5000 });
        const found = await controller.done;
        expect(found.length).toBeGreaterThan(50);
        expect(batches.length).toBeGreaterThan(0);
    });
});
