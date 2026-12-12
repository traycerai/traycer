import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { botsSource } from "@/lib/commands/sources/bots.source";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

const TASK_ID = "task-bots-source";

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

function bot(id: string, title: string, archivedAt: number | null = null) {
  return chatProjection(id, {
    title,
    chatKind: "bot",
    hostId: TEST_HOST_ID,
    archivedAt,
  });
}

function warmTask(): void {
  warmEpic(TASK_ID, [
    bot("chat-bot-docs", "Docs writer"),
    bot("chat-bot-release", "Release helper"),
    bot("chat-bot-old", "Retired planner", 1_700_000_000),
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
  const row = items.find((item) => item.id === `bot:${chatId}`);
  if (row === undefined) throw new Error(`no row for ${chatId}`);
  return row;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(coolAllEpics);

describe("botsSource", () => {
  it("lists the open task's live bots by name, and no archived bot, agent or thread", () => {
    warmTask();

    const items = itemsOf(ctxFor(TASK_ID, null));

    expect(items.map((item) => [item.id, item.label, item.group])).toEqual([
      ["bot:chat-bot-docs", "Docs writer", "bots"],
      ["bot:chat-bot-release", "Release helper", "bots"],
    ]);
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

    expect(items.map((item) => item.id)).toEqual(["bot:chat-bot-release"]);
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
});
