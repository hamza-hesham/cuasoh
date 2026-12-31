import { createHash } from "crypto";
import * as fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { getAllowedPaths, isInside, resolvePhysicalPath } from "../path-safety.js";
import { parseShellCommand } from "./ast.js";
import { checkHardBlocks, findOutsidePaths, isSafePseudoDevice, isStaticallySafeCommand } from "./static-check.js";
import type {
    ExactApprovalRule,
    ParsedShellAnalysis,
    ParsedSimpleCommand,
    SemanticApprovalRule,
    ShellApprovalChoice,
    ShellApprovalRule,
    StaticCheckContext,
} from "./types.js";

export type { ExactApprovalRule, SemanticApprovalRule, ShellApprovalChoice, ShellApprovalRule } from "./types.js";

const SYSTEM_BIN_DIR = /^\/(?:usr\/)?(?:s?bin|lib(?:exec)?)\//;
const RUNTIMES = /^(?:node(?:js)?|tsx|ts-node|python[\d.]*|bash|sh|zsh|dash|ruby|perl|bun|deno|source|\.)$/;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_REFERENCES = 128;

/** Missing candidates are baselines too: creating one must invalidate an approval. */
export function computeFileFingerprint(filePath: string): string {
    let fd: number | undefined;
    try {
        fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) return "__unreadable__";

        const hash = createHash("sha256");
        const buffer = Buffer.alloc(64 * 1024);

        for (let offset = 0; offset < stat.size;) {
            const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
            if (!count) return "__unreadable__";
            hash.update(buffer.subarray(0, count));
            offset += count;
        }

        return hash.digest("hex");
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        return ["ENOENT", "ENOTDIR"].includes(code) ? "__missing__" : "__unreadable__";
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

/** Returns the physical executable, not a basename or a non-executable PATH candidate. */
export function resolveExecutablePath(executable: string, cwd: string, env: Record<string, string> = {}): string {
    const candidates = executable.includes("/")
        ? [executable]
        : (env.PATH ?? process.env.PATH ?? "").split(path.delimiter).map(dir => `${dir || "."}/${executable}`);

    for (const candidate of candidates) {
        try {
            const resolved = resolvePhysicalPath(candidate, cwd);
            fs.accessSync(resolved, fs.constants.X_OK);
            if (fs.statSync(resolved).isFile()) return resolved;
        } catch {
            /* Try the next PATH entry. */
        }
    }

    return "";
}

function boundedRead(file: string): string {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        throw new Error("Reference is not a bounded regular file");
    }
    return fs.readFileSync(file, "utf8");
}

function analysisFor(cmd: ParsedSimpleCommand): ParsedShellAnalysis {
    return {
        source: cmd.raw,
        initialCwd: cmd.cwd!,
        isComplete: true,
        commands: [cmd],
        heredocBodies: [],
        hasCompoundRedirects: false,
    };
}

