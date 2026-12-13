import { describe, expect, it } from "vitest";
import {
  chatTreeBotFoldId,
  flattenBotsTreeRows,
  placeCloudEntries,
  type ChatTreeBotEntry,
  type ChatTreeChildPlacement,
  type ChatTreeRow,
  type FlattenBotsTreeRowsInput,
} from "@/components/epic-canvas/sidebar/chat-tree-rows";
import { DEFAULT_SORT_MODE, makeNodeComparator } from "@/lib/epic-sort";
import {
  cloudChatSortable,
  type UnifiedCloudChatEntry,
} from "@/lib/chats/unified-chat-list";
import {
  chatNode,
  cloudEntry,
  cloudSummary,
  flattenInput,
  treeOf,
} from "./chat-tree-row-fixtures";

/**
 * The Bots panel's rows: each bot, its workers one level in, then the
 * "without a bot" and "archived" groups.
 */

function ownBot(id: string): ChatTreeBotEntry {
  return { ref: { kind: "own", key: id }, nodeId: id };
}

function describeRows(rows: readonly ChatTreeRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === "heading") return `${row.depth}:#${row.heading}`;
    if (row.kind === "bot") return `${row.depth}:bot ${row.nodeId}`;
    return `${row.depth}:${row.nodeId}`;
  });
}

const BY_NEWEST = makeNodeComparator(DEFAULT_SORT_MODE);

/** A bot the panel lists (ids starting "bot") is skipped; any other chat is a row. */
function placeByName(nodeId: string): ChatTreeChildPlacement {
  return nodeId.startsWith("bot") ? "skip" : "row";
}

function botsInput(
  overrides: Partial<FlattenBotsTreeRowsInput>,
): FlattenBotsTreeRowsInput {
  const {
    listEntries: _entries,
    pendingRoots: _pending,
    ...base
  } = flattenInput({ comparator: BY_NEWEST });
  const bots = overrides.bots ?? [];
  const archivedBots = overrides.archivedBots ?? [];
  // The panel opens each bot by default.
  const expandedIds = new Set([
    ...bots.map(chatTreeBotFoldId),
    ...archivedBots,
    ...(overrides.expandedIds ?? []),
  ]);
  return {
    ...base,
    childPlacement: placeByName,
    bots: [],
    cloudChildrenOf: () => [],
    withoutBotRootIds: [],
    withoutBotCloud: [],
    cloudSortable: (entry) => cloudChatSortable(entry.chat),
    pendingRoots: [],
    archivedBots: [],
    showArchivedBots: false,
    revealBotIds: new Set(),
    searching: false,
    ...overrides,
    expandedIds,
  };
}

