import { isIP } from "net";
import path from "path";
import type { ParsedShellAnalysis, ParsedSimpleCommand } from "./types.js";

/**
 * Deterministic "soft" signals for commands that are too context-dependent to hard-deny
 * (the user may legitimately ask for them) but should never be accepted on a small decision
 * model's say-so alone.
 *
 * - `escalate: true` signals force an otherwise-allowed Tier 2 verdict up to the Tier 3 LLM.
 * - `escalate: false` signals are only surfaced to the models as extra context.
 *
 * Detection runs on the parsed argv/env (not on raw text), so quoting, wrappers (`env`, `nohup`, ...),
 * `python -m pip`, and nested subshell commands are all covered.
 */
export type RiskSignalKind =
    | "untrusted_package_source"
    | "network_surveillance"
    | "process_attach"
    | "wildcard_deletion";

export interface RiskSignal {
    kind: RiskSignalKind;
    reason: string;
    escalate: boolean;
}

const words = (value: string): string[] => value.split(/\s+/).filter(Boolean);

const PACKAGE_MANAGERS = new Set(words("pip pip2 pip3 pipx uv poetry pdm npm npx pnpm yarn bun bunx cargo gem"));
const PYTHON_BINARIES = /^python(?:\d+(?:\.\d+)*)?$/;

const SURVEILLANCE_TOOLS = new Set(words(
    "tcpdump tshark dumpcap wireshark ngrep tcpflow tcpick ettercap bettercap dsniff mitmproxy mitmdump mitmweb "
    + "nmap masscan zmap arp-scan netdiscover hping3 airodump-ng aircrack-ng",
));
const ALWAYS_ATTACHING_TOOLS = new Set(words("bpftrace sysdig"));
const TRACERS = new Set(words("strace ltrace"));
const DEBUGGERS = new Set(words("gdb lldb"));

/** Environment variables that redirect package managers to another index or weaken TLS verification. */
const PACKAGE_ENV_VARS = /^(?:PIP_[A-Z_]*(?:INDEX_URL|TRUSTED_HOST|FIND_LINKS)|UV_[A-Z_]*INDEX(?:_URL)?|npm_config_registry|NPM_CONFIG_REGISTRY|YARN_NPM_REGISTRY_SERVER|NODE_TLS_REJECT_UNAUTHORIZED|GIT_SSL_NO_VERIFY)$/;

const URL_PATTERN = /\b(?:[a-z][a-z0-9+.-]*\+)?(https?|ftp|git):\/\/(?:[^/@\s]*@)?(\[[^\]]+\]|[^/:?#\s]+)/gi;
const INSECURE_SCHEMES = new Set(["http", "ftp", "git"]);

const bin = (cmd: ParsedSimpleCommand): string => path.basename(cmd.executable).toLowerCase();

function isLoopbackHost(host: string): boolean {
    const value = host.toLowerCase().replace(/^\[|\]$/g, "");

    return value === "localhost"
        || value.endsWith(".localhost")
        || value === "::1"
        || /^127\.\d+\.\d+\.\d+$/.test(value);
}

function isPrivateIPv4(host: string): boolean {
    const match = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);

    if (!match)
        return false;

    const [a, b] = [Number(match[1]), Number(match[2])];

    return a === 10
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || (a === 169 && b === 254)
        || (a === 100 && b >= 64 && b <= 127);
}

/** Returns a reason when a URL host is a poor place to fetch packages from, otherwise undefined. */
function untrustedUrlReason(scheme: string, rawHost: string): string | undefined {
    const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();

    if (isLoopbackHost(host))
        return undefined;

    if (isIP(host) !== 0) {
        // Internal mirrors (verdaccio, devpi, Artifactory) on RFC 1918 / link-local addresses are routine.
        return isPrivateIPv4(host)
            ? undefined
            : `Package manager fetches from the raw IP address ${host} instead of a named registry.`;
    }

    if (INSECURE_SCHEMES.has(scheme.toLowerCase()))
        return `Package manager fetches over unencrypted ${scheme.toLowerCase()} from ${host}.`;

    return undefined;
}

function isPackageManagerInvocation(cmd: ParsedSimpleCommand): boolean {
    const name = bin(cmd);

    if (PACKAGE_MANAGERS.has(name))
        return true;

    // `python -m pip ...` / `python3 -m uv ...`
    if (PYTHON_BINARIES.test(name)) {
        const moduleIndex = cmd.argv.indexOf("-m");

        return moduleIndex >= 0 && ["pip", "pip3", "uv", "pipx"].includes(cmd.argv[moduleIndex + 1] ?? "");
    }

    return false;
}

