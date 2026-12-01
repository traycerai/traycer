import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import type { TerminalNotificationPayload } from "@/lib/notifications/payload";
import { queryClient } from "@/lib/query-client";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { TilePane } from "@/stores/epics/canvas/tile-tree";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";

/**
 * Ticket: a cloned agent can leave TWO tiles with the SAME chat id open in
 * the SAME canvas (tab) - one per host. `routeOpenChatNotification` (the
 * chat-kind arm of `routeNotificationForHost`) must find the tile bound to
 * the notification's TARGET host even when a same-id, wrong-host tile is
 * discovered first in the pane's tab order.
 *
 * Before the fix this used `findOpenArtifactInTab`, an ID-ONLY lookup: it
 * returns the FIRST same-id tile regardless of host, and the caller then
 * rejected the whole tab the moment that first match's host disagreed -
 * never trying the second, correctly-hosted tile in the same canvas. The fix
 * is `findOpenTileInTab`, which matches id AND host together.
 */
function seedCanvasWithTiles(tiles: readonly EpicCanvasTileRef[]): void {
  const pane: TilePane = {
    kind: "pane",
    id: "pane-1",
    tabInstanceIds: tiles.map((tile) => tile.instanceId),
    activeTabId: tiles[0].instanceId,
    previewTabId: null,
    activationHistory: tiles.map((tile) => tile.instanceId),
  };
  const canvas: EpicCanvasState = {
    activePaneId: "pane-1",
    root: pane,
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [tile.instanceId, tile] as const),
    ),
    sizesByGroupId: {},
  };
  useEpicCanvasStore.setState({
    tabsById: {
      "view-tab-1": { tabId: "view-tab-1", epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: { "view-tab-1": canvas },
    openTabOrder: ["view-tab-1"],
  });
}

function requirePane(tabId: string): TilePane {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a canvas for tabId");
  if (canvas.root === null || canvas.root.kind !== "pane") {
    throw new Error("expected a single unsplit pane for this fixture");
  }
  return canvas.root;
}

beforeEach(async () => {
  __resetTabNavigationControllerForTesting();
  __resetTabSyncCoordinatorForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    openTabOrder: [],
    closedTilePayloadsByTabId: {},
    pendingCreateArtifactIds: new Set<string>(),
  });
});

describe("open-chat notification routing, same-id tile in the same canvas", () => {
  it("finds the SECOND same-id tile bound to the target host, when a wrong-host tile with the same id is discovered first", () => {
    // The wrong-host tile sits FIRST in the pane's tab order, so an id-only
    // lookup returns it before ever reaching the correctly-hosted one.
    const wrongHostTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-wrong-host",
      type: "chat",
      name: "Chat (host-b copy)",
      hostId: "host-b",
    });
    const rightHostTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-right-host",
      type: "chat",
      name: "Chat (host-a copy)",
      hostId: "host-a",
    });
    seedCanvasWithTiles([wrongHostTile, rightHostTile]);
    const navigate = vi.fn();

    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    // A same-canvas match on the target host exists - this must be reported
    // as a real tile-bound route, not fall through to the hostless intent.
    expect(routed).toBe(true);
    const intent: unknown = navigate.mock.calls[0]?.[0];
    expect(intent).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: {
        focusArtifactId: "chat-1",
        focusPaneId: "pane-1",
        focusTileInstanceId: rightHostTile.instanceId,
      },
    });
  });

  it("still refuses when only a wrong-host tile exists in the canvas (no host-a tile to fall back to)", () => {
    const wrongHostTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-wrong-host",
      type: "chat",
      name: "Chat (host-b copy)",
      hostId: "host-b",
    });
    seedCanvasWithTiles([wrongHostTile]);
    const navigate = vi.fn();

    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    // No host-a tile anywhere in the canvas: the route falls through to the
    // hostless epic intent, and is reported as not origin-bound.
    expect(routed).toBe(false);
    expect(navigate).toHaveBeenCalled();
  });
});

/**
 * A closed same-id tile B on another host, in a canvas whose active tile A
 * shares the id, must actually be reopened and focused when a notification
 * targets it - not just navigated past while A stays on screen.
 */
