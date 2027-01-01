import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  TEST_HOST_ID,
  paneLayout,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { openBotTab, openTaskChat, showTaskPanel } from "../task-panel-open";

const viewport = vi.hoisted(() => ({ mobile: false, twoTilesFit: false }));

vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-layout-form")>();
  return { ...actual, readMobileTwoTilesFit: () => viewport.twoTilesFit };
});

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, isMobileViewport: () => viewport.mobile };
});
import type { TaskChatRow } from "../task-bots-model";

const TASK_ID = "task-1";

const THREAD: EpicNodeRef = {
  id: "chat-thread",
  instanceId: "inst-thread",
  type: "chat",
  name: "A thread",
  hostId: TEST_HOST_ID,
};

const BOT_A: EpicNodeRef = {
  id: "chat-bot-a",
  instanceId: "inst-bot-a",
  type: "chat",
  name: "Bot A",
  hostId: TEST_HOST_ID,
};

function botRow(id: string): TaskChatRow {
  return {
    id,
    title: "",
    parentId: null,
    parentKind: "none",
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: TEST_HOST_ID,
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
  };
}

function openTaskTab(): string {
  return useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`expected a canvas for ${tabId}`);
  return canvas;
}

beforeEach(() => {
  viewport.mobile = false;
  viewport.twoTilesFit = false;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
  });
});

describe("openBotTab", () => {
  it("opens a bot on the left, in a bots pane, when the task shows only a thread", () => {
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);

    openBotTab(TASK_ID, botRow("chat-bot-b"), TEST_HOST_ID, null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: ["chat-bot-b"] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });

  it("opens a bot on the left, in a bots pane, once the last bot's tab is closed beside a thread", () => {
    const tabId = openTaskTab();
    const store = useEpicCanvasStore.getState();
    store.openBotsPaneTileInTab(tabId, BOT_A);
    store.openSidePaneTileInTab(tabId, THREAD);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);

    closeTaskTile(TASK_ID, tabId, BOT_A.instanceId);
    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);

    openBotTab(TASK_ID, botRow("chat-bot-b"), TEST_HOST_ID, null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: ["chat-bot-b"] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });

  it("opens nothing for a terminal agent the host is still converting", () => {
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);

    openBotTab(
      TASK_ID,
      { ...botRow("chat-moving"), pendingMove: true },
      TEST_HOST_ID,
      null,
    );

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "threads", tabs: [THREAD.id] },
    ]);
  });
});

