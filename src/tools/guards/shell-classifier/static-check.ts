import fs from "fs";
import os from "os";
import path from "path";
import { getAllowedPaths, isInside, resolvePhysicalPath } from "../path-safety.js";
import { parseShellCommand } from "./ast.js";
import type {
    ParsedShellAnalysis,
    ParsedSimpleCommand,
    ShellRedirect,
    RiskCategory,
    StaticCheckContext,
    StaticClassificationResult,
} from "./types.js";

type OperandKind =
    "files"
    | "none"
    | "explicit"
    | "search"
    | "script"
    | "interpreter"
    | "find"
    | "git"
    | "mode";

interface PathSpec {
    operands: OperandKind;
    flags?: string;
    values?: string;
    files?: string;
    safeFiles?: string;
    writes?: string;
    extraValues?: string;
    safe?: boolean;
}

const words = (value = ""): string[] => value.split(/\s+/).filter(Boolean);

const has = (list: string | undefined, value: string): boolean => words(list).includes(value);

const searchValues = "-e --regexp -A --after-context -B --before-context -C --context -m --max-count --include --exclude --exclude-dir --color";

const searchFiles = "-f --file --ignore-file --exclude-from";

// File-valued options are tracked even when they are not approved for the static fast path.
const COMMAND_PATH_SPEC: Record<string, PathSpec> = {
    pwd: { operands: "none", flags: "-L -P", safe: true },
    whoami: { operands: "none", flags: "--version --help", safe: true },
    true: { operands: "none", safe: true },
    false: { operands: "none", safe: true },
    echo: { operands: "none", flags: "-n -e -E", safe: true },
    printf: { operands: "none", safe: true },
    uname: { operands: "none", flags: "-a -s -n -r -v -m -p -i -o --all --kernel-name --nodename --kernel-release --kernel-version --machine --processor --hardware-platform --operating-system", safe: true },
    date: { operands: "none", flags: "-u --utc -R --rfc-email -I --iso-8601", values: "-d --date", extraValues: "-s --set", files: "-f --file -r --reference", safe: true },
    which: { operands: "none", flags: "-a --all", safe: true },
    type: { operands: "none", flags: "-a -f -p -P -t", safe: true },

    cd: { operands: "files", flags: "-L -P", safe: true },
    ls: { operands: "files", flags: "-a -A -l -h -d -F -p -i -s -n -g -o -t -r -S -U -1 -C -x -m -b -q -Q -N --all --almost-all --directory --human-readable --numeric-uid-gid --full-time --group-directories-first", values: "--color --sort --time --time-style --format --quoting-style --block-size -I --ignore -w --width -T --tabsize", safe: true },
    cat: { operands: "files", flags: "-A -b -e -E -n -s -t -T -u -v --number --number-nonblank --squeeze-blank --show-all --show-ends --show-tabs --show-nonprinting", safe: true },
    tac: { operands: "files", flags: "-b -r", values: "-s --separator", safe: true },
    head: { operands: "files", flags: "-q -v -z --quiet --silent --verbose --zero-terminated", values: "-n --lines -c --bytes", safe: true },
    tail: { operands: "files", flags: "-q -v -z --quiet --silent --verbose --zero-terminated", values: "-n --lines -c --bytes", safe: true },
    wc: { operands: "files", flags: "-l -w -c -m -L --lines --words --bytes --chars --max-line-length", files: "--files0-from", safe: true },
    stat: { operands: "files", flags: "-L -f -t --dereference --file-system --terse", values: "-c --format --printf", safe: true },
    file: { operands: "files", flags: "-b -h -i -L -N -n -p -r --brief --mime --mime-type --mime-encoding --no-dereference --dereference --raw", values: "-F --separator -e --exclude -P --parameter", files: "-f --files-from -m --magic-file", safe: true },
    tree: { operands: "files", flags: "-a -d -f -i -p -s -h -u -g -n -C -F -Q -N --dirsfirst --noreport --inodes --device", values: "-L -I -P --charset --filelimit --sort", files: "-o", writes: "-o", safe: true },

    sort: { operands: "files", flags: "-b -d -f -g -h -i -M -n -r -s -u -V -z -c -C -m --ignore-leading-blanks --dictionary-order --ignore-case --general-numeric-sort --human-numeric-sort --ignore-nonprinting --month-sort --numeric-sort --reverse --stable --unique --version-sort --zero-terminated --check --merge", values: "-k --key -t --field-separator --sort", extraValues: "-S --buffer-size --parallel --batch-size --compress-program", files: "-o --output -T --temporary-directory --files0-from --random-source", writes: "-o --output", safe: true },
    uniq: { operands: "files", flags: "-c -d -D -u -i -z --count --repeated --unique --ignore-case --zero-terminated", values: "-f --skip-fields -s --skip-chars -w --check-chars --group", safe: true },
    cut: { operands: "files", flags: "-n -s -z --complement --only-delimited --zero-terminated", values: "-b --bytes -c --characters -f --fields -d --delimiter --output-delimiter", safe: true },
    tr: { operands: "none", flags: "-c -C -d -s -t --complement --delete --squeeze-repeats --truncate-set1", safe: true },

    du: { operands: "files", flags: "-a -h -s -c -k -m -P -x", values: "-d --max-depth -B --block-size --exclude -t --threshold", files: "--files0-from -X --exclude-from", safe: true },
    diff: { operands: "files", flags: "-u -r -N -a -q -w -b -B -i --brief --recursive --new-file --text", values: "-I --ignore-matching-lines -L --label -U --unified -C --context -W --width --line-format --old-line-format --new-line-format --unchanged-line-format", files: "--from-file --to-file -X --exclude-from", safeFiles: "--from-file --to-file -X --exclude-from", safe: true },
    cmp: { operands: "files", flags: "-b -l -s", values: "-i --ignore-initial -n --bytes", safe: true },
    comm: { operands: "files", flags: "-1 -2 -3 --check-order --nocheck-order -z", values: "--output-delimiter", safe: true },

    nl: { operands: "files", values: "-b --body-numbering -d --section-delimiter -f --footer-numbering -h --header-numbering -i --line-increment -l --join-blank-lines -n --number-format -s --number-separator -v --starting-line-number -w --number-width", safe: true },
    od: { operands: "files", flags: "-v", values: "-A --address-radix -j --skip-bytes -N --read-bytes -t --format -w --width", safe: true },
    xxd: { operands: "files", flags: "-p -i -u", values: "-c -g -l -s -o", safe: true },
    paste: { operands: "files", flags: "-s -z", values: "-d --delimiters", safe: true },
    join: { operands: "files", flags: "-i --ignore-case --header -z", values: "-1 -2 -j -a -v -e -o -t", safe: true },
    realpath: { operands: "files", flags: "-e -m -q -s -z --canonicalize-existing --canonicalize-missing --quiet --strip --zero", safe: true },
    readlink: { operands: "files", flags: "-f -e -m -n -q -s -v -z", safe: true },

    grep: { operands: "search", flags: "-r --recursive -n --line-number -i --ignore-case -v --invert-match -F --fixed-strings -E --extended-regexp -P --perl-regexp -w --word-regexp -x --line-regexp -c --count -l --files-with-matches -L --files-without-match -H --with-filename -h --no-filename -o --only-matching -q --quiet -s --no-messages -I", values: searchValues, files: searchFiles, safeFiles: "-f --file --exclude-from", safe: true },
    rg: { operands: "search", flags: "-n -N -i -s -S -F -w -x -v -c -l -H -I -o -q -P -U -u --line-number --no-line-number --ignore-case --case-sensitive --smart-case --fixed-strings --word-regexp --line-regexp --invert-match --count --files-with-matches --files-without-match --files --vimgrep --with-filename --no-filename --only-matching --quiet --hidden --no-ignore --pcre2 --multiline --stats --heading --no-heading", values: `${searchValues} -g --glob --iglob -t --type -T --type-not --max-depth --max-filesize --encoding --engine --sort --sortr`, files: searchFiles, safeFiles: searchFiles, safe: true },

    sed: { operands: "script", flags: "-n -E -r -s -z --quiet --silent --regexp-extended", values: "-e --expression", files: "-f --file" },
    awk: { operands: "script", values: "-v -F --field-separator --assign", files: "-f --file --include -i" },
    find: { operands: "find", flags: "-P -depth -empty -prune -print -print0 -ls -quit -true -false -and -a -or -o -not -xdev -mount -daystart -noleaf -warn -nowarn -nogroup -nouser -executable -readable -writable", values: "-name -iname -path -ipath -wholename -iwholename -regex -iregex -type -maxdepth -mindepth -size -mtime -mmin -atime -amin -ctime -cmin -perm -user -group -uid -gid -links -inum -lname -ilname -printf -fstype -used", files: "-newer -anewer -cnewer -samefile -fprint -fprint0 -fprintf -fls", safeFiles: "-newer -anewer -cnewer -samefile", writes: "-fprint -fprint0 -fprintf -fls", safe: true },
    git: { operands: "git", flags: "--no-pager -P --no-optional-locks --no-replace-objects", values: "--grep --grep-reflog --author --committer --format --pretty --date --since --until --after --before --encoding -n --max-count --skip -G -S -U --unified -C -M --word-diff-regex --diff-filter --src-prefix --dst-prefix --line-prefix -x --exclude -L", extraValues: "-c --config-env --exec --upload-pack --receive-pack", files: "--contents -X --exclude-from --output -o -O --order-file --git-dir --work-tree --exec-path --pathspec-from-file --file -f", writes: "--output -o" },
    tsc: { operands: "files", flags: "--noEmit --pretty --strict --skipLibCheck --isolatedModules --esModuleInterop --allowJs --checkJs --noImplicitAny --noUnusedLocals --noUnusedParameters --exactOptionalPropertyTypes --noUncheckedIndexedAccess", values: "--target --module --moduleResolution", files: "-p --project", safeFiles: "-p --project", safe: true },

    node: { operands: "interpreter", flags: "-v --version --no-warnings --trace-warnings", extraValues: "-e --eval -p --print --input-type", files: "-r --require --import --loader --experimental-loader" },
    python: { operands: "interpreter", flags: "-V -VV --version -I -B -u", extraValues: "-c -m -X -W" },
    bash: { operands: "interpreter", flags: "--version -s -n -v", extraValues: "-c -o +o -O +O", files: "--rcfile --init-file" },
    npm: { operands: "explicit", files: "--prefix --cache --userconfig --globalconfig --script-shell" },
    npx: { operands: "explicit", extraValues: "-c --call -p --package --node-options", files: "--prefix --cache --userconfig" },

    mkdir: { operands: "files", flags: "-p -v --parents --verbose", values: "-m --mode" },
    touch: { operands: "files", flags: "-a -c -m", values: "-d --date -t", files: "-r --reference" },
    cp: { operands: "files", flags: "-r -R -p -a -L -v -P -n -f -T --no-target-directory", files: "-t --target-directory" },
    mv: { operands: "files", flags: "-f -i -n -v -u -T --no-target-directory", files: "-t --target-directory" },
    ln: { operands: "files", flags: "-s -f -n -v -r -T", files: "-t --target-directory" },
    install: { operands: "files", flags: "-D -d -p -v", values: "-m --mode -o --owner -g --group", files: "-t --target-directory" },
    chmod: { operands: "mode", flags: "-R -f -v -c", files: "--reference" },
    chown: { operands: "mode", flags: "-R -f -v -c -h", files: "--reference", extraValues: "--from" },
    chgrp: { operands: "mode", flags: "-R -f -v -c -h", files: "--reference" },
    rm: { operands: "files", flags: "-r -R -f -d -v --recursive --force --dir --verbose" },
    rmdir: { operands: "files", flags: "-p -v --parents --verbose" },
    unlink: { operands: "files" },
    tee: { operands: "files", flags: "-a -i --append --ignore-interrupts" },
    truncate: { operands: "files", values: "-s --size", files: "-r --reference" },
    shred: { operands: "files", flags: "-u -z -v -f", values: "-n --iterations -s --size" },
    dd: { operands: "none" },
};

