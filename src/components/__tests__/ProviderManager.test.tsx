import { afterEach, describe, it, expect, vi } from "vitest";
import React from "react";
import { render } from "ink";
import { PassThrough } from "stream";
import { ProviderConfigView } from "../ProviderManager.js";
import type { ManagedProvider } from "../../hooks/useProviderManager.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach(fn => fn());
});
const flush = () => new Promise(resolve => setTimeout(resolve, 40));

function createMockStdin() {
    const stdin = new PassThrough() as PassThrough & {
        isTTY: boolean;
        setRawMode: (mode: boolean) => void;
        ref: () => void;
        unref: () => void;
    };
    stdin.isTTY = true;
    stdin.setRawMode = () => {};
    stdin.ref = () => {};
    stdin.unref = () => {};
    return stdin;
}

describe("ProviderConfigView editing", () => {
    const baseProvider: ManagedProvider = {
        name: "groq",
        displayName: "Groq",
        isBuiltIn: false,
        isConfigured: true,
        isActive: false,
        config: {
            apiKey: "old-key",
            baseUrl: "https://api.groq.com/openai/v1",
            customModels: "llama-3.1-8b",
        },
        builtInConfig: undefined,
    };

    it("allows typing, pasting, tabbing across fields, ignoring focus sequences, and saving", async () => {
        const stdout = new PassThrough();
        Object.assign(stdout, { columns: 90, rows: 24 });
        const stdin = createMockStdin();
        let output = "";
        stdout.on("data", chunk => { output += chunk.toString(); });

        const onDone = vi.fn().mockResolvedValue(undefined);
        const onClose = vi.fn();

        const instance = render(
            <ProviderConfigView
                provider={baseProvider}
                onDone={onDone}
                onClose={onClose}
                terminalHeight={24}
                terminalWidth={90}
            />,
            { stdin: stdin as unknown as NodeJS.ReadStream, stdout, debug: true, patchConsole: false },
        );
        cleanup.push(() => instance.unmount());
        await flush();

        // Append text and send focus sequence to field 0 (API Key)
        stdin.write("-new");
        await flush();
        stdin.write("\x1b[O\x1b[I");
        await flush();

        // Switch to field 1 (Base URL) via Tab and append /v2
        stdin.write("\t");
        await flush();
        stdin.write("/v2");
        await flush();

        // Switch to field 2 (Custom Models) via Down arrow and paste extra model
        stdin.write("\x1b[B");
        await flush();
        stdin.write(",mixtral-8x7b");
        await flush();

        // Submit with Enter
        stdin.write("\r");
        await flush();

        expect(onDone).toHaveBeenCalledWith({
            apiKey: "old-key-new",
            baseUrl: "https://api.groq.com/openai/v1/v2",
            customModels: "llama-3.1-8b,mixtral-8x7b",
        });
        expect(output).toContain("Edit: Groq (groq)");
    });
});
