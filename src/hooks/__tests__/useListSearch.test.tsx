import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { render, Text, type Key } from "ink";
import { PassThrough } from "stream";
import { useListSearch, type ListSearch, type ListSearchOptions } from "../useListSearch.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

interface Item {
    id: string;
    name: string;
}

function mountSearch(items: readonly Item[], options?: ListSearchOptions) {
    let latest!: ListSearch<Item>;
    function Harness() {
        latest = useListSearch(items, (item) => [item.name, item.id], options);
        return <Text>{`${latest.isSearching}:${latest.query}:${latest.filteredItems.length}`}</Text>;
    }
    const stdout = new PassThrough();
    Object.assign(stdout, { columns: 80, rows: 24 });
    const instance = render(<Harness />, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    return {
        get: () => latest,
        async send(input: string, key: Partial<Key> = {}) {
            const outcome = latest.handleSearchKey(input, key as Key);
            await flush();
            return outcome;
        },
    };
}

describe("useListSearch", () => {
    const items: Item[] = [
        { id: "1", name: "Refactor auth middleware" },
        { id: "2", name: "Refactor billing service" },
        { id: "3", name: "Fix footer layout" },
    ];

    it("activates on '/', filters, and supports Ctrl+W word delete and Ctrl+U line clear", async () => {
        const harness = mountSearch(items, { exitOnReturn: true });
        await flush();

        expect(harness.get().isSearching).toBe(false);
        expect(await harness.send("a")).toBe("ignored");
        expect(await harness.send("/", { ctrl: true })).toBe("ignored");

        expect(await harness.send("/")).toBe("handled");
        expect(harness.get().isSearching).toBe(true);

        // Ctrl+U / Ctrl+W on empty query are consumed without leaving search mode
        expect(await harness.send("u", { ctrl: true })).toBe("handled");
        expect(await harness.send("w", { ctrl: true })).toBe("handled");
        expect(harness.get().isSearching).toBe(true);

        expect(await harness.send("refactor auth")).toBe("query_changed");
        expect(harness.get().query).toBe("refactor auth");
        expect(harness.get().filteredItems.map((i) => i.id)).toEqual(["1"]);

        // Ctrl+W removes the last word ("auth"), keeping "refactor"
        expect(await harness.send("w", { ctrl: true })).toBe("query_changed");
        expect(harness.get().query).toBe("refactor");
        expect(harness.get().isSearching).toBe(true);
        expect(harness.get().filteredItems.map((i) => i.id)).toEqual(["1", "2"]);

        // Ctrl+U clears the entire query while staying in search mode
        expect(await harness.send("u", { ctrl: true })).toBe("query_changed");
        expect(harness.get().query).toBe("");
        expect(harness.get().isSearching).toBe(true);
        expect(harness.get().filteredItems).toHaveLength(3);

        // Backspace on empty query exits search mode
        expect(await harness.send("", { backspace: true })).toBe("handled");
        expect(harness.get().isSearching).toBe(false);
    });

    it("preserves query on Return with exitOnReturn and clears on Esc", async () => {
        const harness = mountSearch(items, { exitOnReturn: true });
        await flush();

        await harness.send("/");
        await harness.send("footer");
        expect(harness.get().filteredItems.map((i) => i.id)).toEqual(["3"]);

        expect(await harness.send("", { return: true })).toBe("handled");
        expect(harness.get().isSearching).toBe(false);
        expect(harness.get().query).toBe("footer");

        expect(await harness.send("", { escape: true })).toBe("query_changed");
        expect(harness.get().query).toBe("");
        expect(harness.get().filteredItems).toHaveLength(3);

        expect(await harness.send("", { escape: true })).toBe("ignored");
    });
});