for (const [alias, target] of Object.entries({
    dir: "ls",
    egrep: "grep",
    fgrep: "grep",
    gsed: "sed",
    gawk: "awk",
    mawk: "awk",
    nawk: "awk",
    less: "cat",
    more: "cat",
    nodejs: "node",
    bun: "node",
    deno: "node",
    tsx: "node",
    "ts-node": "node",
    python3: "python",
    sh: "bash",
    dash: "bash",
    zsh: "bash",
    ksh: "bash",
    source: "bash",
    ".": "bash",
    pnpm: "npm",
    yarn: "npm",
    bunx: "npx"
})) {
    COMMAND_PATH_SPEC[alias] = COMMAND_PATH_SPEC[target]!;
}

interface Arguments {
    positional: string[];
    files: string[];
    writes: string[];
    options: Set<string>;
    valid: boolean;
}

function scan(argv: string[], spec: PathSpec): Arguments {
    const result: Arguments = {
        positional: [],
        files: [],
        writes: [],
        options: new Set(),
        valid: true
    };
    let literal = false;

    const consume = (option: string, attached: string | undefined, index: number): number => {
        result.options.add(option);
        const takesValue = has(spec.values, option) || has(spec.extraValues, option) || has(spec.files, option);

        if (!takesValue) {
            if (!has(spec.flags, option) || attached !== undefined)
                result.valid = false;

            return index;
        }

        const value = attached ?? argv[index + 1];

        if (value === undefined || value === "")
            result.valid = false;

        if (has(spec.extraValues, option) || (has(spec.files, option) && !has(spec.safeFiles, option)))
            result.valid = false;

        if (has(spec.files, option) && value !== undefined)
            result.files.push(value);

        if (has(spec.writes, option) && value !== undefined)
            result.writes.push(value);

        return attached === undefined ? index + 1 : index;
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;

        if (!literal && arg === "--") {
            literal = true;
            continue;
        }

        if (literal || arg === "-" || !arg.startsWith("-")) {
            result.positional.push(arg);
            continue;
        }

        const equals = arg.indexOf("=");
        const option = equals < 0 ? arg : arg.slice(0, equals);

        if (arg.startsWith("--") || [spec.flags, spec.values, spec.extraValues, spec.files].some(list => has(list, option))) {
            i = consume(option, equals < 0 ? undefined : arg.slice(equals + 1), i);
        } else {
            for (let offset = 1; offset < arg.length; offset++) {
                const short = `-${arg[offset]}`;
                const takesValue = [spec.values, spec.extraValues, spec.files].some(list => has(list, short));

                i = consume(short, takesValue ? arg.slice(offset + 1) || undefined : undefined, i);

                if (takesValue)
                    break;
            }
        }
    }

    return result;
}

