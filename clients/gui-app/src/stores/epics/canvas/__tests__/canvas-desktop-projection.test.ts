import "../../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { preparePendingBrowserTile } from "@/lib/browser-view/tiles/pending-browser-tab";
import {
  fakePrepareOpenTab,
  independentScope,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import {
  buildDesktopProjectionPatch,
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import {
  parseCanvasByTabId,
  parseEpicCanvasState,
} from "@/stores/epics/canvas/migrate-canvas";
import {
  __resetRetiredChatTileInstancesForTests,
  applyEpicCanvasDesktopProjection,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";

const TAB_ID = "view-tab-1";
const EPIC_ID = "epic-1";

function seedCanvasTab(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: {
      [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" },
    },
    openTabOrder: [TAB_ID],
  });
}

function deferredOpenTab(): {
  readonly openTab: BrowserSessionsState["openTab"];
  readonly resolve: (opened: { sessionId: string; tabId: string }) => void;
} {
  let resolve:
    | ((opened: {
        sessionId: string;
        tabId: string;
        handoffToken: null;
      }) => void)
    | null = null;
  const promise = new Promise<{
    readonly sessionId: string;
    readonly tabId: string;
    readonly handoffToken: null;
  }>((res) => {
    resolve = res;
  });
  return {
    openTab: () => promise,
    resolve: (opened) => resolve?.({ ...opened, handoffToken: null }),
  };
}

const NEVER_RESOLVES: BrowserSessionsState["openTab"] = () =>
  new Promise(() => undefined);

function sessionsValue(
  openTab: BrowserSessionsState["openTab"],
): BrowserSessionsState {
  return {
    hostId: "host-1",
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab,
    prepareOpenTab: fakePrepareOpenTab({
      hostId: () => "host-1",
      scope: independentScope(),
      openTab,
    }),
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.reject(new Error("not used")),
    moveTab: () => Promise.reject(new Error("not used")),
  };
}

function isJsonRecord(
  value: DesktopJsonValue,
): value is { readonly [key: string]: DesktopJsonValue } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The real echo desktop would send back, off the live store. */
function echoSnapshot(): DesktopPerWindowSnapshot {
  const state = useEpicCanvasStore.getState();
  const epicTabs = projectTabsForDesktop(state);
  const canvasByTabId = projectCanvasByTabIdForDesktop(state);
  if (epicTabs === undefined || canvasByTabId === undefined) {
    throw new Error("expected concrete desktop projection fields");
  }
  return {
    epicTabs,
    activeTabId: state.activeTabId,
    canvasByTabId,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

function rawCanvasFor(snapshot: DesktopPerWindowSnapshot): {
  readonly [key: string]: DesktopJsonValue;
} {
  const raw = snapshot.canvasByTabId[TAB_ID];
  if (!isJsonRecord(raw)) {
    throw new Error("expected a serialized canvas for the tab");
  }
  return raw;
}

describe("buildDesktopProjectionPatch", () => {
  beforeEach(() => {
    seedCanvasTab();
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("retains a live pending browser tile across its own echo (raw slot null, current serialize behavior)", () => {
    const { node, request } = preparePendingBrowserTile(
      sessionsValue(NEVER_RESOLVES),
      "about:blank",
    );
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, node);

    const echo = echoSnapshot();
    const rawCanvas = rawCanvasFor(echo);
    const rawRoot = rawCanvas.root;
    if (!isJsonRecord(rawRoot)) {
      throw new Error("expected a serialized pane");
    }
    expect(rawRoot.tabInstanceIds).toContain(node.instanceId);
    const rawTiles = rawCanvas.tilesByInstanceId;
    expect(isJsonRecord(rawTiles) ? rawTiles[node.instanceId] : undefined).toBe(
      null,
    );

    const before = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    const patch = buildDesktopProjectionPatch(
      useEpicCanvasStore.getState(),
      echo,
    );
    const patchedCanvas = patch.canvasByTabId?.[TAB_ID];

    // Same reference as `before`: the overlay makes the re-parsed canvas
    // structurally equal to the live one, so identity reuse keeps it.
    expect(patchedCanvas).toBe(before);
    const patchedTile = patchedCanvas?.tilesByInstanceId[node.instanceId];
    expect(
      patchedTile?.type === "browser-session"
        ? patchedTile.pending?.requestId
        : undefined,
    ).toBe(request.requestId);
  });

  it("control: parsing the raw echo alone (no live state) still drops the pending tile and its slot", () => {
    const { node } = preparePendingBrowserTile(
      sessionsValue(NEVER_RESOLVES),
      "about:blank",
    );
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, node);

    const parsed = parseCanvasByTabId(echoSnapshot().canvasByTabId);

    expect(parsed[TAB_ID]?.tilesByInstanceId[node.instanceId]).toBeUndefined();
    const parsedPane = parsed[TAB_ID]?.root;
    expect(
      parsedPane?.kind === "pane"
        ? parsedPane.tabInstanceIds.includes(node.instanceId)
        : false,
    ).toBe(false);
  });

  it("control: an explicit removal (echo's pane no longer lists the instance) still removes the tile", () => {
    const { node } = preparePendingBrowserTile(
      sessionsValue(NEVER_RESOLVES),
      "about:blank",
    );
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, node);

    const echo = echoSnapshot();
    const rawCanvas = rawCanvasFor(echo);
    const rawRoot = rawCanvas.root;
    if (!isJsonRecord(rawRoot)) {
      throw new Error("expected a serialized pane");
    }
    // Desktop genuinely closed the only tile in this pane.
    const closedEcho: DesktopPerWindowSnapshot = {
      ...echo,
      canvasByTabId: {
        ...echo.canvasByTabId,
        [TAB_ID]: { ...rawCanvas, root: { ...rawRoot, tabInstanceIds: [] } },
      },
    };

    const patch = buildDesktopProjectionPatch(
      useEpicCanvasStore.getState(),
      closedEcho,
    );

    expect(
      patch.canvasByTabId?.[TAB_ID]?.tilesByInstanceId[node.instanceId],
    ).toBeUndefined();
  });

  it("keeps the pending tile in its own pane through a split-pane round trip while a real edit to its resolved sibling still applies", () => {
    const { node, request } = preparePendingBrowserTile(
      sessionsValue(NEVER_RESOLVES),
      "about:blank",
    );
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, node);
    const pendingPaneId =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root?.id;
    if (pendingPaneId === undefined) throw new Error("expected a seeded pane");

    const sibling = makeBrowserSessionTileRef({
      hostId: "host-1",
      sessionId: "sess-sibling",
      tabId: "tab-sibling",
    });
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(TAB_ID, pendingPaneId, "right", sibling);

    const echo = echoSnapshot();
    const rawCanvas = rawCanvasFor(echo);
    const rawTiles = rawCanvas.tilesByInstanceId;
    if (!isJsonRecord(rawTiles)) throw new Error("expected serialized tiles");
    const rawSibling = rawTiles[sibling.instanceId];
    if (!isJsonRecord(rawSibling))
      throw new Error("expected serialized sibling");
    const editedEcho: DesktopPerWindowSnapshot = {
      ...echo,
      canvasByTabId: {
        ...echo.canvasByTabId,
        [TAB_ID]: {
          ...rawCanvas,
          tilesByInstanceId: {
            ...rawTiles,
            [sibling.instanceId]: { ...rawSibling, viewportPreset: "mobile" },
          },
        },
      },
    };

    const patch = buildDesktopProjectionPatch(
      useEpicCanvasStore.getState(),
      editedEcho,
    );
    const patchedCanvas = patch.canvasByTabId?.[TAB_ID];

    const patchedPending = patchedCanvas?.tilesByInstanceId[node.instanceId];
    expect(
      patchedPending?.type === "browser-session"
        ? patchedPending.pending?.requestId
        : undefined,
    ).toBe(request.requestId);
    const pendingPaneAfter =
      patchedCanvas === undefined
        ? null
        : collectPanes(patchedCanvas.root).find((pane) =>
            pane.tabInstanceIds.includes(node.instanceId),
          )?.id;
    expect(pendingPaneAfter).toBe(pendingPaneId);

    const patchedSibling = patchedCanvas?.tilesByInstanceId[sibling.instanceId];
    expect(
      patchedSibling?.type === "browser-session"
        ? patchedSibling.viewportPreset
        : undefined,
    ).toBe("mobile");
  });

  it("keeps a rebound tile when an older still-pending echo (raw slot null) arrives after the rebind", async () => {
    const deferred = deferredOpenTab();
    const { node, request } = preparePendingBrowserTile(
      sessionsValue(deferred.openTab),
      "about:blank",
    );
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, node);

    // The stale echo, captured while still pending (raw slot null).
    const staleEcho = echoSnapshot();

    deferred.resolve({ sessionId: "sess-1", tabId: "tab-1" });
    await request.send();

    const patch = buildDesktopProjectionPatch(
      useEpicCanvasStore.getState(),
      staleEcho,
    );

    // `parsePersistedTiles` only overlays a null raw value when the LOCAL
    // tile is still pending - by now it is resolved, so the stale echo's
    // null must not drop or revert it.
    expect(
      patch.canvasByTabId?.[TAB_ID]?.tilesByInstanceId[node.instanceId],
    ).toMatchObject({ sessionId: "sess-1", tabId: "tab-1" });
  });
});

describe("projecting a task that is permanently removed while its header is closed", () => {
  it("sends a null canvas to desktop when a task is deleted after its header closed", async () => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const writes: DesktopPerWindowStatePatch[] = [];
    const bridge = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        writes.push(patch);
        return Promise.resolve({ revision: 1 });
      },
    });
    setEpicCanvasDesktopProjectionBridge(bridge);
    try {
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTabWithId(TAB_ID, EPIC_ID, "Epic 1");
      useEpicCanvasStore.getState().closeTab(tabId);
      const closed = useEpicCanvasStore.getState();
      // The closed header keeps its tab record and canvas but is off the strip.
      expect(closed.openTabOrder).not.toContain(tabId);
      expect(closed.canvasByTabId[tabId]).toBeDefined();
      // Everything written so far reached the desktop; only the removal is new.
      await bridge.flush();
      writes.length = 0;

      useEpicCanvasStore.getState().closeTabsForEpics([EPIC_ID]);
      const removed = useEpicCanvasStore.getState();
      expect(removed.canvasByTabId[tabId]).toBeUndefined();

      await bridge.flush();
      expect(writes.map((patch) => patch.canvasByTabId)).toEqual([
        { [tabId]: null },
      ]);
    } finally {
      setEpicCanvasDesktopProjectionBridge(null);
      bridge.dispose();
    }
  });
});

