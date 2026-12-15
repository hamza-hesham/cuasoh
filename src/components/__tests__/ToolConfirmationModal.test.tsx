import { afterEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render, type Key } from "ink";
import { PassThrough } from "stream";
import { ConfirmationModal } from "../ToolConfirmationModal.js";

const inputHandler = vi.hoisted(() => ({ current: undefined as ((input: string, key: Key) => void) | undefined }));
vi.mock("ink", async importOriginal => ({
    ...await importOriginal<typeof import("ink")>(),
    useInput: (handler: (input: string, key: Key) => void) => { inputHandler.current = handler; },
}));

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

async function mount(overrides: Partial<React.ComponentProps<typeof ConfirmationModal>> = {}) {
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: overrides.terminalWidth ?? 80, rows: 30 });
    let output = "";
    stdout.on("data", chunk => { output += chunk.toString(); });
    const props = {
        toolName: "edit_file",
        preview: {
            title: "Editing file: src/test.ts",
            action: "Edit file",
            target: "src/test.ts",
            summary: "+1 −0",
            body: { kind: "code" as const, content: "+ const greeting = 'hello';", lang: "" },
        },
        onApprove: vi.fn(),
        onReject: vi.fn(),
        isExpanded: false,
        onToggleExpand: vi.fn(),
        terminalHeight: 30,
        terminalWidth: 80,
        ...overrides,
    };
    const instance = render(<ConfirmationModal {...props} />, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();
    return {
        props,
        output: () => output.replace(/\u001b\[[0-9;]*m/g, ""),
        async press(input = "", key: Partial<Key> = {}) {
            output = "";
            inputHandler.current?.(input, key as Key);
            await flush();
        },
        async rerender(next: Partial<React.ComponentProps<typeof ConfirmationModal>>) {
            output = "";
            instance.rerender(<ConfirmationModal {...props} {...next} />);
            await flush();
        },
    };
}

describe("ConfirmationModal", () => {
    it("shows a readable action, target, preview and consistent actions", async () => {
        const view = await mount();
        expect(view.output()).toContain("Approval required");
        expect(view.output()).toContain("Edit file");
        expect(view.output()).not.toContain("edit_file");
        expect(view.output()).toContain("src/test.ts");
        expect(view.output()).toContain("+ const greeting = 'hello';");
        expect(view.output()).toContain("› [ Allow once ]");
        expect(view.output()).toContain("[ Deny ]");
        expect(view.output()).toContain("Enter confirm");
    });

    it("shows concise outside-directory approval and retains the reason", async () => {
        const view = await mount({
            targetDir: "/etc/nginx",
            reason: "Write refused outside allowed directories. Path must be within the project root.",
            onApproveAndAllowDir: vi.fn(),
        });
        expect(view.output()).toContain("Approval needed: Outside allowed directories");
        expect(view.output()).not.toContain("Path must be within");
        expect(view.output().indexOf("[ Deny ]")).toBeLessThan(view.output().indexOf("[ Allow directory ]"));
        await view.press("", { rightArrow: true });
        await view.press("", { return: true });
        expect(view.props.onReject).toHaveBeenCalledOnce();
    });

    it("allows a directory immediately without prompting for confirmation again", async () => {
        const allow = vi.fn();
        const view = await mount({ targetDir: "/tmp/example", onApproveAndAllowDir: allow });
        await view.press("a");
        expect(allow).not.toHaveBeenCalled();
        await view.press("", { leftArrow: true });
        expect(view.output()).toContain("› [ Allow directory ]");
        await view.press("", { return: true });
        expect(allow).toHaveBeenCalledExactlyOnceWith("/tmp/example");
        expect(view.output()).not.toContain("Allow directory access?");
        expect(view.props.onApprove).not.toHaveBeenCalled();
    });

    it("rejects action on Escape", async () => {
        const view = await mount({ targetDir: "/tmp/example", onApproveAndAllowDir: vi.fn() });
        await view.press("", { escape: true });
        expect(view.props.onReject).toHaveBeenCalledOnce();
    });

    it("defaults destructive actions to Deny and skips empty previews", async () => {
        const view = await mount({
            toolName: "delete_file",
            preview: {
                title: "Deleting file: test.ts",
                action: "Delete file",
                target: "test.ts",
                hasContent: false,
                destructive: true,
                body: { kind: "code", content: "should not appear", lang: "" },
            },
        });
        expect(view.output()).toContain("Permanent deletion");
        expect(view.output()).toContain("› [ Deny ]");
        expect(view.output()).not.toContain("should not appear");
        await view.press("", { return: true });
        expect(view.props.onReject).toHaveBeenCalledOnce();
        expect(view.props.onApprove).not.toHaveBeenCalled();
    });

    it("supports one-time keyboard shortcuts and expand", async () => {
        const view = await mount({ isExpanded: true });
        expect(view.output()).toContain("Ctrl+O collapse");
        await view.press("o", { ctrl: true });
        expect(view.props.onToggleExpand).toHaveBeenCalledOnce();
        await view.press("y");
        expect(view.props.onApprove).toHaveBeenCalledOnce();
    });

    it("stacks buttons on narrow terminals", async () => {
        const view = await mount({ terminalWidth: 40, targetDir: "/tmp", onApproveAndAllowDir: vi.fn() });
        const lines = view.output().split("\n");
        expect(lines.some(line => line.includes("[ Allow once ]") && line.includes("[ Deny ]"))).toBe(false);
        expect(view.output()).toContain("[ Allow directory ]");
    });

    it("resets focus when the pending action changes", async () => {
        const view = await mount();
        await view.press("", { rightArrow: true });
        await view.rerender({ preview: { title: "Another edit", action: "Edit file", hasContent: false } });
        expect(view.output()).toContain("› [ Allow once ]");
        await view.press("", { return: true });
        expect(view.props.onApprove).toHaveBeenCalledOnce();
    });

    it.each(["run_shell", "run_command"])("distinguishes working directory from requested home access for %s", async toolName => {
        const allow = vi.fn();
        const view = await mount({
            toolName,
            preview: {
                title: "Running shell",
                action: "Run shell command",
                target: "/home/hamza/projects/lite-code",
                body: { kind: "code", content: "ls -la ~", lang: "bash" },
            },
            targetDir: "/home/hamza",
            reason: "Shell command accesses path outside allowed directories (/home/hamza). User approval is required.",
            onApproveAndAllowDir: allow,
        });
        expect(view.output()).toContain("Working directory: /home/hamza/projects/lite-code");
        expect(view.output()).toContain("Directory to allow: /home/hamza");
        expect(view.output()).not.toContain("Directory to allow: /home/hamza/projects/lite-code");
        expect(view.output()).toContain("ls -la ~");
        await view.press("", { leftArrow: true });
        await view.press("", { return: true });
        expect(allow).toHaveBeenCalledExactlyOnceWith("/home/hamza");
    });

    it("renders structured approval choice with scope details, stacks on narrow terminals, and calls onApproveSessionRule", async () => {
        const approveRule = vi.fn();
        const rules = [
            {
                kind: "exact" as const,
                decision: "allow" as const,
                match: {
                    executable: "npm",
                    argv: ["run", "build"],
                    cwd: "projectRoot" as const,
                    environmentOverrides: {},
                    redirections: [],
                },
                bindings: {
                    executable: "resolvedAtApproval" as const,
                    invalidateWhenFilesChange: ["package.json"],
                },
                grant: "executeProjectCode" as const,
                lifetime: "session" as const,
            },
        ];
        const view = await mount({
            toolName: "run_shell",
            reason: "Command targets a path outside allowed directories.",
            approvalChoice: {
                label: "Allow npm run build for this session",
                details: ["Executable: npm", "Scope: current project root"],
                rules,
            },
            onApproveSessionRule: approveRule,
        });
        expect(view.output()).toContain("Command targets a path outside allowed directories.");
        expect(view.output()).toContain("Allow npm run build for this session");
        expect(view.output()).toContain("Executable: npm");
        await view.press("", { rightArrow: true });
        await view.press("", { return: true });
        expect(approveRule).toHaveBeenCalledExactlyOnceWith(rules);
        expect(view.props.onApprove).not.toHaveBeenCalled();
    });
});