describe("open-chat notification routing, an active tile A + a CLOSED same-id tile B in the same canvas", () => {
  it("reopens and focuses the closed chat tile B, leaving tile A intact", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const openTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-open-a",
      type: "chat",
      name: "A (open host)",
      hostId: "host-open",
    });
    const closedTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-closed-b",
      type: "chat",
      name: "B (closed host)",
      hostId: "host-closed",
    });
    store.openTileInTab(tabId, openTile);
    store.openTileInTab(tabId, closedTile);
    const paneId = requirePane(tabId).id;
    store.closeCanvasTab(tabId, paneId, closedTile.instanceId);
    // Pin the precondition explicitly, regardless of what close defaults
    // the active tab to.
    store.setActiveTileTab(tabId, paneId, openTile.instanceId);

    const before = useEpicCanvasStore.getState();
    expect(
      before.canvasByTabId[tabId]?.tilesByInstanceId[closedTile.instanceId],
    ).toBeUndefined();
    expect(
      before.closedTilePayloadsByTabId[tabId]?.[closedTile.instanceId]?.node,
    ).toEqual(closedTile);
    expect(requirePane(tabId).activeTabId).toBe(openTile.instanceId);

    const navigate = vi.fn();
    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      1_000,
      { originHostId: "host-closed", effectiveHostId: "host-open" },
    );

    expect(routed).toBe(true);

    const after = useEpicCanvasStore.getState();
    const canvas = after.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas after route");
    const reopenedB = Object.values(canvas.tilesByInstanceId).find(
      (tile) =>
        tile !== undefined &&
        tile.id === closedTile.id &&
        tile.hostId === closedTile.hostId,
    );
    if (reopenedB === undefined) {
      throw new Error("expected the closed tile to have been reopened");
    }
    // The reopen must consume the closed-payload entry, not leave a
    // now-live tile still occupying the tab's FIFO budget.
    expect(
      after.closedTilePayloadsByTabId[tabId]?.[closedTile.instanceId],
    ).toBeUndefined();
    expect(canvas.tilesByInstanceId[openTile.instanceId]).toEqual(openTile);
    // Re-read the pane fresh rather than reusing the pre-route `paneId`:
    // the reopen may not keep the same pane object/id.
    const finalPaneId = requirePane(tabId).id;
    expect(requirePane(tabId).activeTabId).toBe(reopenedB.instanceId);

    const intent: unknown = navigate.mock.calls.at(-1)?.[0];
    expect(intent).toMatchObject({
      params: { epicId: "epic-1", tabId },
      search: {
        focusArtifactId: "chat-1",
        focusPaneId: finalPaneId,
        focusTileInstanceId: reopenedB.instanceId,
      },
    });
  });

  it("reopens a closed pending-create chat at its original instance and revives pending-create liveness", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const agent = makeOpenableNodeRef({
      id: "agent-1",
      instanceId: "inst-agent-1",
      type: "chat",
      name: "Pending chat",
      hostId: "host-closed",
    });
    store.markArtifactPendingCreate(agent.id);
    store.openTileInTab(tabId, agent);
    const paneId = requirePane(tabId).id;
    store.closeCanvasTab(tabId, paneId, agent.instanceId);

    // Real close already clears the LIVE pending set while preserving
    // `pendingCreate: true` on the cached closed payload (pinned elsewhere;
    // not re-asserted here).
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(agent.id),
    ).toBe(false);

    const navigate = vi.fn();
    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-1", chatId: "agent-1" },
      1_000,
      { originHostId: "host-closed", effectiveHostId: "host-closed" },
    );

    expect(routed).toBe(true);
    const after = useEpicCanvasStore.getState();
    // Reuses the ORIGINAL instance, not a freshly minted one.
    expect(
      after.canvasByTabId[tabId]?.tilesByInstanceId[agent.instanceId],
    ).toEqual(agent);
    expect(
      after.closedTilePayloadsByTabId[tabId]?.[agent.instanceId],
    ).toBeUndefined();
    expect(after.pendingCreateArtifactIds.has(agent.id)).toBe(true);
  });

  it("closes the still-live tile and the old payload on confirmed delete, preserving a peer-host tile", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const peerHostTile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-open-a",
      type: "chat",
      name: "A (peer host)",
      hostId: "host-open",
    });
    const closedOld = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-closed-b-old",
      type: "chat",
      name: "B (closed, older)",
      hostId: "host-closed",
    });
    // Left OPEN, not manually closed - proves the helper's own close (not a
    // pre-existing stale entry) is what the sweep must catch too.
    const liveB = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-live-b",
      type: "chat",
      name: "B (still open)",
      hostId: "host-closed",
    });
    store.openTileInTab(tabId, peerHostTile);
    store.openTileInTab(tabId, closedOld);
    store.closeCanvasTab(tabId, requirePane(tabId).id, closedOld.instanceId);
    store.openTileInTab(tabId, liveB);

    const before = useEpicCanvasStore.getState();
    expect(
      before.closedTilePayloadsByTabId[tabId]?.[closedOld.instanceId]?.node,
    ).toEqual(closedOld);
    expect(
      before.canvasByTabId[tabId]?.tilesByInstanceId[liveB.instanceId],
    ).toEqual(liveB);

    store.closeConfirmedDeletedAgentTiles("epic-1", "chat-1", "host-closed");

    const after = useEpicCanvasStore.getState();
    expect(
      after.canvasByTabId[tabId]?.tilesByInstanceId[liveB.instanceId],
    ).toBeUndefined();
    expect(
      after.closedTilePayloadsByTabId[tabId]?.[closedOld.instanceId],
    ).toBeUndefined();
    expect(
      after.closedTilePayloadsByTabId[tabId]?.[liveB.instanceId],
    ).toBeUndefined();
    // A same-id row on another host is a different identity and is untouched.
    expect(
      after.canvasByTabId[tabId]?.tilesByInstanceId[peerHostTile.instanceId],
    ).toEqual(peerHostTile);

    const navigate = vi.fn();
    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      1_000,
      { originHostId: "host-closed", effectiveHostId: "host-open" },
    );
    expect(routed).toBe(false);
  });
});

