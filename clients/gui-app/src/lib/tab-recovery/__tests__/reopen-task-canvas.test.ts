/**
 * Reopening a closed task through the real stores and the real command
 * coordinator: the task has to come back with the tiles it had open. Only the
 * host projection that says whether a tile's record is still live is faked;
 * `reopen.test.ts` covers the surrounding decisions with everything mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { queryClient } from "@/lib/query-client";
import {
  cacheChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import {
  CHAT_A,
  SPEC_A,
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  EpicNodeRef,
} from "@/stores/epics/canvas/types";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";

const mocks = vi.hoisted(() => ({
  tileRecordIsLive: vi.fn<(instanceId: string) => boolean>(),
}));

vi.mock("@/lib/commands/actions/history-navigation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/commands/actions/history-navigation")
    >();
  return {
    ...actual,
    preservedTileRecordIsLive: (preserved: {
      readonly node: EpicCanvasTileRef;
    }) => mocks.tileRecordIsLive(preserved.node.instanceId),
  };
});

const router: KeybindingRouter = {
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

function canvasHolding(tiles: ReadonlyArray<EpicNodeRef>): EpicCanvasState {
  return {
    root: pane(
      "pane-1",
      tiles.map((tile) => tile.instanceId),
    ),
    activePaneId: "pane-1",
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [tile.instanceId, tile]),
    ),
    sizesByGroupId: {},
  };
}

const EPIC_ID = "epic-reopen-canvas";

/** Opens a task holding `tiles` in one pane, then closes it the way the strip does. */
function closeTaskHolding(tiles: ReadonlyArray<EpicNodeRef>): string {
  return closeTaskShowing(canvasHolding(tiles));
}

/** Opens a task showing `held`, then closes it the way the strip does. */
function closeTaskShowing(held: EpicCanvasState): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: { ...state.canvasByTabId, [tabId]: held },
  }));
  seedActiveEpicTabInTabsStore(tabId);
  expect(
    tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
  ).toBe(true);
  return tabId;
}

function restoredCanvas(tabId: string): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) {
    throw new Error("expected the reopened task to have a canvas");
  }
  return canvas;
}

beforeEach(() => {
  mocks.tileRecordIsLive.mockReset();
  mocks.tileRecordIsLive.mockImplementation(() => true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

describe("reopening a closed task", () => {
  it("brings back both of the tiles it had open", async () => {
    const tabId = closeTaskHolding([SPEC_A, CHAT_A]);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);

    await reopenClosedTab(router);

    expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
    const canvas = restoredCanvas(tabId);
    expect(canvas.tilesByInstanceId).toEqual({
      [SPEC_A.instanceId]: SPEC_A,
      [CHAT_A.instanceId]: CHAT_A,
    });
    expect(canvas.root).toMatchObject({
      kind: "pane",
      tabInstanceIds: [SPEC_A.instanceId, CHAT_A.instanceId],
    });
  });

  it("brings back its tiles from the journal when the store no longer holds its canvas", async () => {
    const tabId = closeTaskHolding([SPEC_A, CHAT_A]);
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: Object.fromEntries(
        Object.entries(state.canvasByTabId).filter(([id]) => id !== tabId),
      ),
    }));

    await reopenClosedTab(router);

    expect(restoredCanvas(tabId).tilesByInstanceId).toEqual({
      [SPEC_A.instanceId]: SPEC_A,
      [CHAT_A.instanceId]: CHAT_A,
    });
  });

  it("leaves out a tile that is no longer recoverable, pane reference included", async () => {
    const tabId = closeTaskHolding([SPEC_A, CHAT_A]);
    mocks.tileRecordIsLive.mockImplementation(
      (instanceId) => instanceId !== SPEC_A.instanceId,
    );

    await reopenClosedTab(router);

    expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
    const canvas = restoredCanvas(tabId);
    expect(canvas.tilesByInstanceId).toEqual({
      [CHAT_A.instanceId]: CHAT_A,
    });
    expect(canvas.root).toMatchObject({
      kind: "pane",
      tabInstanceIds: [CHAT_A.instanceId],
    });
  });
});