describe("openTaskChat", () => {
  afterEach(coolAllEpics);

  /** The open task: a bot with a thread, an agent, and a chat still being moved in. */
  function openTask(): string {
    warmEpic(TASK_ID, [
      chatProjection(BOT_A.id, { chatKind: "bot", hostId: TEST_HOST_ID }),
      chatProjection("chat-bot-second", {
        chatKind: "bot",
        hostId: TEST_HOST_ID,
        title: "Second",
      }),
      chatProjection("chat-t", {
        chatKind: "thread",
        threadOf: BOT_A.id,
        hostId: TEST_HOST_ID,
        title: "Thread T",
      }),
      chatProjection("chat-a", {
        chatKind: "agent",
        parentId: BOT_A.id,
        hostId: TEST_HOST_ID,
        title: "Agent A",
      }),
      chatProjection("chat-moving", {
        chatKind: "agent",
        parentId: BOT_A.id,
        hostId: TEST_HOST_ID,
        pendingMove: true,
      }),
    ]);
    const tabId = openTaskTab();
    useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT_A);
    return tabId;
  }

  function frontOf(tabId: string, role: string): string | undefined {
    const canvas = canvasOf(tabId);
    const pane =
      canvas.root === null
        ? undefined
        : collectPanes(canvas.root).find((entry) => entry.role === role);
    return pane?.activeTabId === null || pane === undefined
      ? undefined
      : canvas.tilesByInstanceId[pane.activeTabId]?.id;
  }

  it("opens a bot as a tab of the bots pane", () => {
    const tabId = openTask();

    openTaskChat(TASK_ID, "chat-bot-second", null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id, "chat-bot-second"] },
    ]);
  });

  it("opens a thread as a tab of the threads pane", () => {
    const tabId = openTask();

    openTaskChat(TASK_ID, "chat-t", null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
      { role: "threads", tabs: ["chat-t"] },
    ]);
  });

  it("opens an agent as its own tab of the threads pane, leaving the bot in front in its pane", () => {
    const tabId = openTask();

    openTaskChat(TASK_ID, "chat-a", null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
      { role: "threads", tabs: ["chat-a"] },
    ]);
    expect(frontOf(tabId, "bots")).toBe(BOT_A.id);
    expect(frontOf(tabId, "threads")).toBe("chat-a");
  });

  it("names an untitled chat of an artifact Untitled agent, as it has no bot to be a worker of", () => {
    openTask();
    const handle = __getOpenEpicRegistryForTests().peek(TASK_ID);
    if (handle === null) throw new Error(`${TASK_ID} is not warm`);
    const held = handle.store.getState();
    handle.store.setState({
      chats: {
        allIds: [...held.chats.allIds, "chat-of-artifact"],
        byId: {
          ...held.chats.byId,
          "chat-of-artifact": {
            ...held.chats.byId["chat-a"],
            id: "chat-of-artifact",
            title: "",
            parentId: "artifact-1",
            parentKind: "artifact",
            chatKind: undefined,
          },
        },
      },
    });

    openTaskChat(TASK_ID, "chat-of-artifact", null);

    const tabId = useEpicCanvasStore.getState().activeTabId;
    if (tabId === null) throw new Error("expected an active task tab");
    const opened = Object.values(canvasOf(tabId).tilesByInstanceId).find(
      (ref) => ref?.id === "chat-of-artifact",
    );
    expect(opened?.name).toBe("Untitled agent");
  });

  it("focuses the agent's tab already open rather than opening a second", () => {
    const tabId = openTask();
    openTaskChat(TASK_ID, "chat-a", null);
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, THREAD);
    expect(frontOf(tabId, "threads")).toBe(THREAD.id);

    openTaskChat(TASK_ID, "chat-a", null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
      { role: "threads", tabs: ["chat-a", THREAD.id] },
    ]);
    expect(frontOf(tabId, "threads")).toBe("chat-a");
  });

  it("opens nothing for a chat the task does not hold, one still being moved in, or a task that is not open", () => {
    const tabId = openTask();
    const before = useEpicCanvasStore.getState();

    openTaskChat(TASK_ID, "chat-nowhere", null);
    openTaskChat(TASK_ID, "chat-moving", null);
    openTaskChat("task-not-open", "chat-a", null);

    expect(paneLayout(canvasOf(tabId))).toEqual([
      { role: "bots", tabs: [BOT_A.id] },
    ]);
    const after = useEpicCanvasStore.getState();
    expect(after.openTabOrder).toEqual(before.openTabOrder);
    expect(Object.keys(after.tabsById)).toEqual(Object.keys(before.tabsById));
  });

  describe("on a phone where two tiles fit", () => {
    /** What the two slots show: the first slot's chat and the second's. */
    function slotsOf(tabId: string): readonly [string | null, string | null] {
      const state = useEpicCanvasStore.getState();
      const primary = selectMobileTile(canvasOf(tabId));
      const secondary = selectMobileSecondaryTile(
        canvasOf(tabId),
        state.mobileSecondaryTileByTabId[tabId],
        primary,
      );
      return [primary?.ref.id ?? null, secondary?.ref.id ?? null];
    }

    it.each(["chat-a", "chat-bot-second"])(
      "opens %s in the second slot, and the bot keeps the first",
      (chatId) => {
        viewport.twoTilesFit = true;
        const tabId = openTask();

        openTaskChat(TASK_ID, chatId, { tabId, slot: "secondary" });

        expect(slotsOf(tabId)).toEqual([BOT_A.id, chatId]);
      },
    );

    it("leaves an agent already shown beside the bot where it is, and the pair as it was", () => {
      viewport.twoTilesFit = true;
      const tabId = openTask();
      openTaskChat(TASK_ID, "chat-a", null);
      const canvas = canvasOf(tabId);
      const agentTile = Object.values(canvas.tilesByInstanceId).find(
        (ref) => ref?.id === "chat-a",
      );
      if (agentTile === undefined) throw new Error("expected the agent tile");
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: agentTile.instanceId,
        transient: false,
      });
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            ...canvas,
            activePaneId:
              canvas.root === null
                ? null
                : (collectPanes(canvas.root).find(
                    (pane) => pane.role === "bots",
                  )?.id ?? null),
          },
        },
      }));
      expect(slotsOf(tabId)).toEqual([BOT_A.id, "chat-a"]);

      openTaskChat(TASK_ID, "chat-a", { tabId, slot: "secondary" });

      expect(slotsOf(tabId)).toEqual([BOT_A.id, "chat-a"]);
    });

    it("opens in the side pane for no target, and for a target on another tab", () => {
      viewport.twoTilesFit = true;
      const tabId = openTask();

      openTaskChat(TASK_ID, "chat-a", null);
      openTaskChat(TASK_ID, "chat-t", {
        tabId: "another-tab",
        slot: "secondary",
      });

      expect(paneLayout(canvasOf(tabId))).toEqual([
        { role: "bots", tabs: [BOT_A.id] },
        { role: "threads", tabs: ["chat-a", "chat-t"] },
      ]);
      expect(
        useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId],
      ).toBeUndefined();
    });

    it("opens in its own task's side pane for a target on the active tab of another task, and leaves that task alone", () => {
      viewport.twoTilesFit = true;
      const tabA = openTask();
      const tabB = useEpicCanvasStore
        .getState()
        .openEpicTab("task-other", "Other task");
      useEpicCanvasStore.getState().openBotsPaneTileInTab(tabB, {
        ...BOT_A,
        id: "other-bot",
        instanceId: "inst-other-bot",
      });
      expect(useEpicCanvasStore.getState().activeTabId).toBe(tabB);
      const otherCanvas = canvasOf(tabB);
      const otherSlots =
        useEpicCanvasStore.getState().mobileSecondaryTileByTabId;

      openTaskChat(TASK_ID, "chat-a", { tabId: tabB, slot: "secondary" });

      expect(paneLayout(canvasOf(tabA))).toEqual([
        { role: "bots", tabs: [BOT_A.id] },
        { role: "threads", tabs: ["chat-a"] },
      ]);
      expect(canvasOf(tabB)).toBe(otherCanvas);
      expect(
        useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabB],
      ).toBe(otherSlots[tabB]);
      expect(otherSlots[tabB]).toBeUndefined();
    });
  });
});

