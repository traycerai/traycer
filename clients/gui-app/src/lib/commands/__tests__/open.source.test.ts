import { describe, expect, it } from "vitest";
import {
  OPENER_ROOT_GROUPS,
  openSource,
  orderOpenerRootItems,
} from "@/lib/commands/sources/open.source";
import { deletedArtifactsOpenerItem } from "@/lib/commands/sources/open/deleted-artifacts-leaf";
import { readSyncItems } from "./source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";

function noopRouter(): KeybindingRouter {
  return {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

function ctx(targetGroupId: string | null): CommandContext {
  return {
    pathname: "/",
    router: noopRouter(),
    activeTabId: "tab-1",
    activeEpicId: "epic-1",
    focusedComposerKind: null,
    targetGroupId,
  };
}

function rootItems(): ReadonlyArray<CommandItem> {
  const target = ctx("group-1");
  return orderOpenerRootItems([
    ...readSyncItems(openSource.getItems(target)),
    deletedArtifactsOpenerItem(target, "host-1"),
  ]);
}

function itemById(id: string): CommandItem {
  const item = rootItems().find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`no root item ${id}`);
  return item;
}

describe("openSource", () => {
  it("emits nothing for the global palette (no bound target)", () => {
    expect(readSyncItems(openSource.getItems(ctx(null)))).toEqual([]);
  });

  it("orders the root by the categorized grid, left to right then down", () => {
    const items = rootItems();
    expect(items.map((item) => item.label)).toEqual([
      "Bots",
      "Threads",
      "Workers",
      "Worker office",
      "Bots in 3D",
      "Files",
      "Diff",
      "Artifacts",
      "Deleted artifacts",
      "Terminals",
      "Browser",
      "Text search",
      "Mobile simulators",
    ]);
    expect(items.map((item) => item.id)).toEqual(
      OPENER_ROOT_GROUPS.flatMap((group) => group.itemIds),
    );
    expect(OPENER_ROOT_GROUPS.map((group) => group.heading)).toEqual([
      "Conversations",
      "Workspace",
      "Tools",
    ]);
    for (const item of items) {
      expect(item.group).toBe("open");
    }
  });

  it("leaves the deleted-artifacts slot out when the leaf is not offered", () => {
    const labels = orderOpenerRootItems(
      readSyncItems(openSource.getItems(ctx("group-1"))),
    ).map((item) => item.label);
    expect(labels).toHaveLength(12);
    expect(labels.slice(5, 8)).toEqual(["Files", "Diff", "Artifacts"]);
    expect(labels[8]).toBe("Terminals");
  });

  it("keeps items outside the layout after the placed ones", () => {
    const extra = deletedArtifactsOpenerItem(ctx("group-1"), "host-1");
    const unknown: CommandItem = { ...extra, id: "open:extra", label: "Extra" };
    const ordered = orderOpenerRootItems([unknown, ...rootItems()]);
    expect(ordered.at(-1)?.id).toBe("open:extra");
    expect(ordered[0]?.id).toBe("open:category:bots");
  });

  it("keeps stable ids and sub-page ids for the moved categories", () => {
    const expected = [
      ["Bots", "open:category:bots", "open:bots"],
      ["Threads", "open:category:threads", "open:threads"],
      ["Workers", "open:category:agents", "open:agents"],
      ["Files", "open:category:files", "open:files"],
      ["Diff", "open:category:diff", "open:diff"],
      ["Artifacts", "open:category:artifacts", "open:artifacts"],
      ["Terminals", "open:category:terminals", "open:terminals"],
      ["Browser", "open:category:browser", "open:browser"],
      ["Text search", "open:category:search", "open:search"],
      ["Mobile simulators", "open:category:simulators", "open:simulators"],
    ] as const;
    for (const [label, id, subpageId] of expected) {
      const item = itemById(id);
      expect(item.label).toBe(label);
      expect(item.subpage?.id).toBe(subpageId);
      expect(item.subpage?.title).toBe(label);
    }
  });

  it("keeps legacy chat and agent vocabulary reaching Bots, Threads and Workers", () => {
    expect(itemById("open:category:bots").keywords).toEqual(
      expect.arrayContaining([
        "bot",
        "bots",
        "chat",
        "chats",
        "agent",
        "agents",
      ]),
    );
    expect(itemById("open:category:threads").keywords).toEqual(
      expect.arrayContaining(["thread", "threads", "chat", "chats"]),
    );
    expect(itemById("open:category:agents").keywords).toEqual(
      expect.arrayContaining([
        "worker",
        "workers",
        "agent",
        "agents",
        "chat",
        "chats",
      ]),
    );
  });

  it("opens the communication graph and deleted artifacts directly, with no sub-page step", () => {
    const commGraph = itemById("open:comm-graph");
    expect(commGraph.subpage).toBeNull();
    expect(commGraph.label).toBe("Worker office");
    expect(commGraph.keywords).toEqual(
      expect.arrayContaining([
        "worker",
        "workers",
        "agent",
        "agents",
        "office",
        "graph",
        "a2a",
      ]),
    );
    expect(itemById("open:deleted-artifacts").subpage).toBeNull();
  });

  it("every category entry carries a pushable sub-page", () => {
    const categories = rootItems().filter((item) =>
      item.id.startsWith("open:category:"),
    );
    expect(categories).toHaveLength(10);
    for (const item of categories) {
      expect(item.subpage).not.toBeNull();
      expect(item.subpage?.id).toBe(item.id.replace("open:category:", "open:"));
    }
  });
});
