import * as fs from "fs";
import { exec } from "child_process";
import { promisify } from "util";
import { detectProjectEcosystem } from "./detect-ecosystem.js";

const execAsync = promisify(exec);
const accessAsync = promisify(fs.access);

// Environment facts used by the welcome message. Captured exactly once at process
// start so the rendered card never changes for the rest of the session.

async function gitStatusAsync(): Promise<{ gitBranch: string | null; unstagedCount: number }> {
    let gitBranch: string | null = null;
    let unstagedCount = 0;
    try {
        const branchResult = await execAsync("git rev-parse --abbrev-ref HEAD", {
            timeout: 800,
            encoding: "utf-8",
        });
        gitBranch = branchResult.stdout.trim() || null;
    } catch {
        // Not a git repository or git command missing
    }

    try {
        const statusResult = await execAsync("git status --porcelain", {
            timeout: 800,
            encoding: "utf-8",
        });
        const lines = statusResult.stdout.trim().split("\n").filter(l => l.trim().length > 0);
        unstagedCount = lines.length;
    } catch {
        // Not a git repo or error
    }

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
        const { gitBranch, unstagedCount } = await gitStatusAsync();
        let ecosystem: string | null = null;
        try {
            const raw = await detectProjectEcosystem(process.cwd());
            if (raw && !raw.startsWith('unknown')) {
                ecosystem = raw;
            }
        } catch {}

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