describe("open-chat notification routing, a closed tile with no record in the session", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    queryClient.clear();
    useAuthStore.setState({ contextMetadata: null });
  });

  function closeAgentTile(): {
    readonly tabId: string;
    readonly closedAgent: EpicCanvasTileRef;
  } {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const closedAgent = makeOpenableNodeRef({
      id: "agent-1",
      instanceId: "inst-agent-1",
      type: "chat",
      name: "Deleted chat",
      hostId: "host-open",
    });
    store.openTileInTab(tabId, closedAgent);
    store.closeCanvasTab(tabId, requirePane(tabId).id, closedAgent.instanceId);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        closedAgent.instanceId
      ],
    ).toBeDefined();
    return { tabId, closedAgent };
  }

  function routeAgentNotification(): boolean {
    return routeNotificationForHost(
      vi.fn(),
      { kind: "chat", epicId: "epic-1", chatId: "agent-1" },
      1_000,
      { originHostId: "host-open", effectiveHostId: "host-open" },
    );
  }

  it("does not reopen a proven-dead closed chat tile, and discards the stale payload", () => {
    const { tabId, closedAgent } = closeAgentTile();

    const session = newEmptyEpicSession("epic-1", "host-open");
    session.store.getState().markChatRecordListAuthoritative();
    useAuthStore.setState({
      contextMetadata: { userId: "viewer-a", username: "viewer-a" },
    });
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: "host-open",
        viewerUserId: "viewer-a",
        taskId: "epic-1",
      }),
      { chats: [] },
    );

    const routed = routeAgentNotification();

    expect(routed).toBe(false);
    const after = useEpicCanvasStore.getState();
    expect(
      after.canvasByTabId[tabId]?.tilesByInstanceId[closedAgent.instanceId],
    ).toBeUndefined();
    expect(
      after.closedTilePayloadsByTabId[tabId]?.[closedAgent.instanceId],
    ).toBeUndefined();
  });

  it("reopens a closed chat tile while its record list has not answered", () => {
    const { tabId, closedAgent } = closeAgentTile();
    newEmptyEpicSession("epic-1", "host-open");

    expect(routeAgentNotification()).toBe(true);
    expect(requirePane(tabId).previewTabId).toBe(closedAgent.instanceId);
  });
});

const CONVERTED_CHAT_RECORD: ChatRecordSummaryV17 = {
  chatId: "chat-1",
  ownerUserId: "user-test",
  originHostId: "host-1",
  title: "Converted chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: null,
  revision: 1,
  visibility: "private",
  origin: "own",
  docResident: false,
  evicted: false,
  pendingMove: false,
};

function terminalRow(
  tabId: string,
  paneId: string,
  tileInstanceId: string,
): TerminalNotificationPayload {
  return {
    kind: "terminal",
    epicId: "epic-1",
    terminalId: "chat-1",
    tabId,
    paneId,
    tileInstanceId,
  };
}

function routeTerminalRow(
  navigate: Mock,
  payload: TerminalNotificationPayload,
): boolean {
  return routeNotificationForHost(navigate, payload, 1_000, {
    originHostId: "host-1",
    effectiveHostId: "host-1",
  });
}

function lastNavigation(navigate: Mock): unknown {
  return navigate.mock.calls.at(-1)?.[0];
}

