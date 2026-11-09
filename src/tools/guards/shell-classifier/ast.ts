import path from "path";
import {
    parse,
    forEachChild,
    type ParsedScript,
    type SyntaxNode,
    type Statement,
    type Command,
    type Redirection,
    type Word as UnbashWord,
    type CompoundList,
    type WordPart,
} from "unbash";
import type { ParsedShellAnalysis, ParsedSimpleCommand, ShellRedirect } from "./types.js";

interface Word {
    value: string;
    dynamic: boolean;
}

// null is unknown; [] is unreachable. Public cwdCandidates=[] represents unknown, not unreachable.
type Cwd = string[] | null;
interface Flow {
    ok: Cwd;
    fail: Cwd;
}
interface Scope {
    isNested: boolean;
    pipelineId?: number;
    pipelineStage?: number;
    hasWrapper?: boolean;
}

function merge(a: Cwd, b: Cwd): Cwd {
    if (a === null || b === null) return null;
    const candidates = [...new Set([...a, ...b])];
    return candidates.length <= 64 ? candidates : null;
}

const location = (cwd: Cwd) => ({
    cwd: cwd?.length === 1 ? cwd[0]! : null,
    cwdCandidates: [...(cwd ?? [])],
});

function move(cwd: Cwd, target: Word): Cwd {
    if (cwd?.length === 0) return [];
    if (target.dynamic) return null;
    if (path.isAbsolute(target.value)) return [path.resolve(target.value)];
    return cwd ? [...new Set(cwd.map(base => path.resolve(base, target.value)))] : null;
}

const shellNames = new Set(["sh", "bash", "zsh", "ksh", "dash"]);
const wrapperNames = new Set([
    "env",
    "command",
    "builtin",
    "timeout",
    "nice",
    "ionice",
    "time",
    "stdbuf",
    "setsid",
    "nohup",
    "exec",
    "xargs",
]);

const wrapperOptions: Record<string, [string, string, RegExp?]> = {
    command: ["-p", ""],
    builtin: ["", ""],
    timeout: [
        "--preserve-status --foreground -v --verbose",
        "-k -s --kill-after --signal",
        /^--(?:kill-after|signal)=.+$/,
    ],
    nice: ["", "-n --adjustment", /^(?:-n.+|--adjustment=.+|-\d+)$/],
    ionice: ["-t --ignore", "-c -n --class --classdata", /^--(?:class|classdata)=.+$/],
    time: ["-p", ""],
    setsid: ["-w -c -f --wait --ctty --fork", ""],
    stdbuf: [
        "",
        "-i -o -e --input --output --error",
        /^(?:-[ioe].+|--(?:input|output|error)=.+)$/,
    ],
    nohup: ["", ""],
    exec: ["-c -l", "-a"],
    xargs: [
        "-0 -r -t -p -x --null --no-run-if-empty",
        "-n -I -i -L -l -P -s -d -a -E -e",
    ],
};

const listed = (list: string, value: string): boolean => list.split(" ").includes(value);

