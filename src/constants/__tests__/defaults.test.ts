import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "../defaults.js";

describe("APP_VERSION", () => {
    it("matches package.json version", () => {
        const pkgPath = path.resolve(process.cwd(), "package.json");
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version: string };
        expect(APP_VERSION).toBe(pkg.version);
    });
});
