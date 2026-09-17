import * as fs from "fs";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);
const accessAsync = promisify(fs.access);

// Environment facts used by the welcome message. Captured exactly once at process
// start so the rendered card never changes for the rest of the session.

async function gitBranchAsync(): Promise<string | null> {
    try {
        const result = await execAsync("git rev-parse --abbrev-ref HEAD", {
            timeout: 800,
            encoding: "utf-8",
        });
        return result.stdout.trim() || null;
    } catch {
        return null;
    }
}

export interface StartupEnv {
    gitBranch: string | null;
}

let snapshot: StartupEnv | null = null;
let capturePromise: Promise<StartupEnv> | null = null;

// Async version: captures git branch without blocking the event loop.
// Returns the same promise if called multiple times, so detection runs only once.
export async function captureStartupEnv(): Promise<StartupEnv> {
    if (snapshot) return snapshot;
    if (capturePromise) return capturePromise;

    capturePromise = (async () => {
        snapshot = {
            gitBranch: await gitBranchAsync(),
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
