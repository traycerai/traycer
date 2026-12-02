/**
 * What the task panel reads from its hooks. The bot line, read through
 * `useOpenTaskBots` over a real open-epic session and the real host
 * notification feed: a bot that stopped on an error and later ran again on its
 * own reads as Stopped only until that turn completes. And what it marks as in
 * front: the tiles on screen, which on the phone layout are the one or two
 * tiles the phone shows.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { botStateLine } from "../task-thread-state";
import { botGroup, type TaskChatRow } from "../task-bots-model";
import {
  useFrontBotChatId,
  useInFrontOnCanvas,
  useOpenTaskBots,
} from "../use-task-bots";

const viewport = vi.hoisted(() => ({
  isMobile: false,
  /** How many tiles the phone's width has room for. */
  tilesThatFit: 1,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.isMobile,
}));

vi.mock("@/hooks/ui/use-installed-app-level2-form", () => ({
  useInstalledAppTileForm: (openTiles: number) => ({
    level2: "bar",
    tiles: Math.min(openTiles, viewport.tilesThatFit),
  }),
}));

const EPIC_ID = "epic-bots";
const CHAT_ID = "c-bot";

function stoppedEntry(input: {
  readonly id: string;
  readonly updatedAt: number;
  readonly severity: "failure" | "done";
  readonly outcome: "errored" | "completed";
  readonly readAt: number | null;
  readonly automaticRecovery: boolean;
}): HostNotificationEntryV23 {
  return {
    id: input.id,
    updatedAt: input.updatedAt,
    readAt: input.readAt,
    kind: "agent.stopped",
    sourceRef: null,
    severity: input.severity,
    outcome: input.outcome,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    payload: {
      kind: "chat",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      agentName: "Builder",
      taskTitle: "Task",
      outcome: input.outcome,
      ...(input.automaticRecovery ? { automaticRecovery: true as const } : {}),
    },
  };
}

const FAILURE = stoppedEntry({
  id: `agent.failed:${CHAT_ID}:1`,
  updatedAt: 10,
  severity: "failure",
  outcome: "errored",
  readAt: null,
  automaticRecovery: false,
});

/** The row the host files for a completed turn the bot ran without the person. */
const RECOVERY = stoppedEntry({
  id: `agent.recovered:${CHAT_ID}`,
  updatedAt: 20,
  severity: "done",
  outcome: "completed",
  readAt: 20,
  automaticRecovery: true,
});

function approvalEntry(approvalId: string): HostNotificationEntryV23 {
  return {
    id: approvalId,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: approvalId,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatTitle: "Builder",
      taskTitle: "Task",
      approvalId,
    },
  };
}

function seedFeed(entries: ReadonlyArray<HostNotificationEntryV23>): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [...entries], nextCursor: null },
      summary: {
        unreadCount: entries.filter((entry) => entry.readAt === null).length,
        attentionCount: 0,
      },
    });
  });
}

function renderBots(): { readonly panelLine: () => string } {
  warmEpic(EPIC_ID, [
    chatProjection(CHAT_ID, {
      title: "Builder",
      parentId: null,
      chatKind: "bot",
      updatedAt: 1,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  const { result } = renderHook(() => useOpenTaskBots(EPIC_ID), {
    wrapper: Session,
  });
  return {
    panelLine: () => {
      const bot = result.current.find(
        (candidate) => candidate.chat.id === CHAT_ID,
      );
      if (bot === undefined) throw new Error(`${CHAT_ID} is not a bot`);
      return botStateLine(
        bot.state,
        bot.chat,
        useThreadReadStore.getState(),
        Date.now(),
      );
    },
  };
}

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("the panel's bot line", () => {
  it("a bot whose failed turn was followed by a completed turn it ran on its own no longer reads Stopped", () => {
    const { panelLine } = renderBots();

    seedFeed([FAILURE]);
    expect(panelLine()).toMatch(/^Stopped/);

    seedFeed([FAILURE, RECOVERY]);
    expect(panelLine()).not.toMatch(/^Stopped/);
  });

  it("a bot whose live session holds a pending approval reads Needs you with no notification", () => {
    const { panelLine } = renderBots();

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval-1")],
    });

    expect(panelLine()).toMatch(/^Needs you/);
  });

  it("a bot whose approval was answered elsewhere stops reading Needs you once its live session holds none", () => {
    const { panelLine } = renderBots();
    seedFeed([approvalEntry("approval-1")]);
    expect(panelLine()).toMatch(/^Needs you/);

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [],
    });

    expect(panelLine()).not.toMatch(/^Needs you/);
  });
});

