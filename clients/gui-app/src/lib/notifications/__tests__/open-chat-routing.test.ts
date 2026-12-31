import { acceptingEpicNavigate } from "@/__tests__/accept-epic-navigation";
import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
import { appLocalNotificationsKey } from "@/lib/persist";
import { createAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { rowFromAppLocalEntry } from "@/stores/notifications/merged-notifications";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { HostNotificationsCloudFeedRowV112 } from "@traycer/protocol/host/notifications/contracts";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  parseNotificationPayload,
  routeNotificationForHost,
} from "@/lib/notifications/payload";
import {
  rowFromCloudFeedRow,
  rowFromHostEntry,
} from "@/stores/notifications/merged-notifications";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import { setupImageFailedRow } from "@/lib/notifications/__tests__/setup-notification-rows";
import type {
  NotificationPayload,
  TerminalNotificationPayload,
} from "@/lib/notifications/payload";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { opensPendingMove } from "@/lib/canvas/tile-open/open-tile";
import { readOptionalFocusRequest } from "@/lib/optional-focus-requests";
import { queryClient } from "@/lib/query-client";
import { displayTitle } from "@/lib/display-title";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  collectPanes,
  type TileLayoutNode,
  type TilePane,
} from "@/stores/epics/canvas/tile-tree";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  attachChatLookupSender,
  chatLookupVerdict,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  LOOKUP_EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupFailure,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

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

function splitRoot(tabId: string): TileLayoutNode {
  const root = useEpicCanvasStore.getState().canvasByTabId[tabId]?.root;
  if (root === undefined || root === null || root.kind !== "group") {
    throw new Error("expected a split (group) canvas for this fixture");
  }
  return root;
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
  vi.useFakeTimers();
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    closedTilePayloadsByTabId: {},
    pendingCreateArtifactIds: new Set<string>(),
  });
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  vi.useRealTimers();
});