describe("flattenBotsTreeRows", () => {
  it("lists the bots in the order given, with their workers one level in", () => {
    const tree = treeOf([
      chatNode("botB", null, 5),
      chatNode("botA", null, 9),
      chatNode("w1", "botA", 10),
      chatNode("w2", "botB", 20),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({ tree, bots: [ownBot("botB"), ownBot("botA")] }),
    );

    expect(describeRows(rows)).toEqual([
      "0:bot botB",
      "1:w2",
      "0:bot botA",
      "1:w1",
    ]);
    expect(rows[1].parentKey).toBe(rows[0].key);
  });

  it("marks a bot with workers as open with children, and one without as neither", () => {
    const tree = treeOf([
      chatNode("botA", null, 9),
      chatNode("botB", null, 8),
      chatNode("w1", "botA", 10),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({ tree, bots: [ownBot("botA"), ownBot("botB")] }),
    );

    expect(rows.find((row) => row.nodeId === "botA")).toMatchObject({
      kind: "bot",
      hasChildren: true,
      expanded: true,
    });
    expect(rows.find((row) => row.nodeId === "botB")).toMatchObject({
      kind: "bot",
      hasChildren: false,
      expanded: false,
    });
  });

  it("draws a thread as a row under its bot, with its workers one level in it", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("w-mid", "botA", 20),
      chatNode("th1", "botA", 99),
      chatNode("w-new", "th1", 30),
      chatNode("w-old", "th1", 10),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({
        tree,
        bots: [ownBot("botA")],
        expandedIds: new Set(["th1"]),
      }),
    );

    expect(describeRows(rows)).toEqual([
      "0:bot botA",
      "1:th1",
      "2:w-new",
      "2:w-old",
      "1:w-mid",
    ]);
  });

  it("draws a bot the panel does not list as a row, its workers under it", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("ubx", "botA", 50),
      chatNode("w1", "ubx", 10),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({
        tree,
        bots: [ownBot("botA")],
        expandedIds: new Set(["ubx"]),
      }),
    );

    expect(describeRows(rows)).toEqual(["0:bot botA", "1:ubx", "2:w1"]);
    expect(rows[1]).toMatchObject({ kind: "local", hasChildren: true });
  });

  it("folds a bot's rows unless its fold id is expanded, and says how it stands", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("w1", "botA", 10),
    ]);
    const input = botsInput({ tree, bots: [ownBot("botA")] });
    const folded = flattenBotsTreeRows({ ...input, expandedIds: new Set() });

    expect(describeRows(folded)).toEqual(["0:bot botA"]);
    expect(folded[0]).toMatchObject({ hasChildren: true, expanded: false });
    expect(describeRows(flattenBotsTreeRows(input))).toEqual([
      "0:bot botA",
      "1:w1",
    ]);
  });

  it("keys a teammate's bot fold by its row key, not its chat id", () => {
    const entry: ChatTreeBotEntry = {
      ref: { kind: "teammate", key: "cloud:tbot" },
      nodeId: "tbot",
    };

    expect(chatTreeBotFoldId(entry)).toBe("cloud:tbot");
    expect(chatTreeBotFoldId(ownBot("botA"))).toBe("botA");
  });

  it("skips a bot started under a worker, with everything under it", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("w1", "botA", 10),
      chatNode("botNested", "w1", 20),
      chatNode("under-nested", "botNested", 30),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({
        tree,
        bots: [ownBot("botA")],
        expandedIds: new Set(["w1"]),
      }),
    );

    expect(describeRows(rows)).toEqual(["0:bot botA", "1:w1"]);
  });

  it("narrows to the visible workers", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("w1", "botA", 10),
      chatNode("w2", "botA", 20),
    ]);
    const rows = flattenBotsTreeRows(
      botsInput({
        tree,
        bots: [ownBot("botA")],
        visibleIds: new Set(["botA", "w1"]),
      }),
    );

    expect(describeRows(rows)).toEqual(["0:bot botA", "1:w1"]);
  });

  it("opens a worker's own workers only while it is expanded", () => {
    const tree = treeOf([
      chatNode("botA", null, 1),
      chatNode("w1", "botA", 10),
      chatNode("w1a", "w1", 5),
    ]);
    const collapsed = flattenBotsTreeRows(
      botsInput({ tree, bots: [ownBot("botA")] }),
    );
    const open = flattenBotsTreeRows(
      botsInput({
        tree,
        bots: [ownBot("botA")],
        expandedIds: new Set(["w1"]),
      }),
    );

    expect(describeRows(collapsed)).toEqual(["0:bot botA", "1:w1"]);
    expect(describeRows(open)).toEqual(["0:bot botA", "1:w1", "2:w1a"]);
  });

  describe("without a bot", () => {
    it("draws no heading while the group has no rows", () => {
      const rows = flattenBotsTreeRows(botsInput({}));
      expect(rows).toEqual([]);
    });

    it("lists root workers under their heading with the count", () => {
      const tree = treeOf([
        chatNode("botA", null, 1),
        chatNode("r1", null, 10),
        chatNode("r2", null, 20),
      ]);
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          bots: [ownBot("botA")],
          withoutBotRootIds: ["r1", "r2"],
          withoutBotCloud: [cloudEntry(cloudSummary("c1", null, "Shared"), [])],
        }),
      );

      expect(describeRows(rows)).toEqual([
        "0:bot botA",
        "0:#without-bot",
        "0:c1",
        "0:r2",
        "0:r1",
      ]);
      expect(rows[1]).toMatchObject({ kind: "heading", count: 3 });
    });

    it("sorts the local and the cloud rows together by last activity", () => {
      const tree = treeOf([
        chatNode("r1", null, 300),
        chatNode("g1", null, 200),
      ]);
      const cloud = cloudEntry(
        {
          ...cloudSummary("cr", null, "Shared"),
          metadataUpdatedAt: 999,
          publishedAt: 999,
        },
        [],
      );
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          withoutBotRootIds: ["g1", "r1"],
          withoutBotCloud: [cloud],
        }),
      );

      expect(describeRows(rows)).toEqual([
        "0:#without-bot",
        "0:cr",
        "0:r1",
        "0:g1",
      ]);
    });

    it("lists a thread whose bot is gone as a row, with its workers under it", () => {
      const tree = treeOf([
        chatNode("th1", null, 50),
        chatNode("w-a", "th1", 10),
        chatNode("w-b", "th1", 20),
        chatNode("botGone", null, 60),
      ]);
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          withoutBotRootIds: ["th1", "botGone"],
          expandedIds: new Set(["th1"]),
        }),
      );

      expect(describeRows(rows)).toEqual([
        "0:#without-bot",
        "0:th1",
        "1:w-b",
        "1:w-a",
      ]);
    });

    it("draws the roots being created last, as pending rows", () => {
      const tree = treeOf([chatNode("r1", null, 10)]);
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          withoutBotRootIds: ["r1"],
          pendingRoots: [{ key: "pending:1", name: "Fresh agent" }],
        }),
      );

      expect(rows.map((row) => row.kind)).toEqual([
        "heading",
        "local",
        "pending",
      ]);
      expect(rows[2]).toMatchObject({
        kind: "pending",
        key: "pending:1",
        name: "Fresh agent",
      });
      expect(rows[0]).toMatchObject({ count: 2 });
    });
  });

  describe("archived bots", () => {
    const tree = treeOf([
      chatNode("arch1", null, 1),
      chatNode("arch2", null, 2),
      chatNode("wa", "arch1", 10),
    ]);

    it("draws the heading with count 0 while they are shown and none exist", () => {
      const rows = flattenBotsTreeRows(
        botsInput({ tree: treeOf([]), showArchivedBots: true }),
      );

      expect(describeRows(rows)).toEqual(["0:#archived"]);
      expect(rows[0]).toMatchObject({ kind: "heading", count: 0 });
    });

    it("lists each archived bot with its workers when they are shown", () => {
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          archivedBots: ["arch1", "arch2"],
          showArchivedBots: true,
        }),
      );

      expect(describeRows(rows)).toEqual([
        "0:#archived",
        "0:bot arch1",
        "1:wa",
        "0:bot arch2",
      ]);
      expect(rows[0]).toMatchObject({ count: 2 });
      expect(rows[1]).toMatchObject({
        bot: { kind: "archived", key: "arch1" },
      });
    });

    it("draws nothing while they are hidden and no worker shows under them", () => {
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          archivedBots: ["arch1", "arch2"],
          showArchivedBots: false,
          visibleIds: new Set(),
        }),
      );

      expect(rows).toEqual([]);
    });

    it("lists only the archived bot a shown worker sits under while they are hidden", () => {
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          archivedBots: ["arch1", "arch2"],
          showArchivedBots: false,
        }),
      );

      expect(describeRows(rows)).toEqual([
        "0:#archived",
        "0:bot arch1",
        "1:wa",
      ]);
      expect(rows[0]).toMatchObject({ count: 1 });
    });
  });

  describe("archived bots a reveal lands on", () => {
    const tree = treeOf([
      chatNode("arch1", null, 1),
      chatNode("arch2", null, 2),
      chatNode("wa", "arch1", 10),
    ]);

    it("lists an archived bot with no rows while a reveal lands on it, whatever the archive view", () => {
      const rows = flattenBotsTreeRows(
        botsInput({
          tree,
          archivedBots: ["arch1", "arch2"],
          showArchivedBots: false,
          visibleIds: new Set(),
          revealBotIds: new Set(["arch2"]),
        }),
      );

      expect(describeRows(rows)).toEqual(["0:#archived", "0:bot arch2"]);
    });
  });

  describe("while the panel searches", () => {
    it("lists only the bots that hold a match, each open, and no empty group", () => {
      const tree = treeOf([
        chatNode("botA", null, 9),
        chatNode("botB", null, 8),
        chatNode("w1", "botA", 10),
      ]);
      const input = botsInput({
        tree,
        bots: [ownBot("botA"), ownBot("botB")],
        showArchivedBots: true,
        archivedBots: ["arch1"],
        visibleIds: new Set(["botA", "w1"]),
        searching: true,
      });
      const rows = flattenBotsTreeRows({ ...input, expandedIds: new Set() });

      expect(describeRows(rows)).toEqual(["0:bot botA", "1:w1"]);
    });
  });

  describe("a teammate's bot", () => {
    it("lists its cloud rows from cloudChildrenOf, one level in", () => {
      const worker = cloudEntry(cloudSummary("tw1", "tbot", "Worker"), []);
      const seen: string[] = [];
      const rows = flattenBotsTreeRows(
        botsInput({
          bots: [
            { ref: { kind: "teammate", key: "cloud:tbot" }, nodeId: "tbot" },
          ],
          cloudChildrenOf: (botKey) => {
            seen.push(botKey);
            return [worker];
          },
        }),
      );

      expect(seen).toEqual(["cloud:tbot"]);
      expect(describeRows(rows)).toEqual(["0:bot tbot", "1:tw1"]);
      expect(rows[1]).toMatchObject({ kind: "cloud", parentKey: rows[0].key });
      expect(rows[0]).toMatchObject({ hasChildren: true, expanded: true });
    });
  });
});

