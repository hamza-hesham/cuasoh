import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

export async function runCommand(command: string): Promise<string> {
    try {
        const { stdout, stderr } = await execAsync(command, { timeout: 10000 }); // 10s timeout
        if (stderr) {
            // It might just be warnings, but returning it gives context to the AI
            return `Output:\n${stdout}\n\nErrors/Warnings:\n${stderr}`;
        }
        return `Output:\n${stdout}`;
    } catch (error: any) {
        return `Command failed to execute. Error: ${error.message}\nStderr: ${error.stderr || "None"}\nStdout: ${error.stdout || "None"}`;
    }
}