describe("open-chat notification routing, same-id tile in the same canvas", () => {
  it("rehydrates a released version-4 phase failure through row projection and activation", () => {
    const sourceChatId =
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const canonicalChatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const notificationId = "stream.transport.error:host-a:phase-chat";
    const original = {
      id: notificationId,
      originHostId: "host-a",
      updatedAt: 42,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: sourceChatId,
      message: "Connection lost",
      detail: null,
      payload: {
        kind: "chat" as const,
        epicId: "epic-1",
        chatId: sourceChatId,
      },
      displayedUpdatedAt: 40,
    };
    const key = appLocalNotificationsKey("user-a");
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 4,
        state: {
          byId: { [notificationId]: original },
          orderedIds: [notificationId],
          unreadCount: 1,
        },
      }),
    );
    const store = createAppLocalNotificationsStore(key);
    store.getState().activateIdentity("user-a");
    const restored = store.getState().byId[notificationId];
    expect(restored).toMatchObject({
      id: notificationId,
      originHostId: "host-a",
      readAt: null,
      displayedUpdatedAt: 40,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: canonicalChatId,
      },
    });

    const projected = rowFromAppLocalEntry(restored);
    expect(projected.feedId).toContain(notificationId);
    expect(projected.readAt).toBeNull();
    expect(projected.originHostId).toBe("host-a");
    if (projected.payload === null)
      throw new Error("rehydrated notification has no route");
    expect(projected.payload).toMatchObject({
      kind: "chat",
      epicId: "epic-1",
      chatId: canonicalChatId,
    });

    const tile = makeOpenableNodeRef({
      id: canonicalChatId,
      instanceId: "inst-migrated-phase-chat",
      type: "chat",
      name: "Phase conversation",
      hostId: "host-a",
    });
    seedCanvasWithTiles([tile]);
    window.localStorage.removeItem(key);
    const navigate = vi.fn();
    expect(
      routeNotificationForHost(navigate, projected.payload, 50, {
        originHostId: projected.originHostId,
        effectiveHostId: "host-a",
      }),
    ).toBe(true);
    const intent: unknown = navigate.mock.calls[0]?.[0];
    expect(intent).toMatchObject({
      search: {
        focusArtifactId: canonicalChatId,
        focusTileInstanceId: tile.instanceId,
      },
    });
  });

  it.each(["host", "cloud"])(
    "routes a pre-migration chat-stopped %s feed row to its current tile",
    (origin) => {
      const sourceChatId =
        "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
      const canonicalChatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
      const feedRow: HostNotificationsCloudFeedRowV112 = {
        entryId: "phase-chat-stopped",
        originHostId: "host-a",
        coalesceKey: `agent.stopped:${sourceChatId}`,
        entry: {
          id: "phase-chat-stopped",
          updatedAt: 10,
          readAt: null,
          kind: "agent.stopped",
          sourceRef: sourceChatId,
          severity: "done",
          outcome: "completed",
          epicId: "epic-1",
          chatId: sourceChatId,
          payload: {
            kind: "chat",
            epicId: "epic-1",
            chatId: sourceChatId,
            hostId: "host-a",
            agentName: "Phase agent",
            taskTitle: "Phase task",
            outcome: "completed",
          },
        },
        presentation: { epicTitle: "Phase task", chatTitle: "Phase agent" },
      };
      const cloud = useCloudNotificationsStore.getState();
      cloud.reset();
      try {
        cloud.applySnapshot({
          rows: [feedRow],
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
          version: 1,
        });
        const normalized =
          useCloudNotificationsStore.getState().rawSnapshot?.rowList[0];
        if (normalized === undefined) {
          throw new Error("expected the accepted cloud feed row");
        }
        const row =
          origin === "host"
            ? rowFromHostEntry(feedRow.entry)
            : rowFromCloudFeedRow(normalized);
        if (row.payload === null) throw new Error("expected a chat route");
        const tile = makeOpenableNodeRef({
          id: canonicalChatId,
          instanceId: "inst-phase-chat",
          type: "chat",
          name: "Phase chat",
          hostId: "host-a",
        });
        seedCanvasWithTiles([tile]);
        const navigate = vi.fn();

        expect(row.payload).toMatchObject({
          kind: "chat",
          epicId: "epic-1",
          chatId: canonicalChatId,
          hostId: "host-a",
        });
        expect(
          routeNotificationForHost(navigate, row.payload, 1_000, {
            originHostId: normalized.originHostId,
            effectiveHostId: "host-a",
          }),
        ).toBe(true);
        const intent: unknown = navigate.mock.calls[0]?.[0];
        expect(intent).toMatchObject({
          search: {
            focusArtifactId: canonicalChatId,
            focusTileInstanceId: tile.instanceId,
          },
        });
      } finally {
        useCloudNotificationsStore.getState().reset();
      }
    },
  );

  it.each([
    [
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
      "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
    ],
    [
      "4b3d6e4a-3cc1-4f32-8ef3-8ed5b1666fc7",
      "4b3d6e4a-3cc1-4f32-8ef3-8ed5b1666fc7",
    ],
  ] as const)(
    "routes parsed chat id %s to its current tile %s",
    (sourceChatId, tileId) => {
      const payload = parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: sourceChatId,
      });
      if (payload === null || payload.kind !== "chat") {
        throw new Error("expected a chat notification payload");
      }
      const tile = makeOpenableNodeRef({
        id: tileId,
        instanceId: "inst-canonical-chat",
        type: "chat",
        name: "Canonical chat",
        hostId: "host-a",
      });
      seedCanvasWithTiles([tile]);
      const navigate = vi.fn();

      const routed = routeNotificationForHost(navigate, payload, 1_000, {
        originHostId: "host-a",
        effectiveHostId: "host-a",
      });

      expect(routed).toBe(true);
      const intent: unknown = navigate.mock.calls[0]?.[0];
      expect(intent).toMatchObject({
        search: {
          focusArtifactId: tileId,
          focusTileInstanceId: tile.instanceId,
        },
      });
    },
  );

  it("keeps a terminal-surface chat id unchanged while parsing the payload", () => {
    const terminalId =
      "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";

    expect(
      parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: terminalId,
        surface: "terminal",
      }),
    ).toMatchObject({ kind: "chat", epicId: "epic-1", chatId: terminalId });
  });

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
        focusAgentPublicId: undefined,
        focusPaneId: "pane-1",
        focusTileInstanceId: rightHostTile.instanceId,
      },
    });
  });

  it.each(["rejected", "overtaken while hydrating"])(
    "does not send a jump to an existing tab when its focus is %s",
    async (outcome) => {
      const tiles = ["first", "second"].map((name) =>
        makeOpenableNodeRef({
          id: name,
          instanceId: "inst-" + name,
          type: "chat",
          name,
          hostId: "host-a",
        }),
      );
      seedCanvasWithTiles(tiles);
      if (outcome === "overtaken while hydrating")
        __resetTabNavigationHydrationForTesting();
      const navigate = vi.fn(acceptingEpicNavigate);
      const route = (chatId: string, receivedAt: number): boolean =>
        routeNotificationForHost(
          navigate,
          {
            kind: "chat",
            epicId: "epic-1",
            chatId,
            messageId: "row-" + chatId,
          },
          receivedAt,
          { originHostId: "host-a", effectiveHostId: "host-a" },
        );

      if (outcome === "rejected") {
        const rejected = Promise.withResolvers<void>();
        navigate.mockReturnValueOnce(rejected.promise);
        expect(route("first", 100)).toBe(true);
        rejected.reject(new Error("navigation refused"));
        await rejected.promise.catch(() => undefined);
      } else {
        expect(route("first", 100)).toBe(true);
        expect(navigate).not.toHaveBeenCalled();
      }
      expect(route("second", 101)).toBe(true);
      if (outcome === "overtaken while hydrating")
        tabNavigationController.setHydrationReady(true, navigate, false);
      await vi.advanceTimersByTimeAsync(0);

      const pending = useChatTranscriptJumpStore.getState().requestsByTileId;
      expect(Object.keys(pending)).toEqual(["inst-second"]);
      expect(pending["inst-second"]?.target).toEqual({
        kind: "message",
        messageId: "row-second",
      });
    },
  );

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
        focusAgentPublicId: undefined,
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

    store.closeConfirmedDeletedAgentTiles(
      "epic-1",
      "chat-1",
      "host-closed",
      null,
    );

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