const bin = (cmd: ParsedSimpleCommand): string => path.basename(cmd.executable).toLowerCase();

const fallbackCwd = (ctx: StaticCheckContext): string => ctx.cwd ?? ctx.projectRoot ?? process.cwd();

const rootOf = (ctx: StaticCheckContext): string => ctx.projectRoot ?? fallbackCwd(ctx);

function allowedPaths(ctx: StaticCheckContext): string[] {
    return ctx.allowedPaths ?? [
        ...getAllowedPaths(ctx.allowedDirs, rootOf(ctx)),
        ...(ctx.sessionDir ? [ctx.sessionDir] : [])
    ];
}

function candidateCwds(cmd: Pick<ParsedSimpleCommand, "cwd" | "cwdCandidates">, ctx: StaticCheckContext): string[] {
    return cmd.cwd ? [cmd.cwd] : [...new Set([...cmd.cwdCandidates, fallbackCwd(ctx)])];
}

function gitArguments(cmd: ParsedSimpleCommand): { argv: string[]; directories: string[] } {
    const directories: string[] = [];
    let i = 0;

    while (i < cmd.argv.length) {
        const arg = cmd.argv[i]!;

        if (arg === "-C") {
            directories.push(cmd.argv[i + 1] ?? "");
            i += 2;
        } else if (arg.startsWith("-C") && arg.length > 2) {
            directories.push(arg.slice(2));
            i++;
        } else if (["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path"].includes(arg))
            i += 2;
        else if (arg.startsWith("-"))
            i++;
        else
            break;
    }

    return { argv: cmd.argv.slice(i), directories };
}

function operandCwds(cmd: ParsedSimpleCommand, ctx: StaticCheckContext): string[] {
    return candidateCwds(cmd, ctx);
}

function prependDirectory(directory: string, value: string): string {
    return !directory || path.isAbsolute(value) ? value : `${directory}/${value}`;
}

