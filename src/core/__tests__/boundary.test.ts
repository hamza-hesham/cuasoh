import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import ts from "typescript";

const SRC_ROOT = path.resolve(import.meta.dirname, "../..");

const ENTRYPOINTS = [
    "core/index.ts",
    "tools/setup.ts",
    "tools/registry.ts",
    "headless/index.ts",
    "headless/cli.ts",
];

const FORBIDDEN_PACKAGES = new Set(["react", "ink", "react-devtools-core"]);

function isForbiddenPackage(specifier: string): boolean {
    if (FORBIDDEN_PACKAGES.has(specifier)) return true;
    if (specifier.startsWith("react/") || specifier.startsWith("ink/")) return true;
    if (specifier.startsWith("@inkjs/") || specifier.startsWith("ink-")) return true;
    return false;
}

function extractSpecifiers(filePath: string): string[] {
    const sourceText = fs.readFileSync(filePath, "utf-8");
    const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ESNext, true, kind);
    const specifiers: string[] = [];

    function visit(node: ts.Node) {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
            if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
                specifiers.push(node.moduleSpecifier.text);
            }
        } else if (
            ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length > 0 &&
            ts.isStringLiteral(node.arguments[0]!)
        ) {
            specifiers.push(node.arguments[0]!.text);
        }
        ts.forEachChild(node, visit);
    }

    visit(sf);
    return specifiers;
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
    const baseDir = path.dirname(fromFile);
    const rawTarget = path.resolve(baseDir, specifier);
    const withoutJs = rawTarget.replace(/\.(mjs|cjs|js)$/, "");
    const candidates = [
        rawTarget,
        `${withoutJs}.ts`,
        `${withoutJs}.tsx`,
        path.join(withoutJs, "index.ts"),
        path.join(withoutJs, "index.tsx"),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return path.normalize(candidate);
        }
    }
    return null;
}

function collectGraphViolations(entryRelPath: string): string[] {
    const entryAbs = path.resolve(SRC_ROOT, entryRelPath);
    const visited = new Set<string>();
    const violations: string[] = [];
    const stack: Array<{ file: string; chain: string[] }> = [
        { file: entryAbs, chain: [entryRelPath] },
    ];

    while (stack.length > 0) {
        const current = stack.pop()!;
        if (visited.has(current.file)) continue;
        visited.add(current.file);

        const relCurrent = path.relative(SRC_ROOT, current.file).replaceAll(path.sep, "/");
        if (current.file.endsWith(".tsx")) {
            violations.push(`Reached .tsx module: ${current.chain.join(" -> ")}`);
        }
        if (relCurrent.startsWith("components/")) {
            violations.push(`Reached components/: ${current.chain.join(" -> ")}`);
        }
        if (relCurrent === "state/SessionProvider.tsx" || relCurrent === "state/UIProvider.tsx") {
            violations.push(`Reached UI provider ${relCurrent}: ${current.chain.join(" -> ")}`);
        }

        for (const specifier of extractSpecifiers(current.file)) {
            if (!specifier.startsWith(".")) {
                if (isForbiddenPackage(specifier)) {
                    violations.push(`Imported "${specifier}": ${current.chain.join(" -> ")}`);
                }
                continue;
            }

            const resolved = resolveLocalModule(current.file, specifier);
            if (!resolved) continue;
            const relNext = path.relative(SRC_ROOT, resolved).replaceAll(path.sep, "/");
            if (!visited.has(resolved)) {
                stack.push({ file: resolved, chain: [...current.chain, relNext] });
            }
        }
    }

    return violations;
}

describe("non-UI module graph boundaries", () => {
    it.each(ENTRYPOINTS)(
        "%s has zero transitive React, Ink, or UI provider dependencies",
        (entrypoint) => {
            expect(collectGraphViolations(entrypoint)).toEqual([]);
        }
    );
});