describe("showTaskPanel", () => {
  it("on the desktop opens the rail panel that shows the view, and no drawer", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);

    showTaskPanel(TASK_ID, "changes", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "git-diff",
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });

  it("on the desktop sets the threads filter it was given on Bots", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "artifacts");

    showTaskPanel(TASK_ID, "bots", "all");

    expect(useTaskPanelStore.getState().threadFilterByTabId[tabId]).toBe("all");
    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "bots",
    );
  });

  it("on the phone shows the view and opens the drawer", () => {
    viewport.mobile = true;
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);

    showTaskPanel(TASK_ID, "artifacts", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "artifacts",
    );
    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useMobileTaskPanelStore.getState().openTabId).toBe(tabId);
  });

  it("on the desktop opens Bots for the bots view, which is always on the rail", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "artifacts");
    useLayoutStore.getState().setRegionValues("railBots", { shown: "hidden" });

    showTaskPanel(TASK_ID, "bots", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "bots",
    );
  });

  it("on the desktop opens Pull Requests for the Changes view while Git Diff is switched off", () => {
    const tabId = openTaskTab();
    useLayoutStore
      .getState()
      .setRegionValues("railGitDiff", { shown: "hidden" });

    showTaskPanel(TASK_ID, "changes", null);

    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "pull-requests",
    );
  });

  it("on the desktop only expands the column, on the panel it had, when Git Diff and Pull Requests are both switched off", () => {
    const tabId = openTaskTab();
    useLeftPanelStore.getState().setActivePanelIdAndExpand(tabId, "artifacts");
    useLeftPanelStore.getState().setMainCollapsed(tabId, true);
    useLayoutStore
      .getState()
      .setRegionValues("railGitDiff", { shown: "hidden" });
    useLayoutStore
      .getState()
      .setRegionValues("railPullRequests", { shown: "hidden" });

    showTaskPanel(TASK_ID, "changes", null);

    expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
    expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
      "artifacts",
    );
  });

  it("keeps the request for a task with no tab yet", () => {
    showTaskPanel(TASK_ID, "bots", "all");

    expect(useTaskPanelStore.getState().pendingViewByEpicId[TASK_ID]).toEqual({
      view: "bots",
      threadFilter: "all",
    });
  });
});