describe("placeCloudEntries", () => {
  const compare = (
    a: UnifiedCloudChatEntry,
    b: UnifiedCloudChatEntry,
  ): number => (a.chat.title ?? "").localeCompare(b.chat.title ?? "");
  const placeByTitle = (
    entry: UnifiedCloudChatEntry,
  ): ChatTreeChildPlacement => {
    const title = entry.chat.title ?? "";
    if (title.startsWith("thread")) return "lift";
    if (title.startsWith("bot")) return "skip";
    return "row";
  };
  const titles = (
    entries: readonly UnifiedCloudChatEntry[],
  ): (string | null)[] => entries.map((entry) => entry.chat.title);
  const entryTitled = (
    title: string,
    children: readonly UnifiedCloudChatEntry[],
  ): UnifiedCloudChatEntry =>
    cloudEntry(cloudSummary(title, null, title), children);

  it("replaces a lifted row by its rows, sorted in with its siblings", () => {
    const placed = placeCloudEntries(
      [
        entryTitled("m", []),
        entryTitled("thread", [entryTitled("z", []), entryTitled("a", [])]),
      ],
      placeByTitle,
      compare,
    );

    expect(titles(placed)).toEqual(["a", "m", "z"]);
  });

  it("drops a skipped row with its rows and places at every level", () => {
    const placed = placeCloudEntries(
      [
        entryTitled("keep", [
          entryTitled("bot-inner", [entryTitled("hidden", [])]),
          entryTitled("thread", [entryTitled("lifted", [])]),
        ]),
      ],
      placeByTitle,
      compare,
    );

    expect(placed).toHaveLength(1);
    expect(titles(placed[0].children)).toEqual(["lifted"]);
  });

  it("keeps the given order when nothing is lifted", () => {
    const placed = placeCloudEntries(
      [entryTitled("z", []), entryTitled("a", [])],
      placeByTitle,
      compare,
    );

    expect(titles(placed)).toEqual(["z", "a"]);
  });
});