describe("prompt notifications for a chat already open on another host", () => {
  it.each([
    {
      label: "approval",
      payload: {
        kind: "approval" as const,
        epicId: "epic-E",
        chatId: "chat-C",
        approvalId: "approval-C",
        sessionId: undefined,
        artifactId: undefined,
      },
      jumpTarget: { kind: "approval" as const, approvalId: "approval-C" },
    },
    {
      label: "interview",
      payload: {
        kind: "interview" as const,
        epicId: "epic-E",
        chatId: "chat-C",
        interviewBlockId: "interview-C",
      },
      jumpTarget: { kind: "block" as const, blockId: "interview-C" },
    },
  ])(
    "opens the target-host chat and parks the $label prompt jump",
    ({ payload, jumpTarget }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab("epic-E", "Epic E");
      const hostATile = makeOpenableNodeRef({
        id: "chat-C",
        instanceId: "chat-C-host-A",
        type: "chat",
        name: "Chat C on A",
        hostId: "host-A",
      });
      store.openTileInTab(tabId, hostATile);
      expect(requirePane(tabId).activeTabId).toBe(hostATile.instanceId);

      const navigate = vi.fn(acceptingEpicNavigate);
      const routed = routeNotificationForHost(navigate, payload, 1_000, {
        originHostId: "host-B",
        effectiveHostId: "host-A",
      });

      expect(routed).toBe(true);
      const after = useEpicCanvasStore.getState();
      expect(after.activeTabId).toBe(tabId);
      const canvas = after.canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected Epic E canvas");
      const activeTileId = requirePane(tabId).activeTabId;
      if (activeTileId === null) throw new Error("expected active chat tile");
      expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
        id: "chat-C",
        type: "chat",
        hostId: "host-B",
      });
      const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
      expect(Object.keys(jumps)).toEqual([activeTileId]);
      expect(jumps[activeTileId]?.target).toEqual(jumpTarget);
    },
  );

  it.each([
    { effectiveHostId: "host-A", label: "another host" },
    { effectiveHostId: "host-B", label: "the target host" },
  ])(
    "opens a missing approval chat on host B when $label is effective",
    ({ effectiveHostId }) => {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab("epic-E", "Epic E");
      const bystander = makeOpenableNodeRef({
        id: "other-chat",
        instanceId: "other-chat-host-A",
        type: "chat",
        name: "Other chat",
        hostId: "host-A",
      });
      store.openTileInTab(tabId, bystander);
      const navigate = vi.fn(acceptingEpicNavigate);
      const jumpTarget = {
        kind: "approval" as const,
        approvalId: "approval-C",
      };

      const routed = routeNotificationForHost(
        navigate,
        {
          kind: "approval",
          epicId: "epic-E",
          chatId: "chat-C",
          approvalId: "approval-C",
          sessionId: undefined,
          artifactId: undefined,
        },
        1_000,
        { originHostId: "host-B", effectiveHostId },
      );

      expect(routed).toBe(true);
      const after = useEpicCanvasStore.getState();
      expect(after.activeTabId).toBe(tabId);
      const canvas = after.canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected Epic E canvas");
      const activeTileId = requirePane(tabId).activeTabId;
      if (activeTileId === null) throw new Error("expected active chat tile");
      expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
        id: "chat-C",
        type: "chat",
        name: displayTitle("", "chat"),
        hostId: "host-B",
      });
      const intent: unknown = navigate.mock.calls.at(-1)?.[0];
      expect(intent).toMatchObject({
        params: { epicId: "epic-E", tabId },
        search: {
          focusArtifactId: "chat-C",
          focusPaneId: requirePane(tabId).id,
          focusTileInstanceId: activeTileId,
        },
      });
      const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
      expect(Object.keys(jumps)).toEqual([activeTileId]);
      expect(jumps[activeTileId]?.target).toEqual(jumpTarget);
    },
  );

  it("keeps a plain chat without host identity on the hostless record auto-open", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-E", "Epic E");
    const bystander = makeOpenableNodeRef({
      id: "other-chat",
      instanceId: "other-chat-host-A",
      type: "chat",
      name: "Other chat",
      hostId: "host-A",
    });
    store.openTileInTab(tabId, bystander);
    const navigate = vi.fn(acceptingEpicNavigate);

    const routed = routeNotificationForHost(
      navigate,
      { kind: "chat", epicId: "epic-E", chatId: "chat-C" },
      1_000,
      { originHostId: null, effectiveHostId: "host-A" },
    );

    expect(routed).toBe(false);
    const intent: unknown = navigate.mock.calls.at(-1)?.[0];
    expect(intent).toMatchObject({
      params: { epicId: "epic-E" },
      search: { focusArtifactId: "chat-C" },
    });
    expect(requirePane(tabId).activeTabId).toBe(bystander.instanceId);
    expect(postedJumpForChat("chat-C", "host-A")).toBeUndefined();
  });
});