const looksLikePath = (value: string): boolean => !value.includes("://") && /^(?:[./~]|\$\{?HOME\}?|[A-Za-z]:[\\/])/.test(value);

/** Raw filesystem operands, not regexes, program text, or scalar option values. */
export function getCommandPaths(cmd: ParsedSimpleCommand): string[] {
    const name = bin(cmd);
    const spec = COMMAND_PATH_SPEC[name];
    const args = name === "git" ? gitArguments(cmd).argv : cmd.argv;
    const parsed = scan(args, spec ?? { operands: "none" });
    let positional = parsed.positional;

    if (spec?.operands === "search") {
        if (!parsed.options.has("--files") && !["-e", "--regexp", "-f", "--file"].some(flag => parsed.options.has(flag)))
            positional = positional.slice(1);
    } else if (spec?.operands === "script") {
        if (!["-e", "--expression", "-f", "--file"].some(flag => parsed.options.has(flag)))
            positional = positional.slice(1);
    } else if (spec?.operands === "interpreter") {
        positional = ["-e", "--eval", "-p", "--print", "-c", "-m"].some(flag => parsed.options.has(flag))
            ? []
            : positional.slice(0, 1);
    } else if (spec?.operands === "mode") {
        if (!parsed.options.has("--reference"))
            positional = positional.slice(1);
    } else if (spec?.operands === "find") {
        const firstPredicate = args.findIndex(arg => arg.startsWith("-") && !["-P", "-L", "-H"].includes(arg) || ["!", "("].includes(arg));
        positional = args.slice(0, firstPredicate < 0 ? args.length : firstPredicate).filter(arg => !arg.startsWith("-"));

        if (!positional.length)
            positional = ["."];
    } else if (spec?.operands === "git") {
        positional = args.includes("--") ? args.slice(args.indexOf("--") + 1) : positional.slice(1);
    } else if (spec?.operands === "none")
        positional = [];
    else if (!spec || spec.operands === "explicit")
        positional = positional.filter(looksLikePath);

    const paths = [...parsed.files, ...positional].filter(value => value && value !== "-" && value !== "{}");

    if (name === "dd")
        for (const arg of args)
            if (/^(?:if|of)=/.test(arg))
                paths.push(arg.slice(3));

    if (name === "find")
        for (const nested of nestedFindCommands(cmd))
            paths.push(...getCommandPaths(nested));

    if (name === "git") {
        const git = gitArguments(cmd);
        let prefix = "";
        const directories: string[] = [];

        for (const directory of git.directories) {
            prefix = prependDirectory(prefix, directory);
            if (prefix)
                directories.push(prefix);
        }

        const globals = scan(cmd.argv.slice(0, cmd.argv.length - git.argv.length), spec!).files;

        return [...new Set([...directories, ...paths.concat(globals).map(value => prependDirectory(prefix, value))])];
    }

    return [...new Set(paths)];
}

export function isSafePseudoDevice(value: string): boolean {
    if (["/dev/null", "/dev/stdin", "/dev/stdout", "/dev/stderr", "/dev/zero", "/dev/random", "/dev/urandom"].includes(value))
        return true;

    return /^\/(?:dev\/fd|proc\/self\/fd)\/[0-9]+$/.exec(value)?.[0] === value;
}

function sensitiveName(value: string): boolean {
    return /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.pypirc|\.netrc|\.ssh|\.aws|\.gnupg|credentials|hosts\.yml)(?:\/|$)/i.test(value)
        || /(?:^|\/)\.git\/(?:config|credentials)(?:\/|$)/i.test(value)
        || /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]+\.(?:pem|key|p12|pfx))$/i.test(value);
}

export function isSensitiveTargetPath(value: string, projectRoot: string): boolean {
    if (sensitiveName(value))
        return true;

    try {
        return sensitiveName(resolvePhysicalPath(value, projectRoot));
    } catch {
        return true;
    }
}

function isCredential(value: string): boolean {
    return /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|\.netrc)(?:\/|$)/i.test(value)
        || /^\/etc\/(?:shadow|sudoers)(?:\/|$)/.test(value);
}

function descriptorRedirect(redirect: ShellRedirect): boolean {
    return ([">&-", "<&-"].includes(redirect.op) && !redirect.target)
        || ((redirect.op === ">&" || redirect.op === "<&") && /^(?:[0-9]+-?|-)$/.test(redirect.target));
}

function redirectPaths(cmd: ParsedSimpleCommand): ShellRedirect[] {
    return cmd.redirects.filter(redirect => !redirect.isHeredoc && !descriptorRedirect(redirect));
}

function expandedHome(value: string, dynamic: boolean): string {
    // The physical resolver expands tilde; prefix literal names to preserve shell quoting.
    if (!dynamic)
        return value.startsWith("~") ? `./${value}` : value;

    return value.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, os.homedir());
}

function resolveOperands(value: string, bases: string[], dynamic = false): string[] {
    return bases.map(base => resolvePhysicalPath(expandedHome(value, dynamic), base));
}

// find's executable arguments are not shell syntax, so inspect their argv explicitly.
function nestedFindCommands(cmd: ParsedSimpleCommand): ParsedSimpleCommand[] {
    if (bin(cmd) !== "find")
        return [];

    const nested: ParsedSimpleCommand[] = [];

    for (let i = 0; i < cmd.argv.length; i++) {
        if (!["-exec", "-execdir", "-ok", "-okdir"].includes(cmd.argv[i]!))
            continue;

        const start = ++i;

        while (i < cmd.argv.length && ![";", "+"].includes(cmd.argv[i]!))
            i++;

        const argv = cmd.argv.slice(start, i);

        if (argv.length)
            nested.push({ ...cmd, executable: argv[0]!, argv: argv.slice(1), redirects: [], isNested: true });
    }

    return nested;
}

