import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, Text, type Key } from "ink";
import { PassThrough } from "stream";
import {
    handleListNavKey,
    handleSearchEditKey,
    useListCursor,
    type ListCursor,
} from "../useListCursor.js";

interface Item {
    id: string;
    label: string;
}

const cleanup: Array<() => void> = [];
afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

async function mountCursorHarness(initial: { items: Item[]; activeId?: string; followActive?: boolean }) {
    let latest!: ListCursor<Item>;
    function Harness(props: { items: Item[]; activeId?: string; followActive?: boolean }) {
        latest = useListCursor({
            items: props.items,
            getKey: (it) => it.id,
            isActive: props.activeId ? (it) => it.id === props.activeId : undefined,
            followActive: props.followActive,
        });
        return <Text>{latest.item?.label ?? "empty"}</Text>;
    }

    const stdout = new PassThrough();
    Object.assign(stdout, { columns: 80, rows: 10 });
    const instance = render(<Harness {...initial} />, { stdout, debug: true, patchConsole: false });
    cleanup.push(() => instance.unmount());
    await flush();

    return {
        cursor: () => latest,
        rerender: async (next: { items: Item[]; activeId?: string; followActive?: boolean }) => {
            instance.rerender(<Harness {...next} />);
            await flush();
        },
        act: async (fn: () => void) => {
            fn();
            await flush();
        },
    };
}

describe("useListCursor", () => {
    it("focuses a late-arriving active item until user moves, then stays anchored across reorders", async () => {
        const items1: Item[] = [{ id: "a", label: "Alpha" }];
        const h = await mountCursorHarness({ items: items1, activeId: "c" });
        expect(h.cursor().item?.id).toBe("a");

        const items2: Item[] = [
            { id: "a", label: "Alpha" },
            { id: "b", label: "Beta" },
            { id: "c", label: "Gamma" },
        ];
        await h.rerender({ items: items2, activeId: "c" });
        expect(h.cursor().item?.id).toBe("c");
        expect(h.cursor().index).toBe(2);

        // User moves up to 'b'; prepending a new item keeps focus anchored on 'b'.
        await h.act(() => h.cursor().moveBy(-1));
        expect(h.cursor().item?.id).toBe("b");

        await h.rerender({ items: [{ id: "z", label: "Zero" }, ...items2], activeId: "c" });
        expect(h.cursor().item?.id).toBe("b");
        expect(h.cursor().index).toBe(2);
    });

    it("anchors to item 0 after reset so live prepends do not shift focus away", async () => {
        const initial: Item[] = [
            { id: "b", label: "Beta" },
            { id: "c", label: "Gamma" },
        ];
        const h = await mountCursorHarness({ items: initial });
        await h.act(() => h.cursor().reset());
        expect(h.cursor().item?.id).toBe("b");

        await h.rerender({ items: [{ id: "a", label: "Alpha" }, ...initial] });
        expect(h.cursor().item?.id).toBe("b");
        expect(h.cursor().index).toBe(1);
    });
});

describe("handleListNavKey & handleSearchEditKey", () => {
    it("handles arrow, Ctrl+P/N, and PageUp/PageDown keys", () => {
        const moveBy = vi.fn();
        const cursor = { index: 2, count: 10, moveBy };

        expect(handleListNavKey("", { upArrow: true } as Key, cursor, 5)).toBe(true);
        expect(moveBy).toHaveBeenLastCalledWith(-1);

        expect(handleListNavKey("n", { ctrl: true } as Key, cursor, 5)).toBe(true);
        expect(moveBy).toHaveBeenLastCalledWith(1);

        expect(handleListNavKey("", { pageDown: true } as Key, cursor, 5)).toBe(true);
        expect(moveBy).toHaveBeenLastCalledWith(5);

        expect(handleListNavKey("a", {} as Key, cursor, 5)).toBe(false);
    });

    it("handles printable input, Backspace, Ctrl+W, Ctrl+U, and ignores Tab/control sequences", () => {
        let query = "";
        const update = (next: string | ((prev: string) => string)) => {
            query = typeof next === "function" ? next(query) : next;
        };

        expect(handleSearchEditKey("gpt 4o", {} as Key, query, update)).toBe(true);
        expect(query).toBe("gpt 4o");

        expect(handleSearchEditKey("", { backspace: true } as Key, query, update)).toBe(true);
        expect(query).toBe("gpt 4");

        expect(handleSearchEditKey("w", { ctrl: true } as Key, query, update)).toBe(true);
        expect(query).toBe("gpt");

        expect(handleSearchEditKey("u", { ctrl: true } as Key, query, update)).toBe(true);
        expect(query).toBe("");

        expect(handleSearchEditKey("\t", { tab: true } as Key, query, update)).toBe(false);
        expect(handleSearchEditKey("\x1b[I", {} as Key, query, update)).toBe(false);
        expect(query).toBe("");
    });
});