describe("chat notifications with a durable host, a chat with no tile here", () => {
  function untitledChat(overrides: Partial<ChatProjection>): ChatProjection {
    return {
      id: "chat-1",
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: "host-B",
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  /** The name the chat's tile opens under, from the intent the route issues. */
  function openedTileName(setup: () => void): string {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    store.openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "other-chat",
        instanceId: "other-chat-host-A",
        type: "chat",
        name: "Other chat",
        hostId: "host-A",
      }),
    );
    setup();
    const routed = routeNotificationForHost(
      vi.fn(),
      { kind: "chat", epicId: "epic-1", chatId: "chat-1", hostId: "host-B" },
      1_000,
      { originHostId: null, effectiveHostId: "host-A" },
    );
    expect(routed).toBe(true);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const opened = Object.values(canvas?.tilesByInstanceId ?? {}).find(
      (tile) => tile?.id === "chat-1",
    );
    if (opened === undefined) throw new Error("expected the chat to open");
    return opened.name;
  }

  function holdChat(chat: ChatProjection): void {
    const session = newEmptyEpicSession("epic-1", "host-A").handle;
    session.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
    });
  }

  it.each([
    ["a bot", {}, "New bot"],
    ["a thread", { chatKind: "thread" as const }, "New thread"],
  ])(
    "opens %s the task holds untitled under its kind's name",
    (_label, overrides, expected) => {
      expect(openedTileName(() => holdChat(untitledChat(overrides)))).toBe(
        expected,
      );
    },
  );

  it("opens it as Untitled agent when the task is not open here", () => {
    expect(openedTileName(() => undefined)).toBe("Untitled agent");
  });
});

/**
 * The navigation payload of a team's review decision on a message sent by
 * `chat-1` of `epic-1`, bound to `host-B`, as the merged feed builds it.
 */
function reviewDecisionPayload(
  surface: "chat" | "terminal",
): NotificationPayload {
  const row = rowFromCloudFeedRow({
    entryId: "review-decided-1",
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "a2a-review:review-1",
    entry: {
      id: "review-decided-1",
      updatedAt: 1,
      readAt: null,
      kind: "a2a.review.decided",
      sourceRef: null,
      severity: "info",
      outcome: "completed",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "a2a_review_decided",
        reviewId: "review-1",
        decision: "approved",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-B",
        surface,
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  });
  if (row.payload === null) throw new Error("expected a routable payload");
  return row.payload;
}

describe("chat notifications with a durable host", () => {
  it("opens a failed setup image's chat on the computer the row names", () => {
    const row = setupImageFailedRow(
      { epicId: "epic-1", chatId: "chat-1", hostId: "host-B", surface: "chat" },
      "Ship the build",
    );
    expect(row).toMatchObject({
      title: "Ship the build",
      body: "Setup v4 is saved, but its image did not build. Nothing has changed on any sandbox.",
      severity: "failure",
    });
    expect(classifyNotificationLifecycle(row)).toEqual({
      section: "attention",
      tier: "failure",
    });
    if (row.payload === null) throw new Error("expected a routable payload");
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    const routed = routeNotificationForHost(vi.fn(), row.payload, 1_000, {
      originHostId: row.originHostId,
      effectiveHostId: "host-A",
    });

    expect(routed).toBe(true);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const activeTileId = requirePane(tabId).activeTabId;
    if (canvas === undefined || activeTileId === null) {
      throw new Error("expected the opened chat tile");
    }
    expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: "host-B",
    });
  });

  it("opens a team review decision's chat on the host its payload names", () => {
    const payload = reviewDecisionPayload("chat");
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");

    const routed = routeNotificationForHost(vi.fn(), payload, 1_000, {
      originHostId: null,
      effectiveHostId: "host-A",
    });

    expect(routed).toBe(true);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const activeTileId = requirePane(tabId).activeTabId;
    if (canvas === undefined || activeTileId === null) {
      throw new Error("expected the opened chat tile");
    }
    expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: "host-B",
    });
  });

  it("activates the same-id chat on its named host and parks its message jump there", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    const activeHostATile = makeOpenableNodeRef({
      id: "chat-1",
      instanceId: "chat-1-host-A",
      type: "chat",
      name: "Chat on A",
      hostId: "host-A",
    });
    store.openTileInTab(tabId, activeHostATile);
    expect(requirePane(tabId).activeTabId).toBe(activeHostATile.instanceId);

    const routed = routeNotificationForHost(
      acceptingEpicNavigate,
      {
        kind: "chat",
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-B",
        messageId: "message-on-B",
      },
      1_000,
      { originHostId: null, effectiveHostId: "host-A" },
    );

    expect(routed).toBe(true);
    const after = useEpicCanvasStore.getState();
    expect(after.activeTabId).toBe(tabId);
    const canvas = after.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected the task canvas");
    const activeTileId = requirePane(tabId).activeTabId;
    if (activeTileId === null) throw new Error("expected active chat tile");
    expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: "host-B",
    });
    expect(activeTileId).not.toBe(activeHostATile.instanceId);
    expect(canvas.tilesByInstanceId[activeHostATile.instanceId]).toEqual(
      activeHostATile,
    );
    const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
    expect(Object.keys(jumps)).toEqual([activeTileId]);
    expect(jumps[activeTileId]?.target).toEqual({
      kind: "message",
      messageId: "message-on-B",
    });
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

    const session = newEmptyEpicSession("epic-1", "host-open").handle;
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
    newEmptyEpicSession("epic-1", "host-open").handle;

    expect(routeAgentNotification()).toBe(true);
    expect(requirePane(tabId).previewTabId).toBe(closedAgent.instanceId);
  });
});