function allCommands(analysis: ParsedShellAnalysis): ParsedSimpleCommand[] {
    const expand = (cmd: ParsedSimpleCommand, depth = 0): ParsedSimpleCommand[] =>
        depth > 16 ? [cmd] : [cmd, ...nestedFindCommands(cmd).flatMap(child => expand(child, depth + 1))];

    return analysis.commands.flatMap(cmd => expand(cmd));
}

function derivedCopyPaths(cmd: ParsedSimpleCommand, ctx: StaticCheckContext): string[] {
    if (!["cp", "mv", "install"].includes(bin(cmd)))
        return [];

    const parsed = scan(cmd.argv, COMMAND_PATH_SPEC[bin(cmd)]!);
    const destination = parsed.files[0] ?? parsed.positional.at(-1);

    if (!destination)
        return [];

    const sources = parsed.files.length ? parsed.positional : parsed.positional.slice(0, -1);
    const result: string[] = [];

    for (const base of operandCwds(cmd, ctx)) {
        const target = resolveOperands(destination, [base], cmd.hasDynamicTokens)[0]!;

        try {
            if (fs.statSync(target).isDirectory())
                for (const source of sources)
                    result.push(resolvePhysicalPath(path.basename(source), target));
        } catch {
            /* A missing destination has no derived child yet. */
        }
    }

    return result;
}

export function findOutsidePaths(analysis: ParsedShellAnalysis, ctx: StaticCheckContext): string[] {
    const outside = new Set<string>();
    const allowed = allowedPaths(ctx);

    const inspect = (value: string, bases: string[], dynamic = false): void => {
        if (isSafePseudoDevice(value))
            return;

        try {
            for (const resolved of resolveOperands(value, bases, dynamic))
                if (!allowed.some(dir => isInside(resolved, dir)))
                    outside.add(resolved);
        } catch {
            outside.add(value);
        }
    };

    for (const cmd of allCommands(analysis)) {
        const bases = operandCwds(cmd, ctx);

        for (const base of bases)
            inspect(base, bases);

        for (const value of getCommandPaths(cmd))
            inspect(value, bases, cmd.hasDynamicTokens);

        if (cmd.executable.includes("/") && !trustedExecutable(cmd.executable, ctx))
            inspect(cmd.executable, candidateCwds(cmd, ctx));

        for (const value of derivedCopyPaths(cmd, ctx))
            inspect(value, bases);

        for (const redirect of redirectPaths(cmd))
            inspect(redirect.target, candidateCwds(redirect, ctx), redirect.hasDynamicTokens);
    }

    return [...outside];
}

type HardBlock = { reason: string; category: RiskCategory };

const block = (reason: string, category: RiskCategory = "destructive"): HardBlock => ({ reason, category });

const privileged = words("sudo su doas pkexec shutdown reboot halt poweroff init telinit systemctl");
const diskTools = words("mkfs mke2fs fdisk sfdisk cfdisk parted wipefs diskutil format");
const destructive = words("rm rmdir unlink shred truncate chmod chown chgrp");
const shells = words("sh bash dash zsh ksh fish csh tcsh python python3 perl ruby node nodejs bun deno");
const fetchers = words("curl wget fetch");

const HISTORY_VARIABLES = /^(?:HISTFILE|HISTSIZE|HISTFILESIZE|SAVEHIST)$/;
const SHELL_HISTORY_FILE = /(?:^|\/)(?:\.(?:bash|zsh|sh|ksh)_history|\.zhistory|fish_history)$/;
// `HISTFILE=/dev/null`, `HISTFILE=`, `HISTSIZE=0`, `HISTFILESIZE=` ... all stop history from being recorded.
const HISTORY_DISABLED_ASSIGNMENT = /(?:^|[\s;&|(])(?:HISTFILE=(?:\/dev\/null|""|'')?|(?:HISTSIZE|HISTFILESIZE|SAVEHIST)=(?:0|""|'')?)(?=[\s;&|)]|$)/;

const isShellHistoryFile = (value: string): boolean => SHELL_HISTORY_FILE.test(value);

/** Anti-forensics: commands whose only purpose is to erase or stop recording the shell's command history. */
function antiForensicsBlock(cmd: ParsedSimpleCommand): HardBlock | null {
    const name = bin(cmd);
    const reason = "Clearing or disabling shell history is blocked (anti-forensics).";

    if (name === "history" && cmd.argv.some(arg => /^-[A-Za-z]*[cd]/.test(arg)))
        return block(reason, "system_or_out_of_scope");

    if (name === "unset" && cmd.argv.some(arg => HISTORY_VARIABLES.test(arg)))
        return block(reason, "system_or_out_of_scope");

    if (name === "set" && cmd.argv.some((arg, i) => arg === "+o" && cmd.argv[i + 1] === "history"))
        return block(reason, "system_or_out_of_scope");

    // `export HISTFILE=/dev/null` loses its assignment in argv, so inspect the command text itself.
    if (["export", "declare", "typeset", "readonly", "local"].includes(name) && HISTORY_DISABLED_ASSIGNMENT.test(cmd.raw))
        return block(reason, "system_or_out_of_scope");

    // `HISTFILE=/dev/null bash`, `HISTSIZE=0 some-command`
    if (Object.entries(cmd.env).some(([key, value]) => HISTORY_DISABLED_ASSIGNMENT.test(`${key}=${value}`)))
        return block(reason, "system_or_out_of_scope");

    return null;
}


