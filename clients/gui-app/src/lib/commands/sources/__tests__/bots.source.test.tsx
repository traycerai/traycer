import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { buildPinnedBucket, buildRecentsBucket } from "@/lib/commands/grouping";
import { botsSource } from "@/lib/commands/sources/bots.source";
import { useCommandItems } from "@/lib/commands/use-command-items";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

// The task list reads the host's history query, which needs a host runtime the
// bot rows do not.
vi.mock("@/lib/commands/sources/epics.source", () => ({
  epicsSource: { id: "epics", useItems: () => [] },
}));

const TASK_ID = "task-bots-source";
const OTHER_TASK_ID = "task-bots-source-other";
const VIEWER = "viewer-user";
const SAVED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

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
    navigateNestedFocus: vi.fn(),
  };
}

function ctxFor(
  activeEpicId: string | null,
  activeTabId: string | null,
): CommandContext {
  return {
    pathname: "/",
    router: noopRouter(),
    activeTabId,
    activeEpicId,
    focusedComposerKind: null,
    targetGroupId: null,
  };
}

function bot(
  id: string,
  title: string,
  archivedAt: number | null,
  userId: string | null,
) {
  return chatProjection(id, {
    title,
    userId,
    chatKind: "bot",
    hostId: TEST_HOST_ID,
    archivedAt,
  });
}

function warmTask(): void {
  warmEpic(TASK_ID, [
    bot("chat-bot-docs", "Docs writer", null, null),
    bot("chat-bot-release", "Release helper", null, null),
    bot("chat-bot-old", "Retired planner", 1_700_000_000, null),
    chatProjection("chat-agent", {
      title: "Link validator",
      chatKind: "agent",
      parentId: "chat-bot-docs",
      hostId: TEST_HOST_ID,
    }),
    chatProjection("chat-thread", {
      title: "Rollout question",
      chatKind: "thread",
      threadOf: "chat-bot-docs",
      parentId: "chat-bot-docs",
      hostId: TEST_HOST_ID,
    }),
  ]);
}

function itemsOf(ctx: CommandContext): ReadonlyArray<CommandItem> {
  return renderHook(() => botsSource.useItems(ctx)).result.current;
}

function rowFor(
  items: ReadonlyArray<CommandItem>,
  chatId: string,
): CommandItem {
  const row = items.find((item) => item.id === `bot:${TASK_ID}:${chatId}`);
  if (row === undefined) throw new Error(`no row for ${chatId}`);
  return row;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useCommandPaletteStore.setState({ pinnedIds: [], recentIds: [] });
});

afterEach(coolAllEpics);