describe("reopening a closed task whose bot moved computers", () => {
  const VIEWER_ID = "viewer-1";

  beforeEach(() => {
    useAuthStore.setState({
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
    queryClient.clear();
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: CHAT_A.hostId,
        viewerUserId: VIEWER_ID,
        taskId: EPIC_ID,
      }),
      {
        chats: [
          cloudRowOwnedBy({
            taskId: EPIC_ID,
            chatId: CHAT_A.id,
            ownerUserId: VIEWER_ID,
            isOwnedByViewer: true,
            ownerHostId: "host-new",
          }),
        ],
      },
    );
  });

  afterEach(() => {
    __getChatSessionRegistryForTests().disposeAll();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    queryClient.clear();
  });

  it("brings the chat back on its new computer under a fresh instance", async () => {
    const tabId = closeTaskHolding([CHAT_A, SPEC_A]);

    await reopenClosedTab(router);

    const canvas = restoredCanvas(tabId);
    const restored = canvas.root?.kind === "pane" ? canvas.root : null;
    const movedId = restored?.tabInstanceIds[0] ?? "";
    expect(movedId).not.toBe(CHAT_A.instanceId);
    expect(restored).toMatchObject({
      tabInstanceIds: [movedId, SPEC_A.instanceId],
      activeTabId: movedId,
    });
    expect(canvas.tilesByInstanceId).toEqual({
      [movedId]: { ...CHAT_A, instanceId: movedId, hostId: "host-new" },
      [SPEC_A.instanceId]: SPEC_A,
    });
  });

  it("ends the new computer's stale refusal from an earlier move", async () => {
    const destination = {
      epicId: EPIC_ID,
      chatId: CHAT_A.id,
      hostId: "host-new",
    };
    cacheChatSession(destination, "CHAT_NOT_VISIBLE");
    closeTaskHolding([CHAT_A]);

    await reopenClosedTab(router);

    expect(holdsCachedChatSession(destination)).toBe(false);
  });

  it("focuses the identified destination of a moved id-less tab when reopening the task", async () => {
    const stale = { ...CHAT_A, ownerUserId: VIEWER_ID };
    const current = {
      ...stale,
      instanceId: "inst-chat-current",
      hostId: "host-new",
      publicId: "claimed-chat",
    };
    const tabId = closeTaskHolding([stale, current]);

    await reopenClosedTab(router);

    const canvas = restoredCanvas(tabId);
    expect(canvas.tilesByInstanceId).toEqual({ [current.instanceId]: current });
    expect(canvas.root).toMatchObject({
      tabInstanceIds: [current.instanceId],
      activeTabId: current.instanceId,
    });
  });

  it("reuses the moved tab's destination with the same stated ID and no owner tag", async () => {
    const stale = {
      ...CHAT_A,
      ownerUserId: VIEWER_ID,
      publicId: "claimed-chat",
    };
    const current = {
      ...CHAT_A,
      instanceId: "inst-chat-current",
      hostId: "host-new",
      publicId: "CLAIMED-CHAT",
    };
    const tabId = closeTaskHolding([stale, current]);

    await reopenClosedTab(router);

    const canvas = restoredCanvas(tabId);
    expect(canvas.tilesByInstanceId).toEqual({ [current.instanceId]: current });
    expect(canvas.root).toMatchObject({
      tabInstanceIds: [current.instanceId],
      activeTabId: current.instanceId,
    });
  });

  it("keeps one tab for the bot when another pane already holds it on the new computer", async () => {
    const current = {
      ...CHAT_A,
      instanceId: "inst-chat-current",
      hostId: "host-new",
    };
    const tabId = closeTaskShowing({
      root: group("group-1", "horizontal", [
        pane("pane-stale", [CHAT_A.instanceId, SPEC_A.instanceId]),
        pane("pane-current", [current.instanceId]),
      ]),
      activePaneId: "pane-current",
      tilesByInstanceId: {
        [CHAT_A.instanceId]: CHAT_A,
        [SPEC_A.instanceId]: SPEC_A,
        [current.instanceId]: current,
      },
      sizesByGroupId: {},
    });

    await reopenClosedTab(router);

    const canvas = restoredCanvas(tabId);
    expect(canvas.tilesByInstanceId).toEqual({
      [SPEC_A.instanceId]: SPEC_A,
      [current.instanceId]: current,
    });
    expect(canvas.root).toMatchObject({
      children: [
        {
          tabInstanceIds: [SPEC_A.instanceId],
          activeTabId: SPEC_A.instanceId,
        },
        { tabInstanceIds: [current.instanceId] },
      ],
    });
  });
});