const CONVERTED_CHAT_RECORD: CompatibleChatRecordSummary = {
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
  ownerEpoch: 0,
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
    const session = newEmptyEpicSession("epic-1", "host-1").handle;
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
    const session = newEmptyEpicSession("epic-1", "host-1").handle;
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
    const session = newEmptyEpicSession("epic-1", "host-1").handle;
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

describe("a team's review decision for a terminal agent", () => {
  const SEEN = (receivedAt: number) => ({
    epicId: "epic-1",
    artifactId: "chat-1",
    focusedAt: receivedAt,
  });

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    queryClient.clear();
  });

  function route(navigate: Mock, receivedAt: number): boolean {
    return routeNotificationForHost(
      navigate,
      reviewDecisionPayload("terminal"),
      receivedAt,
      { originHostId: null, effectiveHostId: "host-A" },
    );
  }

  function terminalTile(hostId: string): EpicCanvasTileRef {
    return {
      id: "chat-1",
      instanceId: `inst-terminal-${hostId}`,
      type: "terminal",
      name: "Shell",
      titleSource: "default",
      hostId,
      cwd: "/repo",
    };
  }

  /** The Task's tab with `tiles` open, and whether the chat list answered. */
  function openTask(
    tiles: readonly EpicCanvasTileRef[],
    chatList: "authoritative" | "unanswered" | "no-session",
  ): string {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");
    for (const tile of tiles) store.openTileInTab(tabId, tile);
    if (chatList !== "no-session") {
      const session = newEmptyEpicSession("epic-1", "host-A").handle;
      if (chatList === "authoritative") {
        session.store.getState().markChatRecordListAuthoritative();
      }
    }
    return tabId;
  }

  function openedTile(
    tabId: string,
    instanceId: string,
  ): EpicCanvasTileRef | undefined {
    return useEpicCanvasStore.getState().canvasByTabId[tabId]
      ?.tilesByInstanceId[instanceId];
  }

  function closedPayloads(tabId: string): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId] ?? {},
    );
  }

  function chatTilesOfId(): EpicCanvasTileRef[] {
    return Object.values(useEpicCanvasStore.getState().canvasByTabId)
      .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
      .filter(
        (tile): tile is EpicCanvasTileRef =>
          tile !== undefined && tile.type === "chat" && tile.id === "chat-1",
      );
  }

  it("lands on the Task, creating no chat tile, for a closed terminal on another device", () => {
    const tabId = openTask([], "authoritative");
    const navigate = vi.fn();

    expect(route(navigate, 3_000)).toBe(false);

    expect(chatTilesOfId()).toEqual([]);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
    });
    expect(focusArtifactIdOf(navigate)).toBeUndefined();
    expect(readOptionalFocusRequest(SEEN(3_000))).toBeNull();
  });

  it("focuses the terminal tile open on its bound host, and creates no chat tile", () => {
    const tile = terminalTile("host-B");
    const tabId = openTask([tile], "authoritative");
    const navigate = vi.fn();

    expect(route(navigate, 3_100)).toBe(true);

    expect(chatTilesOfId()).toEqual([]);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
      search: { focusTileInstanceId: tile.instanceId },
    });
  });

  it("does not focus a same-id terminal bound to another host, and takes the Task fallback", () => {
    const tabId = openTask([terminalTile("host-A")], "authoritative");
    const navigate = vi.fn();

    expect(route(navigate, 3_200)).toBe(false);

    expect(chatTilesOfId()).toEqual([]);
    const intent = lastNavigation(navigate);
    expect(intent).toMatchObject({ params: { epicId: "epic-1", tabId } });
    expect(JSON.stringify(intent)).not.toContain("inst-terminal-host-A");
  });

  it("opens the chat on its bound host when the open Task already holds the converted chat", () => {
    const tabId = openTask([], "no-session");
    const session = newEmptyEpicSession("epic-1", "host-A").handle;
    session.store
      .getState()
      .applyChatRecords(
        [{ ...CONVERTED_CHAT_RECORD, originHostId: "host-B" }],
        null,
      );

    expect(route(vi.fn(), 3_300)).toBe(true);

    const activeTileId = requirePane(tabId).activeTabId;
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || activeTileId === null) {
      throw new Error("expected the opened chat tile");
    }
    expect(canvas.tilesByInstanceId[activeTileId]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: "host-B",
    });
  });

  it.each([
    ["the Task has no open session", "no-session" as const],
    ["its chat list has not answered", "unanswered" as const],
  ])(
    "opens the Task and asks for the id as an optional focus when %s, creating no chat tile",
    (_name, chatList) => {
      const tabId = openTask([], chatList);
      const navigate = vi.fn();
      const receivedAt = chatList === "no-session" ? 4_000 : 4_100;

      expect(route(navigate, receivedAt)).toBe(false);

      expect(chatTilesOfId()).toEqual([]);
      expect(lastNavigation(navigate)).toMatchObject({
        params: { epicId: "epic-1", tabId },
        search: { focusArtifactId: "chat-1" },
      });
      // Bound to the sender's host, so a same-id chat on another host cannot
      // answer it.
      expect(readOptionalFocusRequest(SEEN(receivedAt))).toEqual({
        boundHostId: "host-B",
      });
    },
  );

  it("takes the Task fallback, not the chat route, when the chat list holds the id only on another host", () => {
    const tabId = openTask([], "no-session");
    const session = newEmptyEpicSession("epic-1", "host-A").handle;
    session.store
      .getState()
      .applyChatRecords(
        [{ ...CONVERTED_CHAT_RECORD, originHostId: "host-1" }],
        null,
      );
    const navigate = vi.fn();

    expect(route(navigate, 3_400)).toBe(false);

    expect(chatTilesOfId()).toEqual([]);
    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
    });
    expect(readOptionalFocusRequest(SEEN(3_400))).toEqual({
      boundHostId: "host-B",
    });
  });

  it("asks for nothing once the answered list holds the id on another host only", () => {
    const tabId = openTask([], "no-session");
    const session = newEmptyEpicSession("epic-1", "host-A").handle;
    session.store
      .getState()
      .applyChatRecords(
        [{ ...CONVERTED_CHAT_RECORD, originHostId: "host-1" }],
        null,
      );
    session.store.getState().markChatRecordListAuthoritative();
    const navigate = vi.fn();

    expect(route(navigate, 3_450)).toBe(false);

    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
    });
    expect(focusArtifactIdOf(navigate)).toBeUndefined();
    expect(readOptionalFocusRequest(SEEN(3_450))).toBeNull();
  });

  it("asks for nothing once the bound host removed the chat, whatever the session's host says", () => {
    const tabId = openTask([], "no-session");
    const session = newEmptyEpicSession("epic-1", "host-A").handle;
    // The session's computer reads by id, so only the removal says the chat is
    // gone.
    recordNegotiatedHostManifest(session.hostId, {
      "epic.listChatRecords": { major: 1, minor: 17 },
    });
    session.store.getState().markChatRecordListAuthoritative();
    session.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: "epic-1",
        chatId: "chat-1",
        ownerUserId: "user-test",
        originHostId: "host-B",
        ownerEpoch: 0,
        reason: "deleted",
      },
    ]);
    const navigate = vi.fn();

    expect(route(navigate, 3_460)).toBe(false);

    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
    });
    expect(focusArtifactIdOf(navigate)).toBeUndefined();
    resetNegotiatedManifests();
  });

  it("focuses the terminal tile on the bound host when a same-id tile on another host comes first in the canvas", () => {
    const wrongHost = terminalTile("host-A");
    const boundHost = terminalTile("host-B");
    const tabId = openTask([wrongHost, boundHost], "authoritative");
    const navigate = vi.fn();

    expect(route(navigate, 3_500)).toBe(true);

    expect(lastNavigation(navigate)).toMatchObject({
      params: { epicId: "epic-1", tabId },
      search: { focusTileInstanceId: boundHost.instanceId },
    });
  });

  describe("an explicit chat beats a stale terminal tile", () => {
    it("opens the chat for a notice that says chat, though two same-id terminal tiles are open on its host", () => {
      const stale = terminalTile("host-B");
      const duplicate = { ...stale, instanceId: "another-terminal" };
      const tabId = openTask([stale], "authoritative");
      // Normal opens deduplicate. Recreate a restored canvas with two copies.
      const pane = requirePane(tabId);
      const { canvasByTabId } = useEpicCanvasStore.getState();
      const canvas = canvasByTabId[tabId];
      if (!canvas) throw new Error("missing restored canvas");
      useEpicCanvasStore.setState({
        canvasByTabId: {
          ...canvasByTabId,
          [tabId]: {
            ...canvas,
            root: {
              ...pane,
              tabInstanceIds: [stale.instanceId, duplicate.instanceId],
            },
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              [duplicate.instanceId]: duplicate,
            },
          },
        },
      });
      expect(requirePane(tabId).tabInstanceIds).toHaveLength(2);
      const closedBefore = closedPayloads(tabId);
      const navigate = vi.fn();

      expect(
        routeNotificationForHost(
          navigate,
          reviewDecisionPayload("chat"),
          3_600,
          { originHostId: null, effectiveHostId: "host-A" },
        ),
      ).toBe(true);

      expect(chatTilesOfId()).toHaveLength(1);
      expect(chatTilesOfId()[0]).toMatchObject({ hostId: "host-B" });
      const activeId = requirePane(tabId).activeTabId;
      expect(activeId).not.toBe(stale.instanceId);
      expect(openedTile(tabId, stale.instanceId)).toBeUndefined();
      expect(openedTile(tabId, duplicate.instanceId)).toBeUndefined();
      expect(closedPayloads(tabId)).toEqual(closedBefore);
      expect(JSON.stringify(lastNavigation(navigate) ?? null)).not.toContain(
        stale.instanceId,
      );
    });

    it("opens the converted chat for a terminal notice whose chat is held on its host, though a stale terminal tile is open there", () => {
      const stale = terminalTile("host-B");
      const tabId = openTask([stale], "no-session");
      const session = newEmptyEpicSession("epic-1", "host-A").handle;
      session.store
        .getState()
        .applyChatRecords(
          [{ ...CONVERTED_CHAT_RECORD, originHostId: "host-B" }],
          null,
        );
      const closedBefore = closedPayloads(tabId);
      const navigate = vi.fn();

      expect(route(navigate, 3_700)).toBe(true);

      expect(chatTilesOfId()).toHaveLength(1);
      expect(requirePane(tabId).activeTabId).not.toBe(stale.instanceId);
      expect(openedTile(tabId, stale.instanceId)).toBeUndefined();
      expect(closedPayloads(tabId)).toEqual(closedBefore);
      expect(JSON.stringify(lastNavigation(navigate) ?? null)).not.toContain(
        stale.instanceId,
      );
    });

    it("replaces the stale terminal tile in place in a split canvas, leaving the other pane alone", () => {
      const stale = terminalTile("host-B");
      const tabId = openTask([stale], "authoritative");
      const store = useEpicCanvasStore.getState();
      const paneAId = requirePane(tabId).id;
      const other = makeOpenableNodeRef({
        id: "spec-1",
        instanceId: "spec-1-instance",
        type: "spec",
        name: "Other work",
        hostId: "host-A",
      });
      store.splitPaneWithNode(tabId, paneAId, "right", other);
      const panesBefore = collectPanes(splitRoot(tabId));
      const paneBBefore = panesBefore.find((pane) => pane.id !== paneAId);
      expect(paneBBefore?.tabInstanceIds).toEqual([other.instanceId]);
      const navigate = vi.fn();

      expect(
        routeNotificationForHost(
          navigate,
          reviewDecisionPayload("chat"),
          3_800,
          { originHostId: null, effectiveHostId: "host-A" },
        ),
      ).toBe(true);

      const panes = collectPanes(splitRoot(tabId));
      expect(panes.map((pane) => pane.id)).toEqual(
        panesBefore.map((pane) => pane.id),
      );
      const paneA = panes.find((pane) => pane.id === paneAId);
      const paneB = panes.find((pane) => pane.id !== paneAId);
      expect(paneA?.tabInstanceIds).toHaveLength(1);
      const chat = openedTile(tabId, paneA?.tabInstanceIds[0] ?? "");
      expect(chat).toMatchObject({
        type: "chat",
        id: "chat-1",
        hostId: "host-B",
      });
      expect(paneA?.activeTabId).toBe(chat?.instanceId);
      expect(paneB?.tabInstanceIds).toEqual(paneBBefore?.tabInstanceIds);
      expect(paneB?.activeTabId).toBe(paneBBefore?.activeTabId);
      expect(openedTile(tabId, stale.instanceId)).toBeUndefined();
    });

    it("leaves the whole canvas as it was, and reports not routed, while the chat is pending its move", () => {
      const stale = terminalTile("host-B");
      const tabId = openTask([stale], "no-session");
      const session = newEmptyEpicSession("epic-1", "host-A").handle;
      session.store.getState().applyChatRecords(
        [
          {
            ...CONVERTED_CHAT_RECORD,
            originHostId: "host-B",
            pendingMove: true,
          },
        ],
        null,
      );
      const canvasBefore = structuredClone(
        useEpicCanvasStore.getState().canvasByTabId,
      );
      const closedBefore = structuredClone(
        useEpicCanvasStore.getState().closedTilePayloadsByTabId,
      );
      const navigate = vi.fn();

      const routed = routeNotificationForHost(
        navigate,
        reviewDecisionPayload("chat"),
        3_900,
        { originHostId: null, effectiveHostId: "host-A" },
      );

      expect(routed).toBe(false);
      expect(useEpicCanvasStore.getState().canvasByTabId).toEqual(canvasBefore);
      expect(useEpicCanvasStore.getState().closedTilePayloadsByTabId).toEqual(
        closedBefore,
      );
      expect(openedTile(tabId, stale.instanceId)).toBeDefined();
      // The refusal falls to the hostless open, whose focus stays bound to the
      // sender's host.
      expect(readOptionalFocusRequest(SEEN(3_900))).toEqual({
        boundHostId: "host-B",
      });
    });

    it("opens the chat on its host while the same id is pending its move on another host", () => {
      const tabId = openTask([], "no-session");
      const session = newEmptyEpicSession("epic-1", "host-A").handle;
      session.store.getState().applyChatRecords(
        [
          {
            ...CONVERTED_CHAT_RECORD,
            originHostId: "host-A",
            pendingMove: true,
          },
        ],
        null,
      );

      expect(
        routeNotificationForHost(
          vi.fn(),
          reviewDecisionPayload("chat"),
          4_200,
          { originHostId: null, effectiveHostId: "host-A" },
        ),
      ).toBe(true);

      expect(chatTilesOfId()).toHaveLength(1);
      expect(chatTilesOfId()[0]).toMatchObject({ hostId: "host-B" });
      expect(requirePane(tabId).activeTabId).toBe(
        chatTilesOfId()[0]?.instanceId,
      );
    });

    it("opens a pending-move chat's tile only for the host the record is on", () => {
      openTask([], "no-session");
      const session = newEmptyEpicSession("epic-1", "host-A").handle;
      session.store.getState().applyChatRecords(
        [
          {
            ...CONVERTED_CHAT_RECORD,
            originHostId: "host-A",
            pendingMove: true,
          },
        ],
        null,
      );
      const intent = (hostId: string) =>
        tileIntent(
          makeOpenableNodeRef({
            id: "chat-1",
            instanceId: `inst-${hostId}`,
            type: "chat",
            name: "Chat",
            hostId,
          }),
          { epicId: "epic-1" },
          "host",
          "direct_ui",
        );

      expect(opensPendingMove(intent("host-B"))).toBe(false);
      expect(opensPendingMove(intent("host-A"))).toBe(true);
    });
  });
});