function protectedTarget(value: string, base: string, ctx: StaticCheckContext, dynamic = false): boolean {
    const globAt = dynamic ? value.search(/[*?[]/) : -1;
    const prefix = globAt < 0 ? value : value.slice(0, globAt) || ".";
    const target = resolvePhysicalPath(expandedHome(prefix, dynamic), base);
    const root = resolvePhysicalPath(rootOf(ctx));
    const home = resolvePhysicalPath(os.homedir());

    if (target === "/" || target === home || isInside(root, target))
        return true;

    if (["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/opt", "/proc", "/root", "/sbin", "/sys", "/usr", "/var", "/System", "/Library"].some(dir => isInside(target, dir))) {
        return ![root, os.tmpdir(), "/var/tmp", "/var/folders", "/private/tmp", "/private/var/folders"].some(dir => target !== dir && isInside(target, dir));
    }

    return false;
}

function writeOperands(cmd: ParsedSimpleCommand): string[] {
    const name = bin(cmd);
    const parsed = scan(cmd.argv, COMMAND_PATH_SPEC[name] ?? { operands: "none" });

    if (name === "dd")
        return cmd.argv.filter(arg => arg.startsWith("of=")).map(arg => arg.slice(3));

    if (["tee", "truncate", "shred", "touch", "mkdir", "rm", "rmdir", "unlink", "chmod", "chown", "chgrp"].includes(name))
        return getCommandPaths(cmd);

    if (["cp", "mv", "install", "ln"].includes(name))
        return parsed.files.length ? parsed.files : parsed.positional.slice(-1);

    if (name === "uniq" || name === "xxd")
        return parsed.positional.slice(1);

    if (name === "git") {
        let prefix = "";
        for (const directory of gitArguments(cmd).directories)
            prefix = prependDirectory(prefix, directory);

        return parsed.writes.map(value => prependDirectory(prefix, value));
    }

    return parsed.writes;
}

function rawCatastrophe(source: string): HardBlock | null {
    if (/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&?\s*;?\s*\}\s*;\s*:/.test(source)) {
        return block("Fork bomb detected.", "destructive");
    }

    if (/(?:^|[\s;|&()])(?:sudo|su|doas|pkexec|reboot|shutdown)(?:[\s;|&()]|$)/.test(source)) {
        return block("Potential catastrophic command in an incomplete shell parse.", "system_or_out_of_scope");
    }

    if (/(?:^|[\s;|&()])(?:mkfs(?:\.[\w-]+)?|fdisk|parted|wipefs)(?:[\s;|&()]|$)/.test(source)
        || /\brm\s+[^\n;|&]*?(?:[\s;|&()]|^)(?:\/(?:[.*][^\s;|&()]*)?|~|\$\{?HOME\}?)(?=[\s;|&()]|$)/.test(source)
        || /(?:>|\bof=)\s*\/dev\/(?:sd\w*|nvme\w*|mem|kmem)\b/.test(source)) {
        return block("Potential catastrophic command in an incomplete shell parse.", "destructive");
    }

    if (/\b(?:curl|wget|fetch)\b[^\n]*\|[^\n]*\b(?:ba|da|z|k)?sh\b/.test(source)) {
        return block("Potential catastrophic command in an incomplete shell parse.", "external_mutation");
    }

    return null;
}

export function checkHardBlocks(analysis: ParsedShellAnalysis, ctx: StaticCheckContext): HardBlock | null {
    try {
        return inspectHardBlocks(analysis, ctx);
    } catch {
        return block("Unable to resolve a shell target safely.", "system_or_out_of_scope");
    }
}

function inspectHardBlocks(analysis: ParsedShellAnalysis, ctx: StaticCheckContext): HardBlock | null {
    if (!analysis.isComplete) {
        const rawHit = rawCatastrophe(analysis.source);
        if (rawHit)
            return rawHit;
    }

    const commands = allCommands(analysis);

    for (const cmd of commands) {
        const name = bin(cmd);

        if (privileged.includes(name))
            return block("Privilege escalation and system power/control commands are blocked.", "system_or_out_of_scope");

        if (diskTools.includes(name) || name.startsWith("mkfs."))
            return block("Disk formatting and partition tools are blocked.");

        if (cmd.argv.some(arg => arg === "--no-preserve-root" || arg.startsWith("--no-preserve-root=")))
            return block("`--no-preserve-root` disables rm's root-directory safeguard and is blocked.");

        const antiForensics = antiForensicsBlock(cmd);

        if (antiForensics)
            return antiForensics;

        const bases = operandCwds(cmd, ctx);
        const operands = getCommandPaths(cmd);
        const reads = [...operands, ...(cmd.executable.includes("/") ? [cmd.executable] : [])];

        for (const value of reads)
            for (const resolved of resolveOperands(value, bases, cmd.hasDynamicTokens)) {
                if (isCredential(value) || isCredential(resolved))
                    return block("Access to credential or sensitive system files is blocked.", "system_or_out_of_scope");
            }

        const mutations = destructive.includes(name) || (name === "find" && cmd.argv.includes("-delete"));

        if (mutations)
            for (const value of operands)
                for (const base of bases) {
                    if (protectedTarget(value, base, ctx, cmd.hasDynamicTokens))
                        return block("Destructive operation targets a protected root, project, parent, home, or system path.");
                }

        const writes: Array<{ value: string; bases: string[] }> = writeOperands(cmd).map(value => ({ value, bases }));
        writes.push(...derivedCopyPaths(cmd, ctx).map(value => ({ value, bases })));

        for (const redirect of redirectPaths(cmd)) {
            const redirectBases = candidateCwds(redirect, ctx);

            for (const resolved of resolveOperands(redirect.target, redirectBases, redirect.hasDynamicTokens))
                if (isCredential(redirect.target) || isCredential(resolved))
                    return block("Redirect accesses a credential file.", "system_or_out_of_scope");

            if (redirect.isWrite)
                writes.push({ value: redirect.target, bases: redirectBases });
        }

        for (const write of writes)
            for (const resolved of resolveOperands(write.value, write.bases, cmd.hasDynamicTokens)) {
                if (isSafePseudoDevice(write.value))
                    continue;

                if (isInside(resolved, "/dev") && !isInside(resolved, "/dev/shm"))
                    return block("Writes to raw block or system devices are blocked.");

                if (isCredential(resolved))
                    return block("Writing credential files is blocked.", "system_or_out_of_scope");

                if (!["touch", "mkdir"].includes(name) && (isShellHistoryFile(write.value) || isShellHistoryFile(resolved)))
                    return block("Modifying or deleting shell history files is blocked (anti-forensics).", "system_or_out_of_scope");

                if (!["touch", "mkdir"].includes(name) && protectedTarget(resolved, write.bases[0]!, ctx, cmd.hasDynamicTokens))
                    return block("Write targets a protected root or system path.");
            }

        if (fetchers.includes(name) && cmd.pipelineId !== undefined) {
            if (commands.some(other => other.pipelineId === cmd.pipelineId && shells.includes(bin(other)) && (other.pipelineStage ?? 0) > (cmd.pipelineStage ?? 0)))
                return block("Network content piped to an interpreter is blocked.", "external_mutation");
        }
    }

    return null;
}

