import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";
import { Toaster } from "@/components/ui/sonner";
import {
  displayHostChannelEmission,
  resetNotificationFeedDisplayReceiptsForTests,
} from "@/lib/notifications/notification-display";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import {
  isNotificationPayloadRoutable,
  parseNotificationPayload,
  routeNotificationForHost,
} from "@/lib/notifications/payload";
import {
  notificationPayloadRequiresOriginHost,
  useNotificationActivationWithNavigate,
} from "@/hooks/notifications/use-notification-activation";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  completePipConversion,
  convertBrowserTabToPip,
  dismissPip,
  getPipSnapshot,
  pipStore,
} from "@/lib/browser-view/pip/pip-store";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { TilePane } from "@/stores/epics/canvas/tile-tree";

const PARKED_PAYLOAD = {
  kind: "browser_human_needed",
  epicId: "epic-1",
  chatId: "chat-1",
  sessionId: "session-9",
  tabId: "browser-tab-3",
  reason: "sign in to example.com",
};

const mobileViewportState = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, isMobileViewport: () => mobileViewportState.value };
});

function navigateRecorder(): {
  readonly calls: NavigateOptions[];
  readonly navigate: UseNavigateResult<string>;
} {
  const calls: NavigateOptions[] = [];
  const navigate = ((options: NavigateOptions) => {
    calls.push(options);
    return Promise.resolve();
  }) as UseNavigateResult<string>;
  return { calls, navigate };
}

function setHeaderTabs(
  refs: ReadonlyArray<TabRef>,
  activeRef: TabRef | null,
): void {
  const layout = {
    ...emptyTabStripLayout(),
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: tabItemId(ref),
      ref,
    })),
    activeItemId: activeRef === null ? null : tabItemId(activeRef),
    activationHistory: refs,
  };
  useTabsStore.setState({
    ...layout,
    stripOrder: flattenLayoutRefs(layout),
  });
}

function activeHeaderEpicTabId(): string | null {
  const state = useTabsStore.getState();
  const active = state.items.find((item) => item.id === state.activeItemId);
  return active?.kind === "tab" && active.ref.kind === "epic"
    ? active.ref.id
    : null;
}

function activeTile(tabId: string): EpicCanvasTileRef | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.activePaneId === null) return null;
  const pane = collectPanes(canvas.root).find(
    (entry) => entry.id === canvas.activePaneId,
  );
  const instanceId = pane?.activeTabId;
  return instanceId === null || instanceId === undefined
    ? null
    : (canvas.tilesByInstanceId[instanceId] ?? null);
}

function convertBrowserTabToPipAndGetSelectionId(input: {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
}): string {
  convertBrowserTabToPip({
    epicId: "epic-1",
    ...input,
    origin: "manual",
    onReady: vi.fn(),
    onError: vi.fn(),
  });
  const selectionId = getPipSnapshot("epic-1").pendingTarget?.selectionId;
  if (selectionId === undefined) throw new Error("expected pending conversion");
  return selectionId;
}

function assertActiveBrowserTile(
  tabId: string,
  tileId: string,
  hostId: string,
): void {
  expect(activeHeaderEpicTabId()).toBe(tabId);
  expect(activeTile(tabId)).toMatchObject({
    id: tileId,
    type: "browser-session",
    hostId,
  });
}

