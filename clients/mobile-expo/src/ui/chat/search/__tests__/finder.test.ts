import { expect, test, vi } from "vitest";
import type { ChatFindResponse } from "@traycer/protocol/host/chat-find/schemas";
import { Finder } from "../finder";
import type { LoadedMatch } from "../item-text";
import type { FindResult } from "../store";

/** A chat of ten messages, of which the last ones are loaded. */
function chat(options: {
  readonly loaded: readonly number[];
  readonly pages: Readonly<Record<string, ChatFindResponse>>;
  /** Messages the computer names that turn out not to show the text. */
  readonly hidden: readonly number[];
}) {
  const loaded = new Set(options.loaded);
  const seen: string[] = [];
  const results: FindResult[] = [];
  const asked: (string | null)[] = [];
  const finder: Finder = new Finder({
    corpus: "conversation",
    loaded: () =>
      [...loaded]
        .filter((at) => !options.hidden.includes(at))
        .sort((a, b) => a - b)
        .map((at): LoadedMatch => ({
          key: `row-${at}`,
          records: [`m${at}`],
          ordinal: at,
          place: null,
        })),
    placement: () => ({
      epoch: 1,
      complete: true,
      skeletonState: "",
      rowSortKey: () => null,
      placeHit: ({ messageId }) => {
        const at = Number(messageId.slice(1));
        return loaded.has(at)
          ? { kind: "loaded" }
          : {
              kind: "unhydrated",
              held: false,
              sortKey: at,
              targets: [messageId],
            };
      },
    }),
    page: async (_query, cursor) => {
      asked.push(cursor);
      return options.pages[cursor ?? "first"];
    },
    show: (key) => seen.push(key),
    goTo: async (messageId) => {
      loaded.add(Number(messageId.slice(1)));
      queueMicrotask(() => finder.refresh());
      return true;
    },
    publish: (result) => results.push(result),
  });
  return { finder, seen, asked, result: () => results.at(-1) };
}

const hits = (at: readonly number[], nextCursor: string | null) => ({
  hits: at.map((n) => ({ messageId: `m${n}`, createdAt: n })),
  nextCursor,
});

test("starts at the newest match and steps back into messages not loaded", async () => {
  const { finder, seen, asked, result } = chat({
    loaded: [8, 9],
    pages: { first: hits([9, 8, 5], "p2"), p2: hits([2], null) },
    hidden: [],
  });
  finder.search("word", false);
  expect(seen).toEqual(["row-9"]);
  await vi.waitFor(() =>
    expect(result()).toEqual({
      at: 1,
      key: "row-9",
      count: 3,
      more: true,
      searching: false,
    }),
  );
  finder.step("older");
  finder.step("older");
  await vi.waitFor(() => expect(seen).toEqual(["row-9", "row-8", "row-5"]));
  expect(asked).toEqual([null]);
  finder.step("older");
  await vi.waitFor(() => expect(seen.at(-1)).toBe("row-2"));
  expect(asked).toEqual([null, "p2"]);
  expect(result()).toEqual({
    at: 4,
    key: "row-2",
    count: 4,
    more: false,
    searching: false,
  });
  finder.step("older");
  expect(seen.at(-1)).toBe("row-9");
  finder.close();
});

test("passes over a message that does not show the text", async () => {
  vi.useFakeTimers();
  const { finder, seen, result } = chat({
    loaded: [9],
    pages: { first: hits([9, 6, 4], null) },
    hidden: [6],
  });
  finder.search("word", false);
  await vi.advanceTimersByTimeAsync(0);
  finder.step("older");
  await vi.advanceTimersByTimeAsync(2000);
  expect(seen).toEqual(["row-9", "row-4"]);
  expect(result()).toEqual({
    at: 2,
    key: "row-4",
    count: 2,
    more: false,
    searching: false,
  });
  finder.step("newer");
  expect(seen.at(-1)).toBe("row-9");
  finder.close();
  vi.useRealTimers();
});

test("reads on until a page names something, then says there is nothing", async () => {
  const { finder, seen, asked, result } = chat({
    loaded: [],
    pages: { first: hits([], "p2"), p2: hits([], null) },
    hidden: [],
  });
  finder.search("word", false);
  expect(result()).toMatchObject({ count: 0, searching: true });
  await vi.waitFor(() =>
    expect(result()).toEqual({
      at: null,
      key: null,
      count: 0,
      more: false,
      searching: false,
    }),
  );
  expect(asked).toEqual([null, "p2"]);
  expect(seen).toEqual([]);
});