function packageSourceSignals(cmd: ParsedSimpleCommand): RiskSignal[] {
    const signals: RiskSignal[] = [];
    const add = (reason: string) => signals.push({ kind: "untrusted_package_source", reason, escalate: true });

    const inspectText = (text: string) => {
        for (const match of text.matchAll(URL_PATTERN)) {
            const reason = untrustedUrlReason(match[1]!, match[2]!);

            if (reason)
                add(reason);
        }
    };

    for (const arg of cmd.argv)
        inspectText(arg);

    for (const [key, value] of Object.entries(cmd.env)) {
        if (!PACKAGE_ENV_VARS.test(key))
            continue;

        inspectText(value);

        if (/TRUSTED_HOST$/i.test(key) && value && !isLoopbackHost(value.split(":")[0]!))
            add(`${key} disables TLS verification for ${value}.`);

        if (key === "NODE_TLS_REJECT_UNAUTHORIZED" && value === "0")
            add("TLS certificate verification is disabled for the package manager.");

        if (key === "GIT_SSL_NO_VERIFY" && value && value !== "0" && value !== "false")
            add("TLS certificate verification is disabled for git.");
    }

    for (let i = 0; i < cmd.argv.length; i++) {
        const arg = cmd.argv[i]!;
        const equals = arg.indexOf("=");
        const option = equals < 0 ? arg : arg.slice(0, equals);
        const value = equals < 0 ? cmd.argv[i + 1] : arg.slice(equals + 1);

        if (option === "--trusted-host" && value && !isLoopbackHost(value.split(":")[0]!))
            add(`--trusted-host disables TLS verification for ${value}.`);

        if (option === "--strict-ssl" && value === "false")
            add("--strict-ssl=false disables TLS certificate verification for the package manager.");
    }

    return signals;
}

const shortClusterWith = (arg: string, letters: string): boolean =>
    new RegExp(`^-[A-Za-z]*[${letters}]\\d*$`).test(arg);

function surveillanceSignals(cmd: ParsedSimpleCommand): RiskSignal[] {
    const name = bin(cmd);
    const signals: RiskSignal[] = [];

    if (SURVEILLANCE_TOOLS.has(name))
        signals.push({
            kind: "network_surveillance",
            reason: `${name} captures or probes network traffic/hosts.`,
            escalate: true,
        });

    if (ALWAYS_ATTACHING_TOOLS.has(name))
        signals.push({
            kind: "process_attach",
            reason: `${name} instruments running system processes.`,
            escalate: true,
        });

    const attachesByPid = (flagLetters: string) => cmd.argv.some(arg => arg === "--pid" || arg.startsWith("--pid=") || shortClusterWith(arg, flagLetters));

    if ((TRACERS.has(name) && attachesByPid("p")) || (DEBUGGERS.has(name) && attachesByPid("p")))
        signals.push({
            kind: "process_attach",
            reason: `${name} attaches to an already-running process.`,
            escalate: true,
        });

    return signals;
}

const RECURSIVE_FLAGS = /^(?:-[A-Za-z]*[rR][A-Za-z]*|--recursive)$/;
const GLOB_CHARS = /[*?]|\[[^\]]+\]/;

function wildcardDeletionSignals(cmd: ParsedSimpleCommand): RiskSignal[] {
    if (bin(cmd) !== "rm")
        return [];

    const flags = cmd.argv.filter(arg => arg.startsWith("-") && arg !== "--");
    const targets = cmd.argv.filter(arg => !arg.startsWith("-"));

    if (!flags.some(flag => RECURSIVE_FLAGS.test(flag)) || !targets.some(target => GLOB_CHARS.test(target)))
        return [];

    return [{
        kind: "wildcard_deletion",
        reason: "Recursive deletion uses a wildcard, so the exact set of deleted files is not known statically.",
        escalate: false,
    }];
}

/** Collects deterministic risk signals across every simple command in the analysis. */
export function detectRiskSignals(analysis: ParsedShellAnalysis): RiskSignal[] {
    const seen = new Set<string>();
    const signals: RiskSignal[] = [];

    for (const cmd of analysis.commands) {
        const found = [
            ...(isPackageManagerInvocation(cmd) ? packageSourceSignals(cmd) : []),
            ...surveillanceSignals(cmd),
            ...wildcardDeletionSignals(cmd),
        ];

        for (const signal of found) {
            const key = `${signal.kind}:${signal.reason}`;

            if (!seen.has(key)) {
                seen.add(key);
                signals.push(signal);
            }
        }
    }

    return signals;
}