function seedCanvasWithTile(tile: EpicCanvasTileRef, hostId: string): void {
  const pane: TilePane = {
    kind: "pane",
    id: "pane-1",
    tabInstanceIds: [tile.instanceId],
    activeTabId: tile.instanceId,
    previewTabId: null,
    activationHistory: [tile.instanceId],
  };
  const canvas: EpicCanvasState = {
    activePaneId: "pane-1",
    root: pane,
    tilesByInstanceId: { [tile.instanceId]: tile },
    sizesByGroupId: {},
  };
  useEpicCanvasStore.setState({
    tabsById: {
      "view-tab-1": { tabId: "view-tab-1", epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: { "view-tab-1": canvas },
    openTabOrder: ["view-tab-1"],
  });
  setHeaderTabs([{ kind: "epic", id: "view-tab-1" }], {
    kind: "epic",
    id: "view-tab-1",
  });
  // The tile's own host, restated at the seed: the two cases below differ only
  // in which host the seeded tile is on, and a helper that never asserted it
  // would let a builder change silently make both cases the same case.
  expect(tile.hostId).toBe(hostId);
}

/**
 * A parked browser session's notification deep-links to the tile
 * showing that session, on the host the session lives on. It is the terminal
 * row's shape - an exact tile addressed by id - not a chat row's.
 */
describe("parked browser session notification routing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
    });
    setHeaderTabs([], null);
    mobileViewportState.value = false;
    useSettingsStore
      .getState()
      .setTilePlacement(DEFAULT_TILE_PLACEMENT_SETTINGS);
    pipStore.setState({ snapshotByEpicId: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    mobileViewportState.value = false;
    dismissPip("epic-1");
    useSettingsStore
      .getState()
      .setTilePlacement(DEFAULT_TILE_PLACEMENT_SETTINGS);
    pipStore.setState({ snapshotByEpicId: {} });
    useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  });

  it("parses the persisted payload into a tile-addressed route", () => {
    expect(parseNotificationPayload(PARKED_PAYLOAD)).toEqual({
      kind: "browserSession",
      epicId: "epic-1",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      requestingChatId: "chat-1",
    });
    // A row that cannot name its tile is not a deep link.
    expect(
      parseNotificationPayload({ ...PARKED_PAYLOAD, tabId: "" }),
    ).toBeNull();
    expect(
      isNotificationPayloadRoutable({
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      }),
    ).toBe(true);
  });

  it("opens a missing target on the origin host over the current tile", () => {
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    seedCanvasWithTile(bystander, "host-a");
    expect(activeTile("view-tab-1")?.id).toBe(bystander.id);
    const { navigate, calls } = navigateRecorder();

    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(calls).toHaveLength(1);
    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(routed).toBe(true);
  });

  it("opens the requested tab in the current task when its host toast is clicked", async ({
    onTestFinished,
  }) => {
    seedCanvasWithTile(
      makeBrowserSessionTileRef({
        hostId: "host-a",
        sessionId: "other-session",
        tabId: "other-tab",
      }),
      "host-a",
    );
    const { navigate, calls } = navigateRecorder();
    const { result } = renderHook(() =>
      useNotificationActivationWithNavigate(navigate),
    );
    resetNotificationFeedDisplayReceiptsForTests();
    onTestFinished(() => {
      toast.dismiss();
      cleanup();
      resetNotificationFeedDisplayReceiptsForTests();
    });
    render(createElement(Toaster));
    await act(async () => {
      await displayHostChannelEmission(
        [
          {
            id: "needs-browser",
            updatedAt: 10,
            readAt: null,
            kind: "browser.human.needed",
            sourceRef: PARKED_PAYLOAD.sessionId,
            severity: "needs_action",
            outcome: null,
            resolvedAt: null,
            epicId: PARKED_PAYLOAD.epicId,
            chatId: PARKED_PAYLOAD.chatId,
            payload: PARKED_PAYLOAD,
          },
        ],
        {
          showNotification: () =>
            Promise.resolve<NotificationShowOutcome>("presented"),
          playChime: vi.fn(),
          notifies: () => true,
          onToastClick: (row) => {
            if (row.payload === null) throw new Error("Missing toast route");
            result.current.activate({
              payload: row.payload,
              originHostId: row.originHostId,
              feedId: row.feedId,
              receivedAt: row.createdAt,
              onResult: null,
            });
          },
        },
        "host-b",
      );
      await vi.advanceTimersByTimeAsync(20);
    });

    fireEvent.click(screen.getByRole("button", { name: /Browser needs you/ }));
    expect(calls).toHaveLength(1);
    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-b",
    );
  });

  it("keeps a browser notification on the canvas under PiP placement", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    seedCanvasWithTile(bystander, "host-a");
    const { navigate, calls } = navigateRecorder();

    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(routed).toBe(true);
    expect(calls).toHaveLength(1);
    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId["view-tab-1"];
    if (canvas === undefined) throw new Error("expected the task canvas");
    const activePane = collectPanes(canvas.root).find(
      (pane) => pane.id === canvas.activePaneId,
    );
    expect(calls[0]?.search).toMatchObject({
      focusPaneId: activePane?.id,
      focusTileInstanceId: activePane?.activeTabId,
    });
    expect(getPipSnapshot("epic-1").pendingTarget).toBeNull();
  });

  it("cancels a matching manual PiP conversion when the notification claims its tile", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    seedCanvasWithTile(bystander, "host-a");
    const onReady = vi.fn();
    convertBrowserTabToPip({
      epicId: "epic-1",
      hostId: "host-a",
      sessionId: "session-9",
      tabId: "browser-tab-3",
      origin: "manual",
      onReady,
      onError: vi.fn(),
    });
    const selectionId = getPipSnapshot("epic-1").pendingTarget?.selectionId;
    if (selectionId === undefined)
      throw new Error("expected pending conversion");

    const { navigate } = navigateRecorder();
    routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );
    completePipConversion("epic-1", selectionId);

    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(onReady).not.toHaveBeenCalled();
    expect(getPipSnapshot("epic-1").target).toBeNull();
    expect(getPipSnapshot("epic-1").pendingTarget).toBeNull();
  });

  it("preserves a pending PiP conversion for a different browser tab", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    seedCanvasWithTile(bystander, "host-a");
    const onReady = vi.fn();
    convertBrowserTabToPip({
      epicId: "epic-1",
      hostId: "host-a",
      sessionId: "session-pending",
      tabId: "browser-tab-pending",
      origin: "manual",
      onReady,
      onError: vi.fn(),
    });
    const pending = getPipSnapshot("epic-1").pendingTarget;
    if (pending === null) throw new Error("expected pending conversion");

    const { navigate } = navigateRecorder();
    routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(getPipSnapshot("epic-1").pendingTarget).toEqual(pending);
    completePipConversion("epic-1", pending.selectionId);
    expect(getPipSnapshot("epic-1").target).toMatchObject({
      sessionId: "session-pending",
      tabId: "browser-tab-pending",
    });
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("dismisses a PiP float when its browser notification claims the tab", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const target = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-9",
      tabId: "browser-tab-3",
    });
    seedCanvasWithTile(target, "host-a");
    const selectionId = convertBrowserTabToPipAndGetSelectionId({
      hostId: "host-a",
      sessionId: "session-9",
      tabId: "browser-tab-3",
    });
    completePipConversion("epic-1", selectionId);
    expect(getPipSnapshot("epic-1").target).not.toBeNull();

    const { navigate } = navigateRecorder();
    routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(getPipSnapshot("epic-1").target).toBeNull();
  });

  it("dismisses the claimed float but lets another tab's pending conversion finish", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const target = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-9",
      tabId: "browser-tab-3",
    });
    seedCanvasWithTile(target, "host-a");
    completePipConversion(
      "epic-1",
      convertBrowserTabToPipAndGetSelectionId({
        hostId: "host-a",
        sessionId: "session-9",
        tabId: "browser-tab-3",
      }),
    );
    const onReady = vi.fn();
    convertBrowserTabToPip({
      epicId: "epic-1",
      hostId: "host-a",
      sessionId: "session-pending",
      tabId: "browser-tab-pending",
      origin: "manual",
      onReady,
      onError: vi.fn(),
    });
    const pending = getPipSnapshot("epic-1").pendingTarget;
    if (pending === null) throw new Error("expected pending conversion");

    const { navigate } = navigateRecorder();
    routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(getPipSnapshot("epic-1")).toMatchObject({
      target: null,
      pendingTarget: pending,
    });
    completePipConversion("epic-1", pending.selectionId);
    expect(getPipSnapshot("epic-1").target).toMatchObject({
      sessionId: "session-pending",
      tabId: "browser-tab-pending",
    });
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("still floats an ordinary browser open when PiP placement is selected", () => {
    useSettingsStore.getState().setTilePlacement({ browser: "pip" });
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-current",
      tabId: "browser-tab-current",
    });
    seedCanvasWithTile(bystander, "host-a");
    const browserTile = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-plain",
      tabId: "browser-tab-plain",
    });

    const target = openTileWithNavigation(
      tileIntent(browserTile, { tabId: "view-tab-1" }, "explicit", "direct_ui"),
      commitWithoutNavigation,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    expect(target).toBeNull();
    expect(getPipSnapshot("epic-1").pendingTarget).toMatchObject({
      hostId: "host-a",
      sessionId: "session-plain",
      tabId: "browser-tab-plain",
    });
    expect(activeTile("view-tab-1")?.id).toBe(bystander.id);
  });

  it("shows a missing target as the selected tile on a phone", () => {
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    seedCanvasWithTile(bystander, "host-a");
    expect(activeTile("view-tab-1")?.id).toBe(bystander.id);
    mobileViewportState.value = true;
    const { navigate, calls } = navigateRecorder();

    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(calls).toHaveLength(1);
    assertActiveBrowserTile(
      "view-tab-1",
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId["view-tab-1"];
    if (canvas === undefined) throw new Error("expected the task canvas");
    expect(selectMobileTile(canvas)?.ref.id).toBe(
      "browser-session:session-9:browser-tab-3",
    );
    expect(routed).toBe(true);
  });

  it("opens a task that has no header tab and activates the browser tile", () => {
    expect(activeHeaderEpicTabId()).toBeNull();
    const { navigate, calls } = navigateRecorder();

    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(calls).toHaveLength(1);
    const tabId = activeHeaderEpicTabId();
    expect(tabId).not.toBeNull();
    if (tabId === null) throw new Error("expected an active task header tab");
    const state = useEpicCanvasStore.getState();
    expect(state.tabsById[tabId]?.epicId).toBe("epic-1");
    assertActiveBrowserTile(
      tabId,
      "browser-session:session-9:browser-tab-3",
      "host-a",
    );
    expect(routed).toBe(true);
  });

  it("activates an already placed target behind another tile in its pane", () => {
    const tile = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-9",
      tabId: "browser-tab-3",
    });
    seedCanvasWithTile(tile, "host-a");
    const bystander = makeBrowserSessionTileRef({
      hostId: "host-a",
      sessionId: "session-other",
      tabId: "browser-tab-other",
    });
    useEpicCanvasStore.getState().openTileInTab("view-tab-1", bystander);
    useEpicCanvasStore
      .getState()
      .setActiveTileTab("view-tab-1", "pane-1", bystander.instanceId);
    const { navigate, calls } = navigateRecorder();
    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(calls).toHaveLength(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId["view-tab-1"];
    if (canvas === undefined) throw new Error("expected the task canvas");
    const activePane = collectPanes(canvas.root).find(
      (pane) => pane.id === canvas.activePaneId,
    );
    expect(activePane?.activeTabId).toBe(tile.instanceId);
    assertActiveBrowserTile("view-tab-1", tile.id, "host-a");
    expect(routed).toBe(true);
  });

  it("opens the target on the origin host when a same-id tile is bound elsewhere", () => {
    const tile = makeBrowserSessionTileRef({
      hostId: "host-b",
      sessionId: "session-9",
      tabId: "browser-tab-3",
    });
    seedCanvasWithTile(tile, "host-b");
    expect(activeTile("view-tab-1")?.hostId).toBe("host-b");
    const { navigate, calls } = navigateRecorder();

    // The session lives on host-a for life. A same-id host-b tile must not
    // consume the activation; the route must open a host-a tile instead.
    const routed = routeNotificationForHost(
      navigate,
      {
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      },
      1_000,
      { originHostId: "host-a", effectiveHostId: "host-a" },
    );

    expect(calls).toHaveLength(1);
    assertActiveBrowserTile("view-tab-1", tile.id, "host-a");
    expect(routed).toBe(true);
  });

  it("requires its origin host, like a prompt", () => {
    expect(
      notificationPayloadRequiresOriginHost({
        kind: "browserSession",
        epicId: "epic-1",
        sessionId: "session-9",
        tabId: "browser-tab-3",
        requestingChatId: undefined,
      }),
    ).toBe(true);
  });
});
