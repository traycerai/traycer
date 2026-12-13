import { describe, expect, it } from "vitest";
import type { TreeNode } from "@/stores/epics/open-epic/types";
import {
  chatSearchTitle,
  expandMatchesToVisibleIds,
  matchChatSearchRows,
} from "@/components/epic-canvas/sidebar/chat-search-fuzzy";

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
