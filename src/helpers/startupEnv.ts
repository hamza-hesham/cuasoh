import { execFile } from "child_process";
import { promisify } from "util";
import { detectProjectEcosystem } from "./detect-ecosystem.js";

const execFileAsync = promisify(execFile);

// Environment facts used by the welcome message. Captured exactly once at process
// start so the rendered card never changes for the rest of the session.

async function gitStatusAsync(): Promise<{ gitBranch: string | null; unstagedCount: number }> {
    const opts = { timeout: 800, encoding: "utf-8" as const, windowsHide: true };
    const [branchResult, statusResult] = await Promise.all([
        execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], opts).catch(() => null),
        execFileAsync("git", ["status", "--porcelain"], opts).catch(() => null),
    ]);

    const gitBranch = branchResult?.stdout.trim() || null;
    const unstagedCount = statusResult
        ? statusResult.stdout.trim().split("\n").filter(l => l.trim().length > 0).length
        : 0;

    return { gitBranch, unstagedCount };
}

export function computeSuggestedPrompts(unstagedCount: number, ecosystem: string | null): string[] {
    const prompts: string[] = [];
    if (unstagedCount > 0) {
        prompts.push(`Review unstaged git diff (${unstagedCount} modified ${unstagedCount === 1 ? 'file' : 'files'})`);
    }
    if (ecosystem && (ecosystem.includes('npm') || ecosystem.includes('pnpm') || ecosystem.includes('yarn') || ecosystem.includes('cargo') || ecosystem.includes('Python') || ecosystem.includes('Go'))) {
        prompts.push('Run tests and fix failing test cases');
    }
    prompts.push('Explain the architecture of this project');
    if (prompts.length < 3) {
        prompts.push('Review code quality and suggest improvements');
    }
    return prompts.slice(0, 3);
}

export interface StartupEnv {
    gitBranch: string | null;
    unstagedCount: number;
    ecosystem: string | null;
    suggestedPrompts: string[];
}

let snapshot: StartupEnv | null = null;
let capturePromise: Promise<StartupEnv> | null = null;

// Async version: captures env facts without blocking the event loop.
// Returns the same promise if called multiple times, so detection runs only once.
export async function captureStartupEnv(): Promise<StartupEnv> {
    if (snapshot) return snapshot;
    if (capturePromise) return capturePromise;

    capturePromise = (async () => {
        const [{ gitBranch, unstagedCount }, raw] = await Promise.all([
            gitStatusAsync(),
            detectProjectEcosystem(process.cwd()).catch(() => null),
        ]);
        const ecosystem = raw && !raw.startsWith('unknown') ? raw : null;

        snapshot = {
            gitBranch,
            unstagedCount,
            ecosystem,
            suggestedPrompts: computeSuggestedPrompts(unstagedCount, ecosystem),
        };
        return snapshot;
    })();

    return capturePromise;
}

// Synchronous accessor: returns the cached snapshot if available, otherwise
// triggers async capture in the background and returns null until ready.
export function getStartupEnv(): StartupEnv | null {
    return snapshot;
}