function focusArtifactIdOf(navigate: Mock): unknown {
  const intent = lastNavigation(navigate);
  if (intent === null || typeof intent !== "object" || !("search" in intent)) {
    throw new Error("expected a navigation with search");
  }
  const search = intent.search;
  if (search === null || typeof search !== "object") {
    throw new Error("expected search");
  }
  return "focusArtifactId" in search ? search.focusArtifactId : undefined;
}

describe("a terminal notification whose id is a converted chat", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    queryClient.clear();
  });

  it("focuses the open chat when that chat's tile is a different instance", () => {
    const openChat = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-open",
      type: "chat",
      name: "Converted chat",
      hostId: "host-1",
    });
    seedCanvasWithTiles([openChat]);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-named-other"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: {
        focusArtifactId: "chat-1",
        focusPaneId: "pane-1",
        focusTileInstanceId: "inst-open",
      },
    });
  });

  it("reopens the closed chat when its payload is preserved", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const closedChat = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "inst-closed",
      type: "chat",
      name: "Converted chat",
      hostId: "host-1",
    });
    store.openTileInTab(tabId, closedChat);
    const paneId = requirePane(tabId).id;
    store.closeCanvasTab(tabId, paneId, closedChat.instanceId);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow(tabId, paneId, "inst-named-other"),
      ),
    ).toBe(true);

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas after route");
    const reopened = Object.values(canvas.tilesByInstanceId).find(
      (tile) =>
        tile !== undefined && tile.id === "chat-1" && tile.type === "chat",
    );
    if (reopened === undefined) {
      throw new Error("expected the closed chat to have been reopened");
    }
    expect(requirePane(tabId).activeTabId).toBe(reopened.instanceId);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
      search: {
        focusArtifactId: "chat-1",
        focusTileInstanceId: reopened.instanceId,
      },
    });
  });

  it("asks the named tab to focus the chat when the session holds that id and no tile does", () => {
    const filler = makeOpenableNodeRef({
      id: "other-chat",
      instanceId: "inst-filler",
      type: "chat",
      name: "Other",
      hostId: "host-1",
    });
    seedCanvasWithTiles([filler]);
    const session = newEmptyEpicSession("epic-1", "host-1");
    session.store.getState().applyChatRecords([CONVERTED_CHAT_RECORD], null);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-named-absent"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: { focusArtifactId: "chat-1" },
    });
  });

  it("asks the named tab to focus the chat when the epic has no open session", () => {
    const filler = makeOpenableNodeRef({
      id: "other-chat",
      instanceId: "inst-filler",
      type: "chat",
      name: "Other",
      hostId: "host-1",
    });
    seedCanvasWithTiles([filler]);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-named-absent"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: { focusArtifactId: "chat-1" },
    });
  });

  it("keeps the chat focus while the session's chat list has not answered", () => {
    const filler = makeOpenableNodeRef({
      id: "other-chat",
      instanceId: "inst-filler",
      type: "chat",
      name: "Other",
      hostId: "host-1",
    });
    seedCanvasWithTiles([filler]);
    const session = newEmptyEpicSession("epic-1", "host-1");
    expect(session.store.getState().chatRecordListAuthoritative).toBe(false);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-named-absent"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: { focusArtifactId: "chat-1" },
    });
  });

  it("lands on the named tab without a chat focus when the session has no such chat", () => {
    const filler = makeOpenableNodeRef({
      id: "other-chat",
      instanceId: "inst-filler",
      type: "chat",
      name: "Other",
      hostId: "host-1",
    });
    seedCanvasWithTiles([filler]);
    const session = newEmptyEpicSession("epic-1", "host-1");
    session.store.getState().markChatRecordListAuthoritative();
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-named-absent"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
    });
    expect(focusArtifactIdOf(navigate)).toBeUndefined();
  });

  it("focuses the exact plain terminal instance and does not ask for a chat", () => {
    seedCanvasWithTiles([
      {
        id: "chat-1",
        instanceId: "inst-terminal",
        type: "terminal",
        name: "Shell",
        titleSource: "default",
        hostId: "host-1",
        cwd: "/repo",
      },
    ]);
    const navigate = vi.fn();

    expect(
      routeTerminalRow(
        navigate,
        terminalRow("view-tab-1", "pane-1", "inst-terminal"),
      ),
    ).toBe(true);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId: "view-tab-1" },
      search: {
        focusPaneId: "pane-1",
        focusTileInstanceId: "inst-terminal",
      },
    });
    expect(focusArtifactIdOf(navigate)).toBeUndefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId["view-tab-1"]
        ?.tilesByInstanceId["inst-terminal"]?.type,
    ).toBe("terminal");
  });
});