describe("a terminal notification for a chat the answered list leaves out", () => {
  let session: OpenedStoreForTest;
  let computer: LookupComputer;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    signInLookupViewer(LOOKUP_VIEWER);
    negotiateChatList(17);
    session = openLookupSession();
    session.store.getState().markChatRecordListAuthoritative();
    getOpenEpicRegistry().acquire(LOOKUP_EPIC_ID, () => session);
    handleHostIds.set(session, LOOKUP_HOST_ID);
    computer = lookupComputer(LOOKUP_VIEWER);
    detach = attachChatLookupSender(session, {
      client: computer.client,
      viewerUserId: LOOKUP_VIEWER,
    });
  });

  afterEach(() => {
    detach();
    getOpenEpicRegistry().release(LOOKUP_EPIC_ID, "discard", null);
    resetNegotiatedManifests();
    useAuthStore.getState().setSignedOut();
    queryClient.clear();
    vi.useRealTimers();
  });

  /** The chat its terminal row asks the landing to open. */
  function askedFocus(): unknown {
    const navigate = vi.fn();
    routeNotificationForHost(
      navigate,
      {
        kind: "terminal",
        epicId: LOOKUP_EPIC_ID,
        terminalId: "chat-1",
        tabId: "view-tab-1",
        paneId: "pane-1",
        tileInstanceId: "inst-named-absent",
      },
      1_000,
      { originHostId: LOOKUP_HOST_ID, effectiveHostId: LOOKUP_HOST_ID },
    );
    return focusArtifactIdOf(navigate);
  }

  async function read(): Promise<void> {
    ensureChatsHeld(session, ["chat-1"], LOOKUP_HOST_ID);
    await vi.advanceTimersByTimeAsync(0);
  }

  it("asks for a chat no read has answered for", () => {
    expect(askedFocus()).toBe("chat-1");
  });

  it("asks for a chat the computer could not decide", async () => {
    computer.answer = () => rowsAnswer({ undecided: ["chat-1"] });
    await read();

    expect(askedFocus()).toBe("chat-1");
  });

  it("asks for a chat whose read failed", async () => {
    computer.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    await read();
    expect(chatLookupVerdict(session, "chat-1", LOOKUP_HOST_ID)).toBe("failed");

    expect(askedFocus()).toBe("chat-1");
  });

  it("does not ask for a chat read as absent", async () => {
    await read();

    expect(askedFocus()).toBeUndefined();
  });

  it("does not ask for a chat removed on the computer", () => {
    session.store.getState().applyChatRecordDeltas([
      {
        kind: "remove",
        epicId: LOOKUP_EPIC_ID,
        chatId: "chat-1",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: LOOKUP_HOST_ID,
        ownerEpoch: 0,
        reason: "deleted",
      },
    ]);

    expect(askedFocus()).toBeUndefined();
  });
});
