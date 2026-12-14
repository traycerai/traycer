import type { IFuseOptions } from "fuse.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "@/stores/epics/open-epic/types";
import {
  chatSearchMatcher,
  chatSearchTitle,
  expandMatchesToVisibleIds,
  matchChatSearchRows,
  type ChatSearchRow,
} from "@/components/epic-canvas/sidebar/chat-search-fuzzy";

// Passthrough over the real Fuse that records how many records each instance
// holds and which of them a `search` ran over.
const fuseLog = vi.hoisted(() => ({
  built: [] as ReadonlyArray<unknown>[],
  searched: [] as ReadonlyArray<unknown>[],
}));

vi.mock("fuse.js", async (importActual) => {
  const actual = await importActual<typeof import("fuse.js")>();
  const RealFuse = actual.default;
  class RecordingFuse<T> extends RealFuse<T> {
    private readonly records: ReadonlyArray<T>;
    constructor(docs: ReadonlyArray<T>, options: IFuseOptions<T>) {
      super(docs, options);
      this.records = docs;
      fuseLog.built.push(docs);
    }
    override search(
      ...args: Parameters<InstanceType<typeof RealFuse<T>>["search"]>
    ) {
      fuseLog.searched.push(this.records);
      return super.search(...args);
    }
  }
  return { ...actual, default: RecordingFuse };
});

beforeEach(() => {
  fuseLog.built.length = 0;
  fuseLog.searched.length = 0;
});