const BOT: EpicCanvasTileRef = {
  id: "bot-1",
  instanceId: "inst-bot-1",
  type: "chat",
  name: "Bot",
  hostId: "host-1",
};
const THREAD: EpicCanvasTileRef = {
  id: "thread-1",
  instanceId: "inst-thread-1",
  type: "chat",
  name: "Thread",
  hostId: "host-1",
};

/** A task tab with the bot's pane on the left and the thread's on the right. */
function openTaskCanvas(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("task-1", "Task");
  act(() => {
    store.openBotsPaneTileInTab(tabId, BOT);
    store.openSidePaneTileInTab(tabId, THREAD);
  });
  return tabId;
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected a canvas for ${tabId}`);
  return canvas;
}

function paneIdOfRole(tabId: string, role: "bots" | "threads"): string {
  const pane = findPaneByRole(canvasOf(tabId).root, role);
  if (pane === null) throw new Error(`Expected a ${role} pane`);
  return pane.id;
}

function renderInFront(tabId: string, nodeIds: ReadonlyArray<string>) {
  function ViewTab(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicViewTabContext.Provider value={tabId}>
        {props.children}
      </EpicViewTabContext.Provider>
    );
  }
  return renderHook(() => useInFrontOnCanvas(nodeIds), { wrapper: ViewTab });
}

describe("what a task's panel marks as in front", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    viewport.isMobile = false;
    viewport.tilesThatFit = 1;
  });

  it("marks only the thread on a phone showing one tile, the threads pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    expect(canvasOf(tabId).activePaneId).toBe(paneIdOfRole(tabId, "threads"));

    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(false);
    expect(
      renderHook(() => useFrontBotChatId(tabId)).result.current,
    ).toBeNull();
  });

  it("marks only the bot on a phone showing one tile, the bots pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(tabId, paneIdOfRole(tabId, "bots"));
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(false);
  });

  it("marks both on a phone with room for two tiles when the second slot names the bot", () => {
    viewport.isMobile = true;
    viewport.tilesThatFit = 2;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: BOT.instanceId,
        transient: false,
      });
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });

  it("marks both on the desktop layout, one tab in front of each pane", () => {
    const tabId = openTaskCanvas();

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });
});

describe("what goes with a bot when it is archived", () => {
  function row(
    id: string,
    facts: Pick<TaskChatRow, "parentId" | "threadOf" | "chatKind">,
    archivedAt: number | null,
  ): TaskChatRow {
    return {
      id,
      title: id,
      ...facts,
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt,
      ownedByViewer: true,
      hostId: "host-1",
      userId: null,
    };
  }
  const chats: ReadonlyArray<TaskChatRow> = [
    row("bot", { parentId: null, threadOf: null, chatKind: "bot" }, null),
    row(
      "thread",
      { parentId: null, threadOf: "bot", chatKind: "thread" },
      null,
    ),
    row("of-bot", { parentId: "bot", threadOf: null, chatKind: "agent" }, null),
    row(
      "of-thread",
      { parentId: "thread", threadOf: null, chatKind: "agent" },
      null,
    ),
    row(
      "nested",
      { parentId: "of-thread", threadOf: null, chatKind: "agent" },
      null,
    ),
    row("put-away", { parentId: "bot", threadOf: null, chatKind: "agent" }, 5),
    row("person", { parentId: "bot", threadOf: null, chatKind: "bot" }, null),
    row("other", { parentId: null, threadOf: null, chatKind: "bot" }, null),
    row(
      "of-other",
      { parentId: "other", threadOf: null, chatKind: "agent" },
      null,
    ),
  ];
  const terminalAgents = [
    {
      id: "terminal",
      parentId: "of-bot",
      title: "terminal",
      hostId: "host-1",
      archivedAt: null,
    },
  ];
  const ids = (members: ReadonlyArray<{ readonly id: string }>) =>
    members.map((member) => member.id);

  it("takes its threads and every agent started under it or a thread, not a person's chat under it nor another bot's agent", () => {
    const group = botGroup({
      botId: "bot",
      chats,
      terminalAgents,
      artifactIds: [],
      archived: false,
    });
    expect(ids(group.threads)).toEqual(["thread"]);
    expect(ids(group.agents)).toEqual([
      "of-bot",
      "of-thread",
      "nested",
      "terminal",
    ]);
  });

  it("brings back only its archived agents on Restore", () => {
    const group = botGroup({
      botId: "bot",
      chats,
      terminalAgents,
      artifactIds: [],
      archived: true,
    });
    expect(ids(group.agents)).toEqual(["put-away"]);
  });
});