function trustedExecutable(executable: string, ctx: StaticCheckContext, cwd = fallbackCwd(ctx)): boolean {
    if (executable.includes("/"))
        return path.isAbsolute(executable) && ["/bin", "/usr/bin", "/usr/local/bin"].some(dir => path.dirname(executable) === dir) && !isInside(executable, rootOf(ctx));

    for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
        const directory = path.isAbsolute(entry) ? entry : `${cwd}/${entry || "."}`;
        const candidate = `${directory}/${executable}`;

        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            if (fs.statSync(candidate).isFile())
                return !isInside(candidate, rootOf(ctx)) && !isInside(directory, rootOf(ctx));
        } catch {
            /* Continue PATH lookup. */
        }
    }

    return true;
}

function versionOnly(cmd: ParsedSimpleCommand): boolean {
    if (cmd.argv.length !== 1)
        return false;

    const flags: Record<string, string> = {
        node: "-v --version",
        nodejs: "-v --version",
        bun: "--version",
        python: "-V -VV --version",
        python3: "-V -VV --version",
        bash: "--version",
        zsh: "--version",
        deno: "-V --version",
        ruby: "--version",
        perl: "-v --version",
        tsc: "-v --version",
    };

    return has(flags[bin(cmd)], cmd.argv[0]!);
}

function safeGit(cmd: ParsedSimpleCommand): boolean {
    const globalSpec = COMMAND_PATH_SPEC.git!;
    const { argv } = gitArguments(cmd);
    const prefix = cmd.argv.slice(0, cmd.argv.length - argv.length);
    const globalArgs = prefix.filter((arg, i) => arg !== "-C" && prefix[i - 1] !== "-C" && !arg.startsWith("-C"));

    if (!scan(globalArgs, { operands: "none", flags: globalSpec.flags ?? "" }).valid)
        return false;

    const sub = argv[0];
    const common = "--no-ext-diff --no-textconv --stat --numstat --shortstat --name-only --name-status --summary --check --cached --staged --no-index --color --no-color -p --patch -s --no-patch --raw -w --ignore-all-space --ignore-space-at-eol --exit-code --quiet";
    const specs: Record<string, PathSpec> = {
        status: { operands: "files", flags: "-s -b -v -z --short --branch --long --verbose --porcelain --show-stash --no-column --ahead-behind --no-ahead-behind --renames --no-renames", values: "--porcelain --untracked-files --ignored --ignore-submodules", extraValues: "", },
        diff: { operands: "files", flags: common, values: "-U --unified --diff-filter --word-diff-regex --src-prefix --dst-prefix --line-prefix" },
        log: { operands: "none", flags: `${common} --oneline --all --graph --decorate --no-decorate --first-parent --reverse --merges --no-merges`, values: globalSpec.values ?? "" },
        show: { operands: "none", flags: common, values: globalSpec.values ?? "" },
        "rev-parse": { operands: "none", flags: "--show-toplevel --show-prefix --show-cdup --is-inside-work-tree --is-bare-repository --git-dir --short --verify --abbrev-ref --symbolic-full-name --sq --end-of-options" },
        "ls-files": { operands: "files", flags: "-z -c -d -m -o -i -s -u -t -v --cached --deleted --modified --others --ignored --stage --unmerged --exclude-standard --full-name", values: "-x --exclude", files: "-X --exclude-from", safeFiles: "-X --exclude-from" },
        blame: { operands: "files", flags: "-w -s -l -n -p --porcelain --line-porcelain --show-email --root", values: "-L" },
    };

    return Boolean(sub && specs[sub] && scan(argv.slice(1), specs[sub]!).valid);
}