function node(args: {
  readonly id: string;
  readonly title: string;
  readonly type: TreeNode["type"];
  readonly parentId: string | null;
}): TreeNode {
  return {
    id: args.id,
    parentId: args.parentId,
    title: args.title,
    type: args.type,
    status: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function nodeById(
  nodes: ReadonlyArray<TreeNode>,
): Readonly<Record<string, TreeNode>> {
  return Object.fromEntries(nodes.map((entry) => [entry.id, entry]));
}

describe("chatSearchTitle", () => {
  it("renders the same 'Untitled' fallback the row does", () => {
    // Searching by the visible label is the whole contract: a user who reads
    // "Untitled chat" on a row must be able to type it and find that row.
    expect(chatSearchTitle({ title: "", type: "chat" })).toBe("Untitled agent");
  });

  it("keeps the raw title for a type the display map does not know", () => {
    // Inventing a kind label here would make the row searchable by text it
    // never renders.
    expect(chatSearchTitle({ title: "Raw", type: "not-a-kind" })).toBe("Raw");
  });
});

describe("matchChatSearchRows", () => {
  const rows = [
    { id: "c1", title: "Fix the auth handshake" },
    { id: "c2", title: "Refactor the sidebar" },
  ];

  it("returns every row for an empty or whitespace query", () => {
    expect(matchChatSearchRows(rows, "")).toEqual(rows);
    expect(matchChatSearchRows(rows, "   ")).toEqual(rows);
  });

  it("matches a title fuzzily and excludes non-matches", () => {
    expect(matchChatSearchRows(rows, "handshake").map((row) => row.id)).toEqual(
      ["c1"],
    );
  });

  it("tolerates a typo", () => {
    expect(matchChatSearchRows(rows, "sidbar").map((row) => row.id)).toContain(
      "c2",
    );
  });
});

describe("expandMatchesToVisibleIds", () => {
  const nested = nodeById([
    node({ id: "p1", title: "Parent agent", type: "chat", parentId: null }),
    node({ id: "c9", title: "Nested zebra", type: "chat", parentId: "p1" }),
  ]);

  it("keeps a nested match reachable by adding its path", () => {
    const visible = expandMatchesToVisibleIds(new Set(["c9"]), nested);
    expect(visible?.has("c9")).toBe(true);
    // The parent matched nothing; it is present only as the path to the match.
    // Dropping it would hide the match behind an unrendered branch.
    expect(visible?.has("p1")).toBe(true);
  });

  it("passes null through as 'not narrowing'", () => {
    expect(expandMatchesToVisibleIds(null, nested)).toBeNull();
  });
});

/** A small seeded generator, so a failure replays. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every prefix of `text`, longest last: the box as it is typed. */
function typed(text: string): string[] {
  return Array.from({ length: text.length }, (_, i) => text.slice(0, i + 1));
}

function nearMissCorpus(): ChatSearchRow[] {
  const random = seededRandom(20260101);
  const titles = ["aXcXe", "abcde", "abcd", "xbcde", "Conductor 0421"];
  const alphabet = "abcde";
  for (let i = 0; i < 400; i += 1) {
    const length = 3 + Math.floor(random() * 8);
    let title = "";
    for (let k = 0; k < length; k += 1) {
      title += alphabet[Math.floor(random() * alphabet.length)];
    }
    titles.push(title);
  }
  for (const word of ["Conductor", "Conductr", "Cnductor", "Conduktor"]) {
    for (let i = 0; i < 40; i += 1) {
      titles.push(
        `${word} ${String(Math.floor(random() * 10000)).padStart(4, "0")}`,
      );
    }
  }
  titles.push("x".repeat(40), "Conductor 0421 ".repeat(3).trim());
  return titles.map((title, index) => ({ id: `r${index}`, title }));
}

describe("chatSearchMatcher", () => {
  it("answers every step of a typing session as a fresh search of every row does", () => {
    const rows = nearMissCorpus();
    const match = chatSearchMatcher(rows);
    const sessions: ReadonlyArray<ReadonlyArray<string>> = [
      typed("abcde"),
      typed("Conductor 0421"),
      // Backspace, then retype a different tail.
      [...typed("conductor 04"), "conductor 0", "conductor", "conductor 7"],
      // A paste jumps several characters at once.
      ["c", "conductor 04", "conductor 0421"],
      // Case change and surrounding spaces change nothing about the pattern.
      ["abc", "ABC", " abc ", "ABCD", "  abcd", "abcd  ", "AbCdE"],
      // Past one Fuse chunk, then back under it.
      [
        "conductor 0421 conductor 0421",
        "conductor 0421 conductor 0421 conductor 0421 x",
        "conductor 0421 conductor 0421 conductor 0421",
        "conductor 0421 conductor 0421",
        "conductor 04",
      ],
      ["", "   ", "ab"],
    ];
    for (const session of sessions) {
      const sessionMatch = chatSearchMatcher(rows);
      for (const query of session) {
        expect(sessionMatch(query), query).toEqual(
          matchChatSearchRows(rows, query),
        );
      }
    }
    // The matcher built once for the whole file is also right across sessions.
    for (const query of sessions.flat()) {
      expect(match(query), query).toEqual(matchChatSearchRows(rows, query));
    }
  });

  it("finds a title that matches a longer pattern but not the shorter one typed before", () => {
    const rows = [
      { id: "near", title: "aXcXe" },
      { id: "plain", title: "abcde" },
      { id: "other", title: "zzzzz" },
    ];
    // Fuse is not monotone: two errors in five characters match, two in four
    // do not. Narrowing "abcde" to the matches of "abcd" would drop "near".
    expect(matchChatSearchRows(rows, "abcd").map((r) => r.id)).not.toContain(
      "near",
    );
    expect(matchChatSearchRows(rows, "abcde").map((r) => r.id)).toContain(
      "near",
    );
    const match = chatSearchMatcher(rows);
    match("abcd");
    expect(match("abcde").map((r) => r.id)).toContain("near");
  });

  it("searches only the last keystroke's matches where no other row can match", () => {
    const rows = Array.from({ length: 3594 }, (_, index) => ({
      id: `c${index}`,
      title: `Conductor ${String(index).padStart(4, "0")}`,
    }));
    const match = chatSearchMatcher(rows);
    const query = "Conductor 0421";
    // The records each keystroke's search ran over, and its answer's size.
    const searchedOver: ReadonlyArray<unknown>[] = [];
    const answerSizes: number[] = [];
    const answers: ReadonlyArray<ChatSearchRow>[] = [];
    for (const keys of typed(query)) {
      const before = fuseLog.searched.length;
      const answer = match(keys);
      expect(fuseLog.searched.length - before).toBe(1);
      searchedOver.push(fuseLog.searched[before]);
      answerSizes.push(answer.length);
      answers.push(answer);
    }
    const builtOverRows = fuseLog.built.filter((docs) => docs === rows).length;
    typed(query).forEach((keys, index) => {
      expect(answers[index], keys).toEqual(matchChatSearchRows(rows, keys));
    });
    expect(builtOverRows).toBe(1);
    // A keystroke whose trimmed pattern extends the last and allows the same
    // errors (lengths 2, 4, 6, 7, 9, 10 as trimmed, 12, 14) runs over exactly
    // the previous answer; the rest run over every row.
    const narrowable = new Set([2, 4, 6, 7, 9, 10, 12, 14]);
    searchedOver.forEach((records, index) => {
      const length = index + 1;
      if (narrowable.has(length)) {
        expect(records, `length ${length}`).not.toBe(rows);
        expect(records, `length ${length}`).toHaveLength(
          answerSizes[index - 1],
        );
      } else {
        expect(records, `length ${length}`).toBe(rows);
      }
    });
  });
});