/** Shared execution-reference discovery. The optional read gate is used by context previews. */
export function getReferencedFiles(analysis: ParsedShellAnalysis, readGate?: (file: string) => boolean): string[] {
    const canRead = readGate ?? (() => true);
    const files = new Set<string>();
    const visited = new Set<string>();

    const add = (raw: string, cwd: string): string => {
        // Preserve symlink/.. semantics; fingerprints are keyed by the original lookup path.
        const file = path.isAbsolute(raw) ? raw : `${cwd}/${raw}`;
        if (files.size >= MAX_REFERENCES && !files.has(file)) {
            throw new Error("Too many execution references");
        }
        files.add(file);
        return file;
    };

    const read = (file: string): string | undefined => {
        if (!canRead(file)) return undefined;
        try {
            return boundedRead(file);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? "";
            if (["ENOENT", "ENOTDIR"].includes(code)) return undefined;
            throw error;
        }
    };

    const visitBody = (body: string, cwd: string, env: Record<string, string>, depth: number) => {
        const sub = parseShellCommand(body, cwd);
        const hasUncertainCommand = sub.commands.some(
            c => c.hasDynamicTokens || c.hasOpaqueWrapper || c.isNested,
        );

        if ((!sub.isComplete || sub.hasCompoundRedirects || hasUncertainCommand) && !readGate) {
            throw new Error("Uncertain indirect execution");
        }

        for (const command of sub.commands) {
            visit({ ...command, env: { ...env, ...command.env } }, depth + 1);
        }
    };

    const visitMakefile = (file: string, cwd: string, env: Record<string, string>, depth: number) => {
        const key = `make:${file}:${cwd}`;
        if (visited.has(key)) return;
        if (depth > 8) throw new Error("Execution reference depth exceeded");
        visited.add(key);

        const content = read(file);
        if (content === undefined) return;

        for (const line of content.split(/\r?\n/)) {
            const include = line.match(/^\s*-?include\s+(.+)$/);
            if (include) {
                for (const name of include[1]!.split(/\s+/)) {
                    if (/[$*?\[\\]/.test(name)) throw new Error("Dynamic make include");
                    visitMakefile(add(name, cwd), cwd, env, depth + 1);
                }
            }

            if (/^\t/.test(line)) {
                visitBody(line.trim().replace(/^[@+\-]+/, ""), cwd, env, depth);
            }
        }
    };

    const visit = (cmd: ParsedSimpleCommand, depth: number) => {
        if (depth > 8) throw new Error("Execution reference depth exceeded");

        const cwd = cmd.cwd;
        if (!cwd) {
            if (readGate) return;
            throw new Error("Unknown execution directory");
        }

        const bin = path.basename(cmd.executable);
        const executable = resolveExecutablePath(cmd.executable, cwd, cmd.env);

        if (executable) {
            let script = false;
            if (canRead(executable)) {
                const fd = fs.openSync(executable, "r");
                try {
                    const header = Buffer.alloc(2);
                    fs.readSync(fd, header, 0, 2, 0);
                    script = header.toString() === "#!";
                } finally {
                    fs.closeSync(fd);
                }
            }

            if (script || !SYSTEM_BIN_DIR.test(executable)) {
                add(executable, cwd);
            }
        }

        let args = cmd.argv;
        let runtime = bin;

        if (["npx", "bunx"].includes(bin) || (bin === "pnpm" && args[0] === "dlx")) {
            const index = args.findIndex((arg, i) => !(bin === "pnpm" && i === 0) && !arg.startsWith("-"));
            runtime = path.basename(args[index] ?? "");
            args = args.slice(index + 1);
        }

        if (RUNTIMES.test(runtime)) {
            for (let i = 0; i < args.length; i++) {
                const arg = args[i]!;
                if (/^(?:-e|-c|-p|--eval|--print)(?:=|$)/.test(arg)) break;

                const load = arg.match(/^(?:-r|--require|--import|--loader|--experimental-loader)(?:=(.*))?$/);
                if (load || /^-r.+/.test(arg)) {
                    let ref = load ? (load[1] ?? args[++i]) : arg.slice(2);
                    if (ref?.startsWith("file:")) ref = fileURLToPath(ref);

                    if (ref) {
                        if (ref.startsWith(".") || path.isAbsolute(ref)) {
                            add(ref, cwd);
                            if (!path.extname(ref)) {
                                for (const suffix of [".js", ".json", ".node", "/index.js", "/package.json"]) {
                                    add(ref + suffix, cwd);
                                }
                            }
                        } else if (!ref.startsWith("node:")) {
                            // Package resolution is not a literal file reference.
                            if (!readGate) throw new Error("Unbound runtime module");
                        }
                    }
                    continue;
                }

                if ([
                    "--conditions",
                    "--inspect-port",
                    "--input-type",
                    "--encoding",
                    "--cwd",
                    "-O",
                    "-o",
                    "-W",
                    "-X",
                    "--check-hash-based-pycs",
                ].includes(arg)) {
                    i++;
                    continue;
                }

                if (arg === "-m" && runtime.startsWith("python")) {
                    const module = args[++i]?.replaceAll(".", "/");
                    if (module) {
                        add(`${module}.py`, cwd);
                        add(`${module}/__main__.py`, cwd);
                        add(`${module}/__init__.py`, cwd);
                    }
                    break;
                }

                if (arg === "run" && ["bun", "deno"].includes(runtime)) continue;
                if (arg === "--") continue;
                if (arg.startsWith("-")) continue;

                if (/^[a-z][a-z\d+.-]*:/i.test(arg)) {
                    if (!readGate) throw new Error("Nonlocal runtime script");
                    break;
                }

                add(arg, cwd);
                if (["node", "nodejs", "tsx", "ts-node", "bun"].includes(runtime) && !path.extname(arg)) {
                    for (const suffix of [".js", ".json", ".node", "/index.js", "/package.json"]) {
                        add(arg + suffix, cwd);
                    }
                }
                break; // Remaining argv belongs to the executed script, not the runtime.
            }

            for (const redirect of cmd.redirects) {
                if (
                    !redirect.isWrite &&
                    !redirect.isHeredoc &&
                    !isSafePseudoDevice(redirect.target) &&
                    !["<&", ">&"].includes(redirect.op)
                ) {
                    add(redirect.target, redirect.cwd ?? cwd);
                }
            }
        }

        if (PACKAGE_MANAGERS.has(bin)) {
            let packageCwd = resolvePhysicalPath(cwd);
            let explicitDirectory = false;
            const rest: string[] = [];

            for (let i = 0; i < cmd.argv.length; i++) {
                const arg = cmd.argv[i]!;
                if (arg === "--") break;

                const directory = arg.match(/^(?:--prefix|--dir|--cwd|--directory)(?:=(.*))?$/);
                if (directory || arg === "-C" || (arg.startsWith("-C") && arg.length > 2)) {
                    const dirArg = directory?.[1] ?? (arg.startsWith("-C") && arg.length > 2 ? arg.slice(2) : cmd.argv[++i]) ?? ".";
                    packageCwd = resolvePhysicalPath(dirArg, cwd);
                    explicitDirectory = true;
                    continue;
                }

                const safeFlags = [
                    "--silent",
                    "-s",
                    "--if-present",
                    "--ignore-scripts",
                    "--offline",
                    "--prefer-offline",
                    "--no-color",
                ];
                if (arg.startsWith("-") && !safeFlags.includes(arg)) {
                    if (!readGate) throw new Error("Unknown package execution option");
                }
                rest.push(arg);
            }

            const first = rest.findIndex(arg => !arg.startsWith("-"));
            const operation = rest[first];
            const scriptName = operation === "run" || operation === "run-script" ? rest[first + 1] : operation;
            const nonScriptCommands = new Set([
                "exec",
                "dlx",
                "install",
                "add",
                "remove",
                "view",
                "info",
                "show",
                "list",
                "ls",
                "why",
                "--version",
            ]);

            if (scriptName && !nonScriptCommands.has(scriptName)) {
                let manifest = add("package.json", packageCwd);
                let content = read(manifest);

                while (content === undefined && !explicitDirectory && path.dirname(packageCwd) !== packageCwd) {
                    packageCwd = path.dirname(packageCwd);
                    manifest = add("package.json", packageCwd);
                    content = read(manifest);
                }

                if (content !== undefined) {
                    const scripts = JSON.parse(content).scripts as Record<string, unknown> | undefined;
                    for (const name of [`pre${scriptName}`, scriptName, `post${scriptName}`]) {
                        const key = `${manifest}#${name}`;
                        if (visited.has(key) || typeof scripts?.[name] !== "string") continue;
                        visited.add(key);

                        const env = {
                            ...cmd.env,
                            PATH: `${packageCwd}/node_modules/.bin${path.delimiter}${cmd.env.PATH ?? process.env.PATH ?? ""}`,
                        };
                        visitBody(scripts[name] as string, packageCwd, env, depth);
                    }
                }
            }
        }

        if (bin === "make" || bin === "gmake") {
            let makeCwd = cwd;
            const makefiles: string[] = [];

            for (let i = 0; i < cmd.argv.length; i++) {
                const arg = cmd.argv[i]!;
                if (arg === "--") break;

                if (arg === "-C" || arg === "--directory") {
                    makeCwd = resolvePhysicalPath(cmd.argv[++i] ?? ".", makeCwd);
                } else if (arg.startsWith("--directory=")) {
                    makeCwd = resolvePhysicalPath(arg.slice(12), makeCwd);
                } else if (arg.startsWith("-C") && arg.length > 2) {
                    makeCwd = resolvePhysicalPath(arg.slice(2), makeCwd);
                } else if (["-f", "--file", "--makefile"].includes(arg)) {
                    makefiles.push(cmd.argv[++i] ?? "");
                } else if (/^--(?:file|makefile)=/.test(arg)) {
                    makefiles.push(arg.slice(arg.indexOf("=") + 1));
                } else if (arg.startsWith("-f") && arg.length > 2) {
                    makefiles.push(arg.slice(2));
                }
            }

            if (makefiles.length) {
                for (const file of makefiles) {
                    visitMakefile(add(file, makeCwd), makeCwd, cmd.env, depth);
                }
            } else {
                for (const name of ["GNUmakefile", "makefile", "Makefile"]) {
                    const file = add(name, makeCwd);
                    if (read(file) !== undefined) {
                        visitMakefile(file, makeCwd, cmd.env, depth);
                        break;
                    }
                }
            }
        }
    };

    for (const cmd of analysis.commands) {
        visit(cmd, 0);
    }

    return [...files];
}

function fromMatch(rule: ExactApprovalRule, root: string, fallback?: string): ParsedSimpleCommand {
    const cwd = rule.match.cwd === "projectRoot"
        ? root
        : resolvePhysicalPath(rule.match.cwd || fallback || root, root);

    return {
        raw: "",
        executable: rule.match.executable,
        argv: rule.match.argv,
        cwd,
        cwdCandidates: [cwd],
        env: rule.match.environmentOverrides,
        redirects: rule.match.redirections.map(r => ({
            op: r.operator,
            target: r.target,
            ...(r.descriptor === undefined ? {} : { descriptor: r.descriptor }),
            isWrite: r.operator.includes(">"),
            isHeredoc: r.operator.startsWith("<<"),
            hasDynamicTokens: false,
            cwd,
            cwdCandidates: [cwd],
        })),
        hasDynamicTokens: false,
        hasOpaqueWrapper: false,
        hasWrapper: false,
        isNested: false,
    };
}

export function bindShellApprovalRule(
    rule: ShellApprovalRule,
    projectRoot: string,
    fallbackCwd?: string,
): ShellApprovalRule {
    if (rule.kind !== "exact") return rule;

    const root = resolvePhysicalPath(projectRoot);
    const cmd = fromMatch(rule, root, fallbackCwd);

    try {
        const files = [
            ...new Set([
                ...rule.bindings.invalidateWhenFilesChange.map(f => (path.isAbsolute(f) ? f : `${root}/${f}`)),
                ...getReferencedFiles(analysisFor(cmd)),
            ]),
        ];

        return {
            ...rule,
            bindings: {
                executable: "resolvedAtApproval",
                resolvedExecutablePath: resolveExecutablePath(cmd.executable, cmd.cwd!, cmd.env),
                invalidateWhenFilesChange: files,
                fileFingerprints: Object.fromEntries(files.map(file => [file, computeFileFingerprint(file)])),
            },
        };
    } catch {
        return {
            ...rule,
            bindings: {
                executable: "resolvedAtApproval",
                invalidateWhenFilesChange: [],
            },
        };
    }
}

export function getOperationId(cmd: ParsedSimpleCommand): string | undefined {
    const bin = cmd.executable;
    if (bin.includes("/")) return undefined;

    if (bin === "git") {
        let i = 0;
        while (cmd.argv[i]?.startsWith("-")) {
            if (["-C", "--git-dir", "--work-tree"].includes(cmd.argv[i]!)) i++;
            i++;
        }
        return cmd.argv[i] ? `git.${cmd.argv[i]}` : undefined;
    }

    if (PACKAGE_MANAGERS.has(bin)) return cmd.argv[0] ? `${bin}.${cmd.argv[0]}` : undefined;
    if (["rg", "grep"].includes(bin)) return "fs.search";
    if (bin === "find") return "find.traverse";
    if (["cat", "head", "tail"].includes(bin)) return "fs.read";
    if (["sort", "uniq", "cut", "tr", "sed", "awk"].includes(bin)) return "fs.filter";
    if (["pwd", "ls", "stat", "file", "tree", "wc", "du", "diff", "cmp", "whoami", "date", "uname", "which", "type"].includes(bin)) {
        return "fs.inspect";
    }
    if (bin === "tsc") return "typecheck.tsc";

    return undefined;
}

export const BUILT_IN_GIT_STATUS_RULE: SemanticApprovalRule = {
    kind: "semantic",
    operation: "git.status",
    decision: "allow",
    lifetime: "session",
    constraints: {
        cwdWithin: "projectRoot",
        positionalPaths: "withinAllowedDirectories",
        environmentOverrides: "none",
        fileOutputRedirections: "none",
    },
    label: "Allow git status for this session",
    scopeDescription: [
        "Statically verified read-only flags and paths only",
        "No environment overrides or file output redirects",
    ],
};

function describeSemanticOperation(operation: string): { label: string; detail: string } {
    switch (operation) {
        case "fs.inspect":
            return {
                label: "Allow directory & file inspection for this session",
                detail: "Read-only inspection commands (ls, stat, tree, du, etc.) within the project",
            };
        case "fs.read":
            return {
                label: "Allow reading files for this session",
                detail: "Read-only file viewing (cat, head, tail) within the project",
            };
        case "fs.search":
            return {
                label: "Allow searching files for this session",
                detail: "Read-only text search (rg, grep) within the project",
            };
        case "fs.filter":
            return {
                label: "Allow text filtering for this session",
                detail: "Read-only text processing (sed, awk, sort, etc.) within the project",
            };
        case "find.traverse":
            return {
                label: "Allow finding files for this session",
                detail: "Read-only directory traversal (find) within the project",
            };
        case "typecheck.tsc":
            return {
                label: "Allow TypeScript typechecking for this session",
                detail: "Read-only tsc checks within the project",
            };
        default: {
            if (operation.startsWith("git.")) {
                const subcmd = operation.slice(4);
                return {
                    label: `Allow git ${subcmd} for this session`,
                    detail: `Read-only git ${subcmd} within the project`,
                };
            }
            const readable = operation.replace(/\./g, " ");
            return {
                label: `Allow read-only ${readable} for this session`,
                detail: `Read-only ${readable} within the project`,
            };
        }
    }
}

function reusable(analysis: ParsedShellAnalysis): boolean {
    return (
        analysis.isComplete &&
        !analysis.hasCompoundRedirects &&
        analysis.commands.length > 0 &&
        analysis.commands.every(
            c =>
                c.cwd !== null &&
                !c.hasDynamicTokens &&
                !c.hasOpaqueWrapper &&
                !c.isNested &&
                !(RUNTIMES.test(path.basename(c.executable)) && (c.pipelineStage ?? 0) > 0) &&
                c.redirects.every(
                    r => !r.isHeredoc && !r.op.startsWith("<<") && !r.hasDynamicTokens && r.cwd !== null,
                ),
        )
    );
}

function semanticMatch(rule: SemanticApprovalRule, cmd: ParsedSimpleCommand, ctx: StaticCheckContext): boolean {
    const cwdTarget = rule.constraints.cwdWithin === "projectRoot"
        ? ctx.projectRoot ?? process.cwd()
        : rule.constraints.cwdWithin;

    const cwdAllowed =
        !rule.constraints.cwdWithin ||
        rule.constraints.cwdWithin === "allowedDirectories" ||
        isInside(cmd.cwd!, cwdTarget!);

    return (
        rule.operation === getOperationId(cmd) &&
        Object.keys(cmd.env).length === 0 &&
        cwdAllowed &&
        isStaticallySafeCommand(cmd, ctx)
    );
}

function canBindExact(cmd: ParsedSimpleCommand): boolean {
    const bin = path.basename(cmd.executable);
    const hasBlockedEnv = Object.keys(cmd.env).some(key =>
        /^(?:NODE_OPTIONS|BASH_ENV|ENV|PYTHONPATH|LD_PRELOAD|LD_LIBRARY_PATH)$/.test(key),
    );
    const isInlineRuntimeEval =
        RUNTIMES.test(bin) && cmd.argv.some(arg => /^(?:-[ecp]|--eval|--print)/.test(arg));
    const isStdinMakefile =
        ["make", "gmake"].includes(bin) &&
        cmd.argv.some(
            (arg, i) =>
                /^(?:-f-|--(?:file|makefile)=-)$/.test(arg) ||
                (arg === "-" && ["-f", "--file", "--makefile"].includes(cmd.argv[i - 1] ?? "")),
        );

    return (
        !cmd.hasWrapper &&
        !(bin.startsWith("python") && cmd.argv.includes("-m")) &&
        !hasBlockedEnv &&
        !isInlineRuntimeEval &&
        !isStdinMakefile
    );
}

function exactMatch(rule: ExactApprovalRule, cmd: ParsedSimpleCommand, ctx: StaticCheckContext): boolean {
    if (
        !canBindExact(cmd) ||
        !rule.bindings?.fileFingerprints ||
        !rule.bindings.resolvedExecutablePath ||
        rule.bindings.executable !== "resolvedAtApproval"
    ) {
        return false;
    }

    const expected = fromMatch(rule, resolvePhysicalPath(ctx.projectRoot ?? process.cwd()));
    const sortedEnv = (env: Record<string, string>) =>
        Object.entries(env).sort(([a], [b]) => a.localeCompare(b));
    const redirects = cmd.redirects.map(r => [r.op, r.descriptor ?? "", r.target]);
    const expectedRedirects = rule.match.redirections.map(r => [r.operator, r.descriptor ?? "", r.target]);

    if (
        cmd.executable !== expected.executable ||
        JSON.stringify(cmd.argv) !== JSON.stringify(expected.argv) ||
        resolvePhysicalPath(cmd.cwd!) !== expected.cwd ||
        JSON.stringify(sortedEnv(cmd.env)) !== JSON.stringify(sortedEnv(expected.env)) ||
        JSON.stringify(redirects) !== JSON.stringify(expectedRedirects) ||
        resolveExecutablePath(cmd.executable, cmd.cwd!, cmd.env) !== rule.bindings.resolvedExecutablePath
    ) {
        return false;
    }

    const files = getReferencedFiles(analysisFor(cmd));
    if (files.some(file => !rule.bindings.invalidateWhenFilesChange.includes(file))) {
        return false;
    }

    return rule.bindings.invalidateWhenFilesChange.every(
        file =>
            Object.hasOwn(rule.bindings.fileFingerprints!, file) &&
            rule.bindings.fileFingerprints![file] !== "__unreadable__" &&
            computeFileFingerprint(file) === rule.bindings.fileFingerprints![file],
    );
}

export function evaluateApprovalRules(
    analysis: ParsedShellAnalysis,
    rules: ShellApprovalRule[] | undefined,
    ctx: StaticCheckContext,
): boolean {
    try {
        if (!rules?.length || !reusable(analysis) || checkHardBlocks(analysis, ctx) || findOutsidePaths(analysis, ctx).length) {
            return false;
        }

        const matchesRule = (cmd: ParsedSimpleCommand) =>
            rules.some(rule => (rule.kind === "semantic" ? semanticMatch(rule, cmd, ctx) : exactMatch(rule, cmd, ctx)));

        return (
            analysis.commands.every(cmd => matchesRule(cmd) || isStaticallySafeCommand(cmd, ctx)) &&
            analysis.commands.some(cmd => matchesRule(cmd))
        );
    } catch {
        return false;
    }
}

export function proposeApprovalChoiceForCommand(
    commandOrAnalysis: string | ParsedShellAnalysis,
    existingRules: ShellApprovalRule[] | undefined,
    ctx: StaticCheckContext = {},
): ShellApprovalChoice | undefined {
    try {
        const root = resolvePhysicalPath(ctx.projectRoot ?? process.cwd());
        const analysis =
            typeof commandOrAnalysis === "string"
                ? parseShellCommand(commandOrAnalysis, ctx.cwd ?? root)
                : commandOrAnalysis;
        const context: StaticCheckContext = {
            ...ctx,
            projectRoot: root,
            allowedPaths: ctx.allowedPaths ?? getAllowedPaths(ctx.allowedDirs, root),
        };

        if (
            !reusable(analysis) ||
            checkHardBlocks(analysis, context) ||
            findOutsidePaths(analysis, context).length ||
            evaluateApprovalRules(analysis, existingRules, context)
        ) {
            return undefined;
        }

        const rules: ShellApprovalRule[] = [];

        for (const cmd of analysis.commands) {
            const alreadyCovered = existingRules?.some(rule =>
                rule.kind === "semantic" ? semanticMatch(rule, cmd, context) : exactMatch(rule, cmd, context),
            );
            if (alreadyCovered) continue;

            const operation = getOperationId(cmd);
            if (operation && semanticMatch({ ...BUILT_IN_GIT_STATUS_RULE, operation }, cmd, context)) {
                rules.push({
                    ...BUILT_IN_GIT_STATUS_RULE,
                    operation,
                    label: describeSemanticOperation(operation).label,
                });
                continue;
            }

            if (!operation && isStaticallySafeCommand(cmd, context)) continue;

            if (!canBindExact(cmd) || !resolveExecutablePath(cmd.executable, cmd.cwd!, cmd.env)) {
                return undefined;
            }

            const rule = bindShellApprovalRule(
                {
                    kind: "exact",
                    decision: "allow",
                    lifetime: "session",
                    match: {
                        executable: cmd.executable,
                        argv: [...cmd.argv],
                        cwd: resolvePhysicalPath(cmd.cwd!) === root ? "projectRoot" : cmd.cwd!,
                        environmentOverrides: { ...cmd.env },
                        redirections: cmd.redirects.map(r => ({
                            operator: r.op,
                            target: r.target,
                            ...(r.descriptor === undefined ? {} : { descriptor: r.descriptor }),
                        })),
                    },
                    bindings: {
                        executable: "resolvedAtApproval",
                        invalidateWhenFilesChange: [],
                    },
                    label: "Allow this exact invocation for this session",
                },
                root,
            );

            if (rule.kind !== "exact" || !exactMatch(rule, cmd, context)) {
                return undefined;
            }
            rules.push(rule);
        }

        if (!rules.length) return undefined;

        const unique = [...new Map(rules.map(rule => [JSON.stringify(rule), rule])).values()];
        return {
            label: unique.length === 1 ? unique[0]!.label! : "Allow these invocations for this session",
            details: unique.map(rule =>
                rule.kind === "semantic"
                    ? describeSemanticOperation(rule.operation).detail
                    : `${rule.match.executable} ${rule.match.argv.join(" ")} (cwd: ${rule.match.cwd}); reapprove when referenced code changes`,
            ),
            rules: unique,
        };
    } catch {
        return undefined;
    }
}