describe("a metadata-only write queued before a clean incoming snapshot is applied", () => {
  const TILE_A = makeOpenableNodeRef({
    id: "spec-a",
    instanceId: "inst-a",
    type: "spec",
    name: "A",
    hostId: "host-1",
  });
  const TILE_X = makeOpenableNodeRef({
    id: "spec-x",
    instanceId: "inst-x",
    type: "spec",
    name: "X",
    hostId: "host-1",
  });

  function seedTab(tiles: ReadonlyArray<typeof TILE_A>): void {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, EPIC_ID, "Epic 1");
    for (const tile of tiles) {
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, tile);
    }
  }

  function tileIds(): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
        {},
    ).sort();
  }

  it("writes the already-queued rename with the canvas it held, never reprojecting the applied snapshot", async () => {
    // The desktop's clean layout [A, X], built by real actions.
    seedTab([TILE_A, TILE_X]);
    const incoming = echoSnapshot();
    // The renderer holds [A], with nothing queued.
    seedTab([TILE_A]);
    const writes: DesktopPerWindowStatePatch[] = [];
    const bridge = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        writes.push(patch);
        return Promise.resolve({ revision: 1 });
      },
    });
    setEpicCanvasDesktopProjectionBridge(bridge);
    try {
      // A metadata-only rename: it queues, and nothing is flushed yet.
      useEpicCanvasStore.getState().renameTab(TAB_ID, "Renamed");
      expect(writes).toEqual([]);

      // The clean snapshot is applied silently before the queued patch is sent.
      applyEpicCanvasDesktopProjection(incoming);
      expect(tileIds()).toEqual(["inst-a", "inst-x"]);
      expect(writes).toEqual([]);

      await bridge.flush();

      // The first write the desktop receives is the rename's own: the header
      // renamed, and the canvas as it was when the rename was queued.
      expect(writes).toHaveLength(1);
      const [first] = writes;
      expect(first.epicTabs?.map((tab) => tab.name)).toEqual(["Renamed"]);
      const written = parseEpicCanvasState(first.canvasByTabId?.[TAB_ID]);
      expect(Object.keys(written?.tilesByInstanceId ?? {})).toEqual(["inst-a"]);
      // The applied snapshot stays what the renderer shows.
      expect(tileIds()).toEqual(["inst-a", "inst-x"]);
    } finally {
      setEpicCanvasDesktopProjectionBridge(null);
      bridge.dispose();
    }
  });
});

describe("an incoming layout that still holds a chat tile retired by an exact own delete", () => {
  const CHAT = {
    ...makeOpenableNodeRef({
      id: "chat-restored",
      instanceId: "inst-restored-chat",
      type: "chat",
      name: "Restored chat",
      hostId: "host-1",
    }),
    ownerUserId: "owner-1",
  };

  afterEach(() => {
    __resetRetiredChatTileInstancesForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  function tileIds(): string[] {
    return Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
        {},
    );
  }

  it("does not publish the tile again from a newer desktop snapshot, before any address open was filed", () => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, CHAT);
    const incoming = echoSnapshot();
    useEpicCanvasStore
      .getState()
      .retireChatTileInstances(EPIC_ID, new Set([CHAT.instanceId]));
    expect(tileIds()).toEqual([]);

    applyEpicCanvasDesktopProjection(incoming);

    expect(tileIds()).toEqual([]);
  });
});