describe("botsSource", () => {
  it("lists the open task's live bots by name, and no archived bot, agent or thread", () => {
    warmTask();

    const items = itemsOf(ctxFor(TASK_ID, null));

    expect(items.map((item) => [item.id, item.label, item.group])).toEqual([
      [`bot:${TASK_ID}:chat-bot-docs`, "Docs writer", "bots"],
      [`bot:${TASK_ID}:chat-bot-release`, "Release helper", "bots"],
    ]);
  });

  it("carries each bot's saved appearance or null in botMark", () => {
    warmEpic(TASK_ID, [
      chatProjection("chat-bot-docs", {
        title: "Docs writer",
        chatKind: "bot",
        hostId: TEST_HOST_ID,
        appearance: SAVED_LOOK,
      }),
      bot("chat-bot-release", "Release helper", null, null),
    ]);

    const items = itemsOf(ctxFor(TASK_ID, null));

    expect(items.map((item) => item.botMark)).toEqual([
      { taskId: TASK_ID, chatId: "chat-bot-docs", appearance: SAVED_LOOK },
      { taskId: TASK_ID, chatId: "chat-bot-release", appearance: null },
    ]);
  });

  it("carries botMark with null appearance for a legacy record with no host", () => {
    warmEpic(TASK_ID, [
      chatProjection("chat-bot-legacy", {
        title: "Legacy helper",
        chatKind: "bot",
        hostId: null,
      }),
    ]);

    expect(
      rowFor(itemsOf(ctxFor(TASK_ID, null)), "chat-bot-legacy").botMark,
    ).toEqual({ taskId: TASK_ID, chatId: "chat-bot-legacy", appearance: null });
  });

  it("lists nothing when no task is open", () => {
    warmTask();

    expect(itemsOf(ctxFor(null, null))).toEqual([]);
  });

  it("leaves out the bot whose tab is in front and keeps the other bots", () => {
    warmTask();
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    const front: EpicNodeRef = {
      id: "chat-bot-docs",
      instanceId: "inst-front",
      type: "chat",
      name: "Docs writer",
      hostId: TEST_HOST_ID,
    };
    useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, front);

    const items = itemsOf(ctxFor(TASK_ID, tabId));

    expect(items.map((item) => item.id)).toEqual([
      `bot:${TASK_ID}:chat-bot-release`,
    ]);
  });

  it("opens the bot's tab in the task's bots pane when its row runs", () => {
    warmTask();
    const tabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
    const ctx = ctxFor(TASK_ID, tabId);
    const items = itemsOf(ctx);

    act(() => {
      void rowFor(items, "chat-bot-release").run(ctx);
    });

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(paneLayout(canvas)).toEqual([
      { role: "bots", tabs: ["chat-bot-release"] },
    ]);
  });

  function publishedCopyOf(chatId: string, ownerUserId: string) {
    return makePublishedChatTileRef({
      taskId: TASK_ID,
      chatId,
      ownerUserId,
      ownerHostId: TEST_HOST_ID,
      name: "Published copy",
      hostId: TEST_HOST_ID,
    });
  }

  function warmOwnBots(): string {
    warmEpic(TASK_ID, [
      bot("chat-bot-docs", "Docs writer", null, VIEWER),
      bot("chat-bot-release", "Release helper", null, VIEWER),
    ]);
    return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  }

  it("keeps the bot listed while a teammate's published copy with its id is in front", () => {
    const tabId = warmOwnBots();
    useEpicCanvasStore
      .getState()
      .openBotsPaneTileInTab(
        tabId,
        publishedCopyOf("chat-bot-docs", "teammate-user"),
      );

    const items = itemsOf(ctxFor(TASK_ID, tabId));

    expect(items.map((item) => item.id)).toEqual([
      `bot:${TASK_ID}:chat-bot-docs`,
      `bot:${TASK_ID}:chat-bot-release`,
    ]);
  });

  it("leaves the bot out while the person's own published copy of it is in front", () => {
    const tabId = warmOwnBots();
    useEpicCanvasStore
      .getState()
      .openBotsPaneTileInTab(tabId, publishedCopyOf("chat-bot-docs", VIEWER));

    const items = itemsOf(ctxFor(TASK_ID, tabId));

    expect(items.map((item) => item.id)).toEqual([
      `bot:${TASK_ID}:chat-bot-release`,
    ]);
  });

  describe("a pin or recent made in another task", () => {
    function warmTwoTasks(): void {
      warmEpic(TASK_ID, [bot("chat-d1", "Original", null, null)]);
      warmEpic(OTHER_TASK_ID, [bot("chat-d1", "Unrelated", null, null)]);
    }

    function pinAndRunInFirstTask(): void {
      const ctx = ctxFor(TASK_ID, null);
      const [row] = itemsOf(ctx);
      useCommandPaletteStore.setState({
        pinnedIds: [row.id],
        recentIds: [row.id],
      });
    }

    it("does not pin the other task's bot that has the same chat id", () => {
      warmTwoTasks();
      pinAndRunInFirstTask();

      const items = itemsOf(ctxFor(OTHER_TASK_ID, null));
      const { pinnedIds } = useCommandPaletteStore.getState();

      expect(items.map((item) => item.id)).not.toContain(pinnedIds[0]);
      expect(buildPinnedBucket(pinnedIds, items)).toBeNull();
    });

    it("does not list the other task's bot that has the same chat id as recent", () => {
      warmTwoTasks();
      pinAndRunInFirstTask();

      const items = itemsOf(ctxFor(OTHER_TASK_ID, null));
      const { recentIds } = useCommandPaletteStore.getState();

      expect(buildRecentsBucket(recentIds, items)).toBeNull();
    });

    it("still pins the bot in its own task", () => {
      warmTwoTasks();
      pinAndRunInFirstTask();

      const items = itemsOf(ctxFor(TASK_ID, null));
      const { pinnedIds } = useCommandPaletteStore.getState();

      expect(
        buildPinnedBucket(pinnedIds, items)?.items.map((item) => item.label),
      ).toEqual(["Original"]);
    });
  });
});

describe("useCommandItems", () => {
  it("includes the open task's bot rows", () => {
    warmTask();

    const { items } = renderHook(() => useCommandItems(ctxFor(TASK_ID, null)))
      .result.current;

    expect(
      items.filter((item) => item.group === "bots").map((item) => item.id),
    ).toEqual([
      `bot:${TASK_ID}:chat-bot-docs`,
      `bot:${TASK_ID}:chat-bot-release`,
    ]);
  });
});