function decodeWord(node: UnbashWord | undefined | null): Word {
    if (!node) return { value: "", dynamic: false };
    let dynamic = false;
    const hasLineContinuation = /\\\r?\n/.test(node.text);

    function decodePart(p: WordPart | any): string {
        if (!p) return "";
        switch (p.type) {
            case "SingleQuoted":
                return p.value;
            case "AnsiCQuoted":
                return p.value;
            case "LocaleString":
                dynamic = true;
                return p.text.slice(2, -1);
            case "DoubleQuoted": {
                let str = "";
                for (const child of p.parts || []) {
                    if (child.type === "Literal") {
                        str += child.value;
                    } else {
                        dynamic = true;
                        str += child.text;
                    }
                }
                return str;
            }
            case "Literal": {
                const text = p.text;
                let val = "";
                for (let i = 0; i < text.length; i++) {
                    const c = text[i]!;
                    if (c === "\\" && i + 1 < text.length) {
                        const next = text[++i];
                        if (next !== "\n") val += next;
                    } else {
                        if (/[\*?\[{}~$`]/.test(c)) dynamic = true;
                        val += c;
                    }
                }
                return val;
            }
            default:
                dynamic = true;
                return p.text ?? "";
        }
    }

    let value = "";
    if (node.parts && node.parts.length > 0) {
        for (const p of node.parts) {
            value += decodePart(p);
        }
    } else {
        value = decodePart({ type: "Literal", text: node.text, value: node.value });
    }

    return { value, dynamic: dynamic || hasLineContinuation };
}

function unwrap(words: Word[], env: Record<string, string>, origin: Cwd) {
    let index = 0,
        cwd = origin,
        hasWrapper = false,
        hasOpaqueWrapper = false,
        affectsParent = true;

    while (words[index] && !words[index]!.dynamic && wrapperNames.has(words[index]!.value)) {
        const name = words[index]!.value,
            start = index++;
        hasWrapper = true;
        if (
            name === "command" &&
            words
                .slice(index)
                .some(
                    (w, i, rest) =>
                        !w.dynamic &&
                        /^-[pvV]+$/.test(w.value) &&
                        /[vV]/.test(w.value) &&
                        rest.slice(0, i).every(v => !v.dynamic && /^-[pvV]+$/.test(v.value))
                )
        ) {
            index = start;
            break;
        }
        if (name !== "command" && name !== "builtin") affectsParent = false;
        if (["nohup", "exec", "xargs"].includes(name)) hasOpaqueWrapper = true;
        let chdir: Word | undefined,
            invalid = false;
        while (index < words.length) {
            const w = words[index]!,
                value = w.value;
            if (w.dynamic) {
                invalid = true;
                break;
            }
            if (value === "--") {
                index++;
                if (name === "env")
                    while (
                        words[index] &&
                        !words[index]!.dynamic &&
                        /^[A-Za-z_][A-Za-z_0-9]*=/.test(words[index]!.value)
                    ) {
                        const assignment = words[index++]!.value,
                            eq = assignment.indexOf("=");
                        env[assignment.slice(0, eq)] = assignment.slice(eq + 1);
                    }
                break;
            }
            if (name === "env") {
                if (/^[A-Za-z_][A-Za-z_0-9]*=/.test(value)) {
                    const eq = value.indexOf("=");
                    env[value.slice(0, eq)] = value.slice(eq + 1);
                    index++;
                    continue;
                }
                if (value === "-C" || value === "--chdir") {
                    chdir = words[++index];
                    index++;
                    if (!chdir) invalid = true;
                    continue;
                }
                if (/^(?:-C.|--chdir=)/.test(value)) {
                    chdir = { ...w, value: value.replace(/^(?:-C|--chdir=)/, "") };
                    index++;
                    continue;
                }
                if (["-", "-i", "--ignore-environment"].includes(value)) {
                    hasOpaqueWrapper = true;
                    index++;
                    continue;
                }
                if (value === "-u" || value === "--unset") {
                    hasOpaqueWrapper = true;
                    index++;
                    if (!words[index] || words[index]!.dynamic) invalid = true;
                    index++;
                    continue;
                }
                if (value.startsWith("--unset=")) {
                    hasOpaqueWrapper = true;
                    index++;
                    continue;
                }
                if (value.startsWith("-")) invalid = true;
                break;
            }
            if (!value.startsWith("-")) break;
            if (value === "--help" || value === "--version") {
                index = start;
                break;
            }
            const [flags, values, attached] = wrapperOptions[name]!;
            if (listed(flags, value) || attached?.test(value)) index++;
            else if (listed(values, value)) {
                index++;
                if (!words[index] || words[index]!.dynamic) invalid = true;
                index++;
            } else {
                invalid = true;
                break;
            }
        }
        if (index === start) break;
        if (name === "timeout") {
            const duration = words[index++];
            if (
                !duration ||
                duration.dynamic ||
                !/^(?:\d+(?:\.\d*)?|\.\d+)[smhd]?$/.test(duration.value)
            )
                invalid = true;
        }
        if (invalid || !words[index]) {
            hasOpaqueWrapper ||= invalid;
            index = start;
            break;
        }
        if (chdir) {
            // env uses physical chdir: lexical normalization across '..' can erase symlinks.
            cwd = /(?:^|\/)\.\.(?:\/|$)/.test(chdir.value) ? null : move(cwd, chdir);
            hasOpaqueWrapper ||= chdir.dynamic;
        }
    }
    return { words: words.slice(index), cwd, hasWrapper, hasOpaqueWrapper, affectsParent };
}

function shellInput(argv: string[]): { codeIndex?: number; stdin: boolean } {
    let stdin = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "--help" || arg === "--version") return { stdin: false };
        if (arg === "--") return { stdin: !argv[i + 1] || argv[i + 1] === "-" };
        if (/^-[^-]*c/.test(arg)) return { codeIndex: i + 1, stdin: false };
        if (/^-[^-]*s/.test(arg)) {
            stdin = true;
            continue;
        }
        if (["-o", "+o", "-O", "+O", "--rcfile", "--init-file"].includes(arg)) {
            i++;
            continue;
        }
        if (arg === "-") return { stdin: true };
        if (!/^[+-]/.test(arg)) return { stdin };
    }
    return { stdin: true };
}

export function parseShellCommand(
    command: string,
    initialCwd: string = process.cwd()
): ParsedShellAnalysis {
    const result: ParsedShellAnalysis = {
        source: command,
        initialCwd: path.resolve(initialCwd),
        isComplete: true,
        commands: [],
        heredocBodies: [],
        hasCompoundRedirects: false,
    };
    let pipelineId = 0,
        depth = 0;
    const nextPipelineStage = new Map<number, number>();
    const both = (cwd: Cwd): Flow => ({ ok: cwd, fail: cwd });

    const nested = (node: SyntaxNode | any, cwd: Cwd, scope: Scope): void => {
        if (!node || typeof node !== "object") return;
        if (
            node.type === "CommandExpansion" ||
            node.type === "ProcessSubstitution" ||
            node.type === "ArithmeticCommandExpansion"
        ) {
            if (node.script) {
                sequence(node.script.commands, cwd, { isNested: true });
            }
        } else {
            forEachChild(node, child => nested(child, cwd, scope));
        }
    };

    const analyze = (source: string, cwd: Cwd, scope: Scope): void => {
        if (++depth > 40) {
            result.isComplete = false;
            depth--;
            return;
        }
        let tree: ParsedScript | null = null;
        try {
            tree = parse(source);
        } catch {
            result.isComplete = false;
            depth--;
            return;
        }
        if (!tree) {
            result.isComplete = false;
        } else {
            if (tree.errors && tree.errors.length > 0) result.isComplete = false;
            sequence(tree.commands, cwd, scope);
        }
        depth--;
    };

    const redirect = (r: Redirection, cwd: Cwd, scope: Scope): ShellRedirect => {
        const isHeredoc = r.type === "HereDoc" || r.type === "HereString";
        const op = r.operator;
        let descriptor: string | undefined;
        if (r.descriptor) {
            descriptor =
                r.descriptor.type === "FileDescriptor"
                    ? String(r.descriptor.value)
                    : r.descriptor.name;
        }
        let target = { value: "", dynamic: false };
        if (r.type === "Redirect" || r.type === "HereString") {
            if (r.target) {
                target = decodeWord(r.target);
                nested(r.target, cwd, scope);
            }
        }
        const isWrite = (/[>]/.test(op) && !isHeredoc) || op === "<>";
        const redir: ShellRedirect = {
            op,
            target: target.value,
            isWrite,
            isHeredoc,
            hasDynamicTokens: target.dynamic,
            ...location(cwd),
            ...(descriptor ? { descriptor } : {}),
        };
        if (r.type === "HereDoc") {
            redir.quoted = r.delimiter?.quoted ?? false;
            redir.target = r.delimiter?.value ?? "";
            const rawBody = r.body?.text ?? "";
            redir.body = op === "<<-" ? rawBody.replace(/^\t+/gm, "") : rawBody;
            redir.hasDynamicTokens =
                !redir.quoted &&
                (!!(r.body?.parts && r.body.parts.some((p: WordPart) => p.type !== "Literal")) ||
                    /[$`]/.test(redir.body));
            if (!redir.quoted && r.body) {
                nested(r.body, cwd, scope);
            }
            if (!r.closing) {
                result.isComplete = false;
            }
        } else if (r.type === "HereString") {
            redir.body = target.value;
            redir.quoted = false;
        }
        return redir;
    };

    const bodyMetadata = new Map<ShellRedirect, ParsedShellAnalysis["heredocBodies"][number]>();
    const parsedInputs = new Set<ShellRedirect>();
    const recordHeredocs = (cmd: ParsedSimpleCommand): void => {
        const name = path.basename(cmd.executable);
        const input = shellNames.has(name) ? shellInput(cmd.argv) : { stdin: false };
        const stdinRedirect = cmd.redirects
            .filter(r => (!r.descriptor || r.descriptor === "0") && r.op.startsWith("<"))
            .at(-1);
        const heredocs = cmd.redirects.filter(r => r.isHeredoc);
        if (heredocs.length > 1) {
            result.isComplete = false;
        }
        for (const r of heredocs) {
            let metadata = bodyMetadata.get(r);
            if (!metadata) {
                metadata = { body: r.body ?? "", quoted: r.quoted ?? false };
                bodyMetadata.set(r, metadata);
                result.heredocBodies.push(metadata);
            }
            if (input.stdin && r === stdinRedirect) {
                metadata.interpreter = name;
                if (!parsedInputs.has(r)) {
                    parsedInputs.add(r);
                    analyze(
                        r.body ?? "",
                        cmd.cwd ? [cmd.cwd] : cmd.cwdCandidates.length ? cmd.cwdCandidates : null,
                        {
                            isNested: true,
                            ...(cmd.pipelineId !== undefined
                                ? { pipelineId: cmd.pipelineId, pipelineStage: cmd.pipelineStage! }
                                : {}),
                        }
                    );
                }
            }
        }
    };

    const simple = (
        cmdNode: Command,
        cwd: Cwd,
        scope: Scope,
        attachedRedirects: Redirection[] = [],
        rawNode: any = cmdNode
    ): Flow => {
        const redirectNodes = [...attachedRedirects, ...(cmdNode.redirects || [])];
        const rawText = command.slice(rawNode.pos, rawNode.end);

        const argNodes: UnbashWord[] = [];
        if (cmdNode.name) argNodes.push(cmdNode.name);
        for (const arg of cmdNode.args || []) {
            if (arg.type === "Word") argNodes.push(arg);
        }

        if (argNodes.length === 0) {
            nested(cmdNode, cwd, scope);
            result.isComplete = false;
            return both(cwd);
        }

        const words: Word[] = [];
        for (const arg of argNodes) {
            const w = decodeWord(arg);
            words.push(w);
            nested(arg, cwd, scope);
        }

        const env: Record<string, string> = Object.create(null);
        let dynamic = /\\\r?\n/.test(rawText) || words.some(w => w.dynamic);
        for (const prefix of cmdNode.prefix || []) {
            if (prefix.type === "Assignment") {
                const name = prefix.name;
                let val = "";
                if (prefix.value && prefix.value.type === "Word") {
                    const w = decodeWord(prefix.value);
                    val = w.value;
                    dynamic ||= w.dynamic;
                }
                env[name] = val;
                nested(prefix, cwd, scope);
            }
        }

        const unwrapped = unwrap(words, env, cwd);
        const redirects = redirectNodes.map(r => redirect(r, cwd, scope));
        const [executable, ...argv] = unwrapped.words;
        const cmd: ParsedSimpleCommand = {
            raw: rawText,
            executable: executable?.value ?? "",
            argv: argv.map(w => w.value),
            env,
            ...location(unwrapped.cwd),
            redirects,
            hasDynamicTokens: dynamic || redirects.some(r => r.hasDynamicTokens),
            hasOpaqueWrapper: unwrapped.hasOpaqueWrapper,
            hasWrapper: unwrapped.hasWrapper || !!scope.hasWrapper,
            ...scope,
        };
        result.commands.push(cmd);
        if (cmd.hasOpaqueWrapper) result.isComplete = false;
        const name = path.basename(cmd.executable);
        const input = shellNames.has(name) ? shellInput(cmd.argv) : { stdin: false };
        if (input.codeIndex !== undefined) {
            const code = argv[input.codeIndex];
            if (!code || code.dynamic) result.isComplete = false;
            else analyze(code.value, unwrapped.cwd, { ...scope, isNested: true });
        }
        recordHeredocs(cmd);
        if (cmd.executable === "cd" && unwrapped.affectsParent) {
            let index = 0,
                physical = false;
            while (argv[index] && ["-L", "-P", "-e"].includes(argv[index]!.value)) {
                if (argv[index]!.value !== "-e") physical = argv[index]!.value === "-P";
                index++;
            }
            const endOptions = argv[index]?.value === "--";
            if (endOptions) index++;
            const target = argv[index];
            const next =
                !target ||
                physical ||
                (!endOptions && target.value.startsWith("-")) ||
                argv.length !== index + 1 ||
                dynamic ||
                Object.hasOwn(env, "CDPATH")
                    ? null
                    : move(cwd, target);
            return { ok: next, fail: cwd };
        }
        if (["eval", "source", ".", "pushd", "popd"].includes(cmd.executable)) {
            result.isComplete = false;
            return both(null);
        }
        if (!redirects.length && !dynamic && !cmd.hasWrapper) {
            if (["true", ":"].includes(cmd.executable)) return { ok: cwd, fail: [] };
            if (cmd.executable === "false") return { ok: [], fail: cwd };
        }
        return both(cwd);
    };

    const sequence = (statements: readonly Statement[], cwd: Cwd, scope: Scope): Flow => {
        let flow: Flow = { ok: cwd, fail: [] };
        for (const stmt of statements) {
            const before = merge(flow.ok, flow.fail);
            if (stmt.background) {
                result.isComplete = false;
                visit(stmt.command, before, { ...scope, isNested: true });
                flow = { ok: before, fail: [] };
            } else {
                flow = visit(stmt.command, before, scope);
            }
        }
        return flow;
    };

    const visit = (node: SyntaxNode | any, cwd: Cwd, scope: Scope): Flow => {
        if (!node) return both(cwd);
        switch (node.type) {
            case "Script":
            case "CompoundList":
                return sequence(node.commands, cwd, scope);
            case "Statement":
                if (node.background) {
                    result.isComplete = false;
                    visit(node.command, cwd, { ...scope, isNested: true });
                    return { ok: cwd, fail: [] };
                }
                return visit(node.command, cwd, scope);
            case "BraceGroup":
                return sequence(node.body.commands, cwd, scope);
            case "Subshell":
                sequence(node.body.commands, cwd, { ...scope, isNested: true });
                return both(cwd);
            case "AndOr": {
                let flow = node.commands[0] ? visit(node.commands[0], cwd, scope) : both(cwd);
                for (let i = 1; i < node.commands.length; i++) {
                    const op = node.operators[i - 1];
                    const right = node.commands[i]!;
                    if (op === "&&") {
                        const f = visit(right, flow.ok, scope);
                        flow = { ok: f.ok, fail: merge(flow.fail, f.fail) };
                    } else if (op === "||") {
                        const f = visit(right, flow.fail, scope);
                        flow = { ok: merge(flow.ok, f.ok), fail: f.fail };
                    } else {
                        result.isComplete = false;
                        flow = visit(right, merge(flow.ok, flow.fail), scope);
                    }
                }
                return flow;
            }
            case "Pipeline": {
                const hasTimePrefix = !!(
                    node.prefixes && node.prefixes.some((p: any) => p.type === "Time")
                );
                const pipelineScope: Scope = {
                    ...scope,
                    hasWrapper: scope.hasWrapper || hasTimePrefix,
                };
                const isSingle =
                    node.commands.length === 1 &&
                    (!node.operators || node.operators.length === 0);
                if (isSingle) {
                    let flow = visit(node.commands[0]!, cwd, pipelineScope);
                    if (node.prefixes && node.prefixes.some((p: any) => p.type === "Negation")) {
                        flow = { ok: flow.fail, fail: flow.ok };
                    }
                    return flow;
                }
                const id = scope.pipelineId ?? pipelineId++;
                for (const stage of node.commands) {
                    const position = nextPipelineStage.get(id) ?? 0;
                    nextPipelineStage.set(id, position + 1);
                    visit(stage, cwd, {
                        ...pipelineScope,
                        pipelineId: id,
                        pipelineStage: position,
                    });
                }
                return both(cwd);
            }
            case "Redirected": {
                if (node.command.type === "Command") {
                    return simple(node.command, cwd, scope, node.redirects, node);
                }
                result.hasCompoundRedirects = true;
                const inherited: ShellRedirect[] = node.redirects.map((r: Redirection) =>
                    redirect(r, cwd, scope)
                );
                const start = result.commands.length;
                const flow = node.command ? visit(node.command, cwd, scope) : both(cwd);
                if (result.commands.length === start) {
                    result.commands.push({
                        raw: command.slice(node.pos, node.end),
                        executable: "",
                        argv: [],
                        env: {},
                        ...location(cwd),
                        redirects: [],
                        hasDynamicTokens: false,
                        hasOpaqueWrapper: false,
                        hasWrapper: false,
                        ...scope,
                    });
                }
                for (const cmd of result.commands.slice(start)) {
                    cmd.redirects.unshift(...inherited);
                    cmd.hasDynamicTokens ||= inherited.some(r => r.hasDynamicTokens);
                    recordHeredocs(cmd);
                }
                return { ok: flow.ok, fail: merge(cwd, flow.fail) };
            }
            case "Command":
                return simple(node, cwd, scope);
        }

        // Unsupported control flow is never approved, but its contained commands still reach hard blocks.
        result.isComplete = false;
        forEachChild(node, child => {
            visit(child, null, { ...scope, isNested: true });
        });
        return both(null);
    };

    try {
        analyze(command, [result.initialCwd], { isNested: false });
    } catch {
        result.isComplete = false;
    }
    return result;
}

export function stripShellComments(command: string): string {
    let ast: ParsedScript | undefined;
    try {
        ast = parse(command);
    } catch {
        return command;
    }

    const heredocRanges: [number, number][] = [];
    if (ast) {
        const collectHeredocs = (node: any) => {
            if (!node || typeof node !== "object") return;
            if (node.type === "HereDoc" && node.body) {
                heredocRanges.push([node.body.pos, node.body.end]);
            }
            forEachChild(node, collectHeredocs);
        };
        collectHeredocs(ast);
    }

    const inHeredoc = (pos: number) =>
        heredocRanges.some(([start, end]) => pos >= start && pos < end);

    const comments: { start: number; end: number }[] = [];
    let i = 0;
    const len = command.length;

    while (i < len) {
        if (inHeredoc(i)) {
            i++;
            continue;
        }

        const c = command[i];

        // Single quote
        if (c === "'") {
            i++;
            while (i < len && command[i] !== "'") i++;
            if (i < len) i++;
            continue;
        }

        // ANSI C quoting: $'...'
        if (c === "$" && i + 1 < len && command[i + 1] === "'") {
            i += 2;
            while (i < len) {
                if (command[i] === "\\") {
                    i += 2;
                } else if (command[i] === "'") {
                    i++;
                    break;
                } else {
                    i++;
                }
            }
            continue;
        }

        // Double quote: "..."
        if (c === '"') {
            i++;
            while (i < len) {
                if (command[i] === "\\") {
                    i += 2;
                } else if (command[i] === '"') {
                    i++;
                    break;
                } else {
                    i++;
                }
            }
            continue;
        }

        // Backslash escape
        if (c === "\\") {
            i += 2;
            continue;
        }

        // Check for comment start
        if (c === "#") {
            const prev = i === 0 ? " " : command[i - 1];
            if (/[\s;&|({]/.test(prev!)) {
                const start = i;
                while (i < len && command[i] !== "\n") i++;
                comments.push({ start, end: i });
                continue;
            }
        }

        i++;
    }

    let output = command;
    for (const comment of comments.reverse()) {
        output =
            output.slice(0, comment.start) +
            " ".repeat(comment.end - comment.start) +
            output.slice(comment.end);
    }
    return output;
}