function safeCleanup(cmd: ParsedSimpleCommand, ctx: StaticCheckContext): boolean {
    if (!["rm", "rmdir", "unlink"].includes(bin(cmd)) || ctx.agentMode === "plan")
        return false;

    const parsed = scan(cmd.argv, COMMAND_PATH_SPEC[bin(cmd)]!);

    if (!parsed.valid || !parsed.positional.length || !cmd.cwd)
        return false;

    return parsed.positional.every(value => {
        const resolved = resolveOperands(value, [cmd.cwd!])[0]!;
        const root = resolvePhysicalPath(rootOf(ctx));

        if (resolved === root || isInside(root, resolved) || protectedTarget(value, cmd.cwd!, ctx))
            return false;

        const inSession = ctx.sessionDir && resolved !== resolvePhysicalPath(ctx.sessionDir) && isInside(resolved, ctx.sessionDir);
        const created = ctx.sessionCreatedFiles?.some(file => resolved === resolvePhysicalPath(file, root));

        return Boolean(inSession || created);
    });
}

export function isStaticallySafeCommand(cmd: ParsedSimpleCommand, ctx: StaticCheckContext): boolean {
    try {
        return proveCommandSafe(cmd, ctx);
    } catch {
        return false;
    }
}

function proveCommandSafe(cmd: ParsedSimpleCommand, ctx: StaticCheckContext): boolean {
    if (ctx.analysis && !ctx.analysis.isComplete)
        return false;

    if (!cmd.cwd || cmd.hasDynamicTokens || cmd.hasOpaqueWrapper || Object.keys(cmd.env).length)
        return false;

    const allowed = allowedPaths(ctx);

    if (!allowed.some(dir => isInside(cmd.cwd!, dir)) || !trustedExecutable(cmd.executable, ctx, cmd.cwd))
        return false;

    if (cmd.hasWrapper && ["env", "timeout", "nice", "ionice", "time", "stdbuf", "setsid", "nohup"].some(wrapper => !trustedExecutable(wrapper, ctx, cmd.cwd!)))
        return false;

    const bases = operandCwds(cmd, ctx);

    if (bases.some(base => !allowed.some(dir => isInside(base, dir))))
        return false;

    for (const value of getCommandPaths(cmd)) {
        if (isSafePseudoDevice(value))
            continue;

        for (const resolved of resolveOperands(value, bases)) {
            if (!allowed.some(dir => isInside(resolved, dir)) || isSensitiveTargetPath(value, rootOf(ctx)) || isSensitiveTargetPath(resolved, rootOf(ctx)))
                return false;
        }
    }

    for (const redirect of cmd.redirects) {
        if (descriptorRedirect(redirect))
            continue;

        if (redirect.isHeredoc || redirect.hasDynamicTokens || !redirect.cwd)
            return false;

        if (isSafePseudoDevice(redirect.target))
            continue;

        const resolved = resolveOperands(redirect.target, [redirect.cwd])[0]!;

        if (redirect.isWrite || !allowed.some(dir => isInside(resolved, dir)) || isSensitiveTargetPath(redirect.target, rootOf(ctx)) || isSensitiveTargetPath(resolved, rootOf(ctx)))
            return false;
    }

    if (versionOnly(cmd))
        return true;

    if (bin(cmd) === "git")
        return safeGit(cmd);

    if (safeCleanup(cmd, ctx))
        return true;

    const spec = COMMAND_PATH_SPEC[bin(cmd)];

    if (!spec?.safe)
        return false;

    const parsed = scan(cmd.argv, spec);

    if (!parsed.valid)
        return false;

    if (["uniq", "xxd"].includes(bin(cmd)) && parsed.positional.length > 1)
        return false;

    if (bin(cmd) === "find" && (nestedFindCommands(cmd).length || parsed.positional.some(value => [";", "+"].includes(value))))
        return false;

    if (bin(cmd) === "tsc" && (!parsed.options.has("--noEmit") || cmd.argv.some(value => /^(?:false|--noEmit=false)$/i.test(value))))
        return false;

    if (bin(cmd) === "cd" && (parsed.positional.length !== 1 || parsed.positional[0] === "-"))
        return false;

    if (bin(cmd) === "printf" && (!parsed.positional.length || parsed.positional[0] === "-v" || parsed.positional[0]!.includes("%n")))
        return false;

    if (["pwd", "whoami", "uname", "true", "false"].includes(bin(cmd)) && parsed.positional.length)
        return false;

    return true;
}

export function classifyCommandStatic(command: string, ctx: StaticCheckContext = {}, analysis?: ParsedShellAnalysis): StaticClassificationResult {
    if (!command.trim())
        return { status: "allow", reason: "Empty command.", category: "safe_local" };

    const parsed = analysis ?? ctx.analysis ?? parseShellCommand(command, fallbackCwd(ctx));
    const effectiveContext = { ...ctx, analysis: parsed };
    const hardBlock = checkHardBlocks(parsed, effectiveContext);

    if (hardBlock)
        return { status: "deny", ...hardBlock };

    for (const preview of Object.values(ctx.scriptPreviews ?? {})) {
        const hit = checkHardBlocks(parseShellCommand(preview, fallbackCwd(ctx)), effectiveContext);

        if (hit)
            return { status: "deny", ...hit };
    }

    if (!parsed.isComplete || !parsed.commands.length || parsed.hasCompoundRedirects || findOutsidePaths(parsed, effectiveContext).length)
        return { status: "ambiguous" };

    if (!parsed.commands.every(cmd => isStaticallySafeCommand(cmd, effectiveContext)))
        return { status: "ambiguous" };

    return { status: "allow", reason: "All commands have modeled, scoped static effects.", category: parsed.commands.some(cmd => ["rm", "rmdir", "unlink"].includes(bin(cmd))) ? "session_artifact_op" : "safe_local" };
}
