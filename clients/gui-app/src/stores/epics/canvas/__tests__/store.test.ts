import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { paneTabRefs, setActiveTab } from "@/stores/epics/canvas/actions";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  collectPanes,
  findPaneById,
  replacePane,
} from "@/stores/epics/canvas/tile-tree";
import {
  serializeCanvasByTabId,
  serializeEpicCanvasState,
} from "@/stores/epics/canvas/migrate-canvas";
import {
  applyEpicCanvasDesktopProjection,
  makeSelectActiveEpicArtifactId,
  makeSelectIsActiveEpicArtifact,
  makeSelectIsActivePane,
  makeSelectIsActiveTile,
  makeSelectTabActivation,
  prepareGuardedEpicTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import * as chatTabViewportHandoff from "@/stores/chats/chat-tab-viewport-handoff";
import {
  evictChatTabState,
  evictChatTabStateForChat,
  peekSavedChatTabState,
  restoreChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import type { ChatTabPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { appLogger } from "@/lib/logger";
import { isBlankTileRef } from "@/stores/epics/canvas/types";
import {
  acceptEpicTerminalDurableCreate,
  peekEpicTerminalDurableCreate,
  resetEpicTerminalDurableCreatesForTests,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import {
  hasTerminalPendingCreate,
  terminalPendingCreateMarker,
} from "@/lib/terminals/pending-create-identity";
import { epicCanvasKey } from "@/lib/persist";
import { makePrDetailTile } from "@/lib/pr/pr-detail-tile";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  EpicViewTab,
  TilePane,
} from "@/stores/epics/canvas/types";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import {
  getCurrentNestedFocusTarget,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";
import {
  CHAT_A,
  SPEC_A,
  SPEC_B,
  SPEC_C,
  TEST_HOST_ID,
  expectCanvasInvariants,
} from "./canvas-test-fixtures";

/** The analytics source the `*FromSource` openers carry; irrelevant here. */
const SOURCE = "direct_ui" as const;

// Resolve a pane's tab payloads in strip order via tilesByInstanceId.
function tabRefsOfPane(
  canvas: EpicCanvasState,
  pane: TilePane,
): ReadonlyArray<EpicCanvasTileRef> {
  return paneTabRefs(canvas, pane);
}

// Content ids of every tab across all panes of a canvas, in pane+strip order.
function allTabIds(canvas: EpicCanvasState): ReadonlyArray<string> {
  return collectPanes(canvas.root).flatMap((pane) =>
    tabRefsOfPane(canvas, pane).map((ref) => ref.id),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  vi.restoreAllMocks();
  useEpicCanvasStore.getState().clearAllTitleGenerationPending();
  resetEpicTerminalDurableCreatesForTests();
});

function hasPendingTerminal(hostId: string, terminalId: string): boolean {
  return hasTerminalPendingCreate(
    useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
    hostId,
    terminalId,
  );
}

function requireTab(tabId: string): EpicViewTab {
  const tab = useEpicCanvasStore.getState().tabsById[tabId];
  if (tab === undefined) throw new Error(`Expected tab ${tabId}`);
  return tab;
}

function requireCanvas(tabId: string): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected canvas for ${tabId}`);
  return canvas;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requirePane(canvas: EpicCanvasState, paneId: string): TilePane {
  const pane = findPaneById(canvas.root, paneId);
  if (pane === null) throw new Error(`Expected pane ${paneId}`);
  return pane;
}

function requireNestedFocusTarget(tabId: string): NestedFocusTarget {
  const target = getCurrentNestedFocusTarget(requireCanvas(tabId));
  if (target === null) throw new Error(`Expected focus target for ${tabId}`);
  return target;
}

function requirePersistedCanvasByTabId(): Readonly<Record<string, unknown>> {
  const raw = window.localStorage.getItem(epicCanvasKey(null));
  if (raw === null) throw new Error("expected persisted canvas state");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error("expected persisted record");
  const state = parsed.state;
  if (!isRecord(state)) throw new Error("expected persisted state record");
  const canvasByTabId = state.canvasByTabId;
  if (!isRecord(canvasByTabId)) {
    throw new Error("expected persisted canvasByTabId record");
  }
  return canvasByTabId;
}

function canvasWithPaneActivationHistory(
  canvas: EpicCanvasState,
  paneId: string,
  activationHistory: ReadonlyArray<string>,
): EpicCanvasState {
  if (canvas.root === null) throw new Error("expected canvas root");
  requirePane(canvas, paneId);
  return {
    ...canvas,
    root: replacePane(canvas.root, paneId, (pane) => ({
      ...pane,
      activationHistory,
    })),
  };
}

describe("epic canvas store header tabs", () => {
  it("uses the user-facing task placeholder for a new untitled tab", () => {
    const created = useEpicCanvasStore.getState().createEpicFromPrompt("   ");

    expect(created.name).toBe("Untitled task");
    expect(requireTab(created.tabId).name).toBe("Untitled task");
  });

  it("sanitizes removed Workspaces tile refs from local persisted state", async () => {
    window.localStorage.setItem(
      epicCanvasKey(null),
      JSON.stringify({
        state: {
          tabsById: {
            "tab-legacy": {
              tabId: "tab-legacy",
              epicId: "epic-legacy",
              name: "Legacy Epic",
              canvas: {
                root: {
                  kind: "group",
                  id: "group-legacy",
                  tabs: [
                    {
                      id: "workspaces",
                      type: "workspaces",
                      name: "Workspaces",
                    },
                  ],
                  activeTabId: "workspaces",
                  previewTabId: null,
                },
                activeGroupId: "group-legacy",
              },
              lastSeenAt: 1,
            },
          },
          openTabOrder: ["missing", "tab-legacy", "tab-legacy"],
          activeTabId: "missing",
          mostRecentTabIdByEpicId: {
            "epic-legacy": "tab-legacy",
            "epic-missing": "missing",
          },
          artifactTreeByEpicId: {
            "epic-legacy": [
              {
                id: "workspaces",
                parentId: null,
                name: "Workspaces",
                type: "workspaces",
                hostId: TEST_HOST_ID,
              },
              {
                id: SPEC_A.id,
                parentId: null,
                name: SPEC_A.name,
                type: SPEC_A.type,
                hostId: SPEC_A.hostId,
              },
            ],
          },
        },
        version: 1,
      }),
    );

    await useEpicCanvasStore.persist.rehydrate();

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual(["tab-legacy"]);
    expect(state.activeTabId).toBe("tab-legacy");
    expect(state.mostRecentTabIdByEpicId).toEqual({
      "epic-legacy": "tab-legacy",
    });
    expect(requireCanvas("tab-legacy")).toEqual(createEmptyCanvas());
    expect(state.artifactTreeByEpicId["epic-legacy"]).toEqual([
      {
        id: SPEC_A.id,
        parentId: null,
        name: SPEC_A.name,
        type: SPEC_A.type,
        hostId: SPEC_A.hostId,
      },
    ]);
  });

  it("re-roots a child whose parent node is dropped during local persisted sanitize", async () => {
    window.localStorage.setItem(
      epicCanvasKey(null),
      JSON.stringify({
        state: {
          tabsById: {},
          openTabOrder: [],
          activeTabId: null,
          mostRecentTabIdByEpicId: {},
          artifactTreeByEpicId: {
            "epic-orphan": [
              {
                // Removed kind → dropped by the sanitizer.
                id: "workspaces",
                parentId: null,
                name: "Workspaces",
                type: "workspaces",
                hostId: TEST_HOST_ID,
              },
              {
                // Points at the dropped parent above.
                id: SPEC_A.id,
                parentId: "workspaces",
                name: SPEC_A.name,
                type: SPEC_A.type,
                hostId: SPEC_A.hostId,
              },
            ],
          },
        },
        version: 1,
      }),
    );

    await useEpicCanvasStore.persist.rehydrate();

    // The invalid parent is dropped and its surviving child is re-rooted
    // (parentId null) rather than left with a dangling parentId.
    expect(
      useEpicCanvasStore.getState().artifactTreeByEpicId["epic-orphan"],
    ).toEqual([
      {
        id: SPEC_A.id,
        parentId: null,
        name: SPEC_A.name,
        type: SPEC_A.type,
        hostId: SPEC_A.hostId,
      },
    ]);
  });

  it("does not reopen persisted tabs that are absent from openTabOrder", async () => {
    window.localStorage.setItem(
      epicCanvasKey(null),
      JSON.stringify({
        state: {
          tabsById: {
            "tab-hidden": {
              tabId: "tab-hidden",
              epicId: "epic-hidden",
              name: "Hidden Epic",
              canvas: {
                root: null,
                activeGroupId: null,
              },
              lastSeenAt: 1,
            },
          },
          openTabOrder: [],
          activeTabId: null,
          mostRecentTabIdByEpicId: {
            "epic-hidden": "tab-hidden",
          },
          artifactTreeByEpicId: {
            "epic-hidden": [],
          },
        },
        version: 1,
      }),
    );

    await useEpicCanvasStore.persist.rehydrate();

    const state = useEpicCanvasStore.getState();
    expect(state.tabsById["tab-hidden"]?.epicId).toBe("epic-hidden");
    expect(state.openTabOrder).toEqual([]);
    expect(state.resolveTabIdForEpic("epic-hidden")).toBe("tab-hidden");
  });

  it("keeps legacy persisted tabs regardless of a now-removed lastSeenAt", async () => {
    // `lastSeenAt` was removed (write-only dead weight). Legacy persisted data
    // may omit it or carry a stale/invalid value; tabs are kept on the strength
    // of tabId/epicId/name alone. Each tab still gets an (empty) canvas in the
    // top-level `canvasByTabId` map.
    window.localStorage.setItem(
      epicCanvasKey(null),
      JSON.stringify({
        state: {
          tabsById: {
            "tab-missing": {
              tabId: "tab-missing",
              epicId: "epic-missing",
              name: "Missing Timestamp",
            },
            "tab-invalid": {
              tabId: "tab-invalid",
              epicId: "epic-invalid",
              name: "Invalid Timestamp",
              lastSeenAt: -1,
            },
          },
          openTabOrder: ["tab-missing", "tab-invalid"],
          activeTabId: "tab-missing",
          mostRecentTabIdByEpicId: {
            "epic-missing": "tab-missing",
            "epic-invalid": "tab-invalid",
          },
          artifactTreeByEpicId: {
            "epic-missing": [],
            "epic-invalid": [],
          },
        },
        version: 1,
      }),
    );

    await useEpicCanvasStore.persist.rehydrate();

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual(["tab-missing", "tab-invalid"]);
    expect(state.activeTabId).toBe("tab-missing");
    expect(state.tabsById["tab-missing"]).toEqual({
      tabId: "tab-missing",
      epicId: "epic-missing",
      name: "Missing Timestamp",
    });
    expect(state.tabsById["tab-missing"]).not.toHaveProperty("lastSeenAt");
    expect(state.canvasByTabId["tab-invalid"]).toEqual(createEmptyCanvas());
  });

  it("persists pane activation history through canvasByTabId local storage", async () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-history", "History");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);

    const before = requireCanvas(tabId);
    const paneId = before.activePaneId;
    if (paneId === null) throw new Error("expected active pane");
    expect(requirePane(before, paneId).activationHistory).toEqual([
      SPEC_B.instanceId,
      SPEC_A.instanceId,
    ]);

    const serialized = serializeCanvasByTabId({ [tabId]: before });
    const persistedCanvasByTabId = requirePersistedCanvasByTabId();
    expect(persistedCanvasByTabId[tabId]).toEqual(serialized[tabId]);

    const raw = window.localStorage.getItem(epicCanvasKey(null));
    if (raw === null) throw new Error("expected persisted canvas state");
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    window.localStorage.setItem(epicCanvasKey(null), raw);

    await useEpicCanvasStore.persist.rehydrate();

    const after = requireCanvas(tabId);
    expect(requirePane(after, paneId).activationHistory).toEqual([
      SPEC_B.instanceId,
      SPEC_A.instanceId,
    ]);
  });

  it("does not persist title generation pending state", () => {
    const store = useEpicCanvasStore.getState();
    store.openEpicTab("epic-title", "Initial title");
    store.markEpicTitlePending("epic-title", "Initial title");
    store.markChatTitlePending("chat-title", "Initial title");

    const raw = window.localStorage.getItem(epicCanvasKey(null));
    if (raw === null) throw new Error("expected persisted canvas state");
    const persisted = JSON.parse(raw) as {
      readonly state: Record<string, unknown>;
    };

    expect(persisted.state).not.toHaveProperty("pendingEpicTitles");
    expect(persisted.state).not.toHaveProperty("pendingChatTitles");
  });

  it("opens an epic in a background tab without changing the active tab", () => {
    const store = useEpicCanvasStore.getState();
    const activeTabId = store.openEpicTab("epic-active", "Active");
    expect(useEpicCanvasStore.getState().activeTabId).toBe(activeTabId);

    const backgroundTabId = store.openEpicTabInBackground(
      "epic-background",
      "Background",
    );

    const state = useEpicCanvasStore.getState();
    expect(state.activeTabId).toBe(activeTabId);
    expect(state.openTabOrder).toContain(backgroundTabId);
    expect(state.tabsById[backgroundTabId]?.epicId).toBe("epic-background");
  });

  it("reuses the existing tab when opening an already-open epic in background", () => {
    const store = useEpicCanvasStore.getState();
    const existingTabId = store.openEpicTab("epic-reuse", "Reuse");
    const otherTabId = store.openEpicTab("epic-other", "Other");
    expect(useEpicCanvasStore.getState().activeTabId).toBe(otherTabId);

    const resolved = store.openEpicTabInBackground("epic-reuse", "Reuse");

    const state = useEpicCanvasStore.getState();
    expect(resolved).toBe(existingTabId);
    expect(state.activeTabId).toBe(otherTabId);
    expect(
      state.openTabOrder.filter(
        (id) => state.tabsById[id]?.epicId === "epic-reuse",
      ),
    ).toEqual([existingTabId]);
  });

  it("hides a closed tab while preserving its canvas for reopen", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-restore", "Restore Me");
    store.openTileInTab(tabId, SPEC_A);

    const beforeCloseCanvas = requireCanvas(tabId);
    const beforeCloseTab = requireTab(tabId);
    store.closeTab(tabId);

    let state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.canvasByTabId[tabId]).toBe(beforeCloseCanvas);
    // Hiding preserves the tab record BY IDENTITY (closing no longer bumps a
    // lastSeenAt), so header-strip / command-palette consumers that read tab
    // metadata don't re-render on close.
    expect(state.tabsById[tabId]).toBe(beforeCloseTab);
    expect(state.mostRecentTabIdByEpicId["epic-restore"]).toBe(tabId);

    const restoredTabId = useEpicCanvasStore
      .getState()
      .resolveTargetTabForEpic("epic-restore", "Ignored");

    state = useEpicCanvasStore.getState();
    expect(restoredTabId).toBe(tabId);
    expect(state.openTabOrder).toEqual([tabId]);
    expect(state.activeTabId).toBe(tabId);
    expect(state.canvasByTabId[tabId]).toBe(beforeCloseCanvas);
    // Re-activation also leaves the tab record identity intact.
    expect(state.tabsById[tabId]).toBe(beforeCloseTab);
  });

  it("openEpicTabWithId reveals a preserved-but-closed record instead of no-op", () => {
    // The id handed to this action is routinely a PRESERVED one (callers resolve
    // it via `resolveTabIdForEpic`, which reads `mostRecentTabIdByEpicId` -
    // a pointer `closeTab` sets). "Already have the record" must therefore not
    // be read as "already open": the caller's postcondition is an open tab, and
    // strip reconciliation drops any layout ref `openTabOrder` does not back.
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-preserved", "Preserved");
    store.openTileInTab(tabId, SPEC_A);
    const beforeCloseCanvas = requireCanvas(tabId);
    store.closeTab(tabId);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);

    const reopenedTabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId(tabId, "epic-preserved", "Ignored");

    const state = useEpicCanvasStore.getState();
    expect(reopenedTabId).toBe(tabId);
    expect(state.openTabOrder).toEqual([tabId]);
    expect(state.activeTabId).toBe(tabId);
    // Revealing must not resurrect the tab as a blank one: the preserved canvas
    // and the stored name both survive, so the caller's `name` is ignored.
    expect(state.canvasByTabId[tabId]).toBe(beforeCloseCanvas);
    expect(state.tabsById[tabId]?.name).toBe("Preserved");
  });

  it("keeps hidden tabs when desktop projection refreshes the visible strip", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-hidden", "Hidden Epic");
    store.openTileInTab(tabId, SPEC_A);
    const preservedCanvas = requireCanvas(tabId);
    store.closeTab(tabId);

    const snapshot: DesktopPerWindowSnapshot = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    };

    applyEpicCanvasDesktopProjection(snapshot);

    let state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.canvasByTabId[tabId]).toBe(preservedCanvas);
    expect(state.mostRecentTabIdByEpicId["epic-hidden"]).toBe(tabId);

    const restoredTabId = state.resolveTargetTabForEpic(
      "epic-hidden",
      "Ignored",
    );

    state = useEpicCanvasStore.getState();
    expect(restoredTabId).toBe(tabId);
    expect(state.openTabOrder).toEqual([tabId]);
    expect(state.activeTabId).toBe(tabId);
    expect(state.canvasByTabId[tabId]).toBe(preservedCanvas);
  });

  it("preserves tab-record identity across a metadata-unchanged projection", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic One");
    const before = requireTab(tabId);

    // The desktop sync echoes our own state back: a projection carrying the same
    // tab metadata must reuse the existing record (so header / palette / route
    // consumers don't re-render), while a changed name must mint a new one.
    const echo: DesktopPerWindowSnapshot = {
      epicTabs: [{ id: tabId, epicId: "epic-1", name: "Epic One" }],
      activeTabId: tabId,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    };
    applyEpicCanvasDesktopProjection(echo);
    expect(useEpicCanvasStore.getState().tabsById[tabId]).toBe(before);

    applyEpicCanvasDesktopProjection({
      ...echo,
      epicTabs: [{ id: tabId, epicId: "epic-1", name: "Renamed" }],
    });
    const after = requireTab(tabId);
    expect(after).not.toBe(before);
    expect(after.name).toBe("Renamed");
  });

  it("preserves canvas identity across a canvas-unchanged projection echo", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic One");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const before = requireCanvas(tabId);

    // The desktop sync echoes our own write back as a freshly-parsed canvas.
    // A structurally-equal echo must reuse the existing state reference so
    // pane views never re-render for it; a real change must mint a new one.
    const echo: DesktopPerWindowSnapshot = {
      epicTabs: [{ id: tabId, epicId: "epic-1", name: "Epic One" }],
      activeTabId: tabId,
      canvasByTabId: { [tabId]: serializeEpicCanvasState(before) },
      landingDrafts: [],
      activeLandingDraftId: null,
    };
    applyEpicCanvasDesktopProjection(echo);
    expect(requireCanvas(tabId)).toBe(before);

    const rootPaneId = before.activePaneId;
    if (rootPaneId === null) throw new Error("expected active pane");
    const changed = setActiveTab(before, rootPaneId, SPEC_A.instanceId);
    expect(changed).not.toBe(before);
    applyEpicCanvasDesktopProjection({
      ...echo,
      canvasByTabId: { [tabId]: serializeEpicCanvasState(changed) },
    });
    const after = requireCanvas(tabId);
    expect(after).not.toBe(before);
    const pane = findPaneById(after.root, rootPaneId);
    expect(pane?.activeTabId).toBe(SPEC_A.instanceId);
  });

  it("preserves same-history projection echoes and applies history-only changes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-history", "Epic History");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);

    const before = requireCanvas(tabId);
    const paneId = before.activePaneId;
    if (paneId === null) throw new Error("expected active pane");
    const pane = requirePane(before, paneId);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(pane.activationHistory).toEqual([
      SPEC_B.instanceId,
      SPEC_A.instanceId,
    ]);

    const echo: DesktopPerWindowSnapshot = {
      epicTabs: [{ id: tabId, epicId: "epic-history", name: "Epic History" }],
      activeTabId: tabId,
      canvasByTabId: { [tabId]: serializeEpicCanvasState(before) },
      landingDrafts: [],
      activeLandingDraftId: null,
    };
    applyEpicCanvasDesktopProjection(echo);
    expect(requireCanvas(tabId)).toBe(before);

    const changed = canvasWithPaneActivationHistory(before, paneId, [
      SPEC_B.instanceId,
    ]);
    applyEpicCanvasDesktopProjection({
      ...echo,
      canvasByTabId: { [tabId]: serializeEpicCanvasState(changed) },
    });

    const after = requireCanvas(tabId);
    expect(after).not.toBe(before);
    const afterPane = requirePane(after, paneId);
    expect(afterPane.activeTabId).toBe(SPEC_B.instanceId);
    expect(afterPane.activationHistory).toEqual([SPEC_B.instanceId]);
  });

  it("applies nested route focus without opening a new canvas tile", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-route-focus", "Epic Route Focus");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);

    const before = requireCanvas(tabId);
    const paneId = before.activePaneId;
    if (paneId === null) throw new Error("expected active pane");
    expect(requirePane(before, paneId).activeTabId).toBe(SPEC_B.instanceId);
    expect(allTabIds(before)).toEqual([SPEC_A.id, SPEC_B.id]);

    store.applyNestedRouteFocus(tabId, {
      paneId,
      tileInstanceId: SPEC_A.instanceId,
    });

    const after = requireCanvas(tabId);
    expect(requirePane(after, paneId).activeTabId).toBe(SPEC_A.instanceId);
    expect(after.activePaneId).toBe(paneId);
    expect(allTabIds(after)).toEqual([SPEC_A.id, SPEC_B.id]);
  });

  it("prepares exact targets for selecting tabs and focusing panes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-prepare-select", "Prepare Select");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const sourcePaneId = requireCanvas(tabId).activePaneId;
    if (sourcePaneId === null) throw new Error("expected source pane");

    expect(
      store.prepareSetActiveTileTabFocusTarget(
        tabId,
        sourcePaneId,
        SPEC_A.instanceId,
      ),
    ).toEqual({ paneId: sourcePaneId, tileInstanceId: SPEC_A.instanceId });
    expect(
      store.prepareSetActiveTileTabFocusTarget(
        tabId,
        sourcePaneId,
        SPEC_A.instanceId,
      ),
    ).toEqual({ paneId: sourcePaneId, tileInstanceId: SPEC_A.instanceId });

    const emptyTarget = store.prepareSplitPaneEmptyFocusTarget(
      tabId,
      sourcePaneId,
      "horizontal",
    );
    if (emptyTarget === null) throw new Error("expected empty pane target");
    expect(emptyTarget.tileInstanceId).toBeUndefined();
    expect(
      store.prepareSetActiveTilePaneFocusTarget(tabId, sourcePaneId),
    ).toEqual({ paneId: sourcePaneId, tileInstanceId: SPEC_A.instanceId });
    expect(
      store.prepareSetActiveTilePaneFocusTarget(tabId, emptyTarget.paneId),
    ).toEqual(emptyTarget);
  });

  it("prepares open targets for dedup, preview promotion, blank reuse, and fill-in-place", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-prepare-open", "Prepare Open");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    expect(store.prepareOpenTileInTabFocusTarget(tabId, SPEC_A)).toEqual({
      paneId,
      tileInstanceId: SPEC_A.instanceId,
    });

    const previewTabId = store.openEpicTab(
      "epic-prepare-preview",
      "Prepare Preview",
    );
    // Same CONTENT id as `SPEC_A`, opened into a different epic tab - per the
    // instanceId-per-tab contract (`EpicArtifactRef`'s doc comment), that
    // gets its OWN instanceId. Reusing `SPEC_A`'s instanceId across two
    // unrelated tabs would violate the canvas-wide immutable identity tuple
    // (same instanceId, different epicId).
    const specAInPreviewTab: EpicCanvasTileRef = {
      ...SPEC_A,
      instanceId: "inst-a-preview",
    };
    store.openTilePreviewInTab(previewTabId, specAInPreviewTab);
    const previewPaneId = requireCanvas(previewTabId).activePaneId;
    if (previewPaneId === null) throw new Error("expected preview pane");
    expect(
      requirePane(requireCanvas(previewTabId), previewPaneId).previewTabId,
    ).toBe(specAInPreviewTab.instanceId);
    expect(
      store.prepareOpenTileInTabFocusTarget(previewTabId, specAInPreviewTab),
    ).toEqual({
      paneId: previewPaneId,
      tileInstanceId: specAInPreviewTab.instanceId,
    });
    expect(
      requirePane(requireCanvas(previewTabId), previewPaneId).previewTabId,
    ).toBeNull();

    const firstBlankTarget = store.prepareOpenBlankTabInPaneFocusTarget(
      tabId,
      paneId,
    );
    if (firstBlankTarget === null) throw new Error("expected blank target");
    const blankInstanceId = firstBlankTarget.tileInstanceId;
    if (blankInstanceId === undefined) throw new Error("expected blank tile");
    const blankRef = requireCanvas(tabId).tilesByInstanceId[blankInstanceId];
    if (blankRef === undefined) throw new Error("expected blank ref");
    expect(isBlankTileRef(blankRef)).toBe(true);
    expect(store.prepareOpenBlankTabInPaneFocusTarget(tabId, paneId)).toEqual(
      firstBlankTarget,
    );

    const fillTarget = store.prepareOpenTileInPaneFocusTargetFromSource(
      tabId,
      paneId,
      SPEC_C,
      { mode: "permanent", index: null, source: SOURCE },
    );
    if (fillTarget === null || fillTarget.tileInstanceId === undefined) {
      throw new Error("expected fill-in-place target");
    }
    expect(fillTarget.tileInstanceId).not.toBe(blankInstanceId);
    expect(
      requireCanvas(tabId).tilesByInstanceId[fillTarget.tileInstanceId]?.id,
    ).toBe(SPEC_C.id);
    expect(
      store.prepareOpenTileInPaneFocusTargetFromSource(
        tabId,
        "missing-pane",
        SPEC_A,
        { mode: "permanent", index: null, source: SOURCE },
      ),
    ).toBeNull();
  });

  it("opens into an explicit pane in preview, background and positioned modes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pane-modes", "Pane Modes");
    store.openTileInTab(tabId, SPEC_A);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    // Preview claims the pane's preview slot...
    const first = store.prepareOpenTileInPaneFocusTargetFromSource(
      tabId,
      paneId,
      SPEC_B,
      { mode: "preview", index: null, source: SOURCE },
    );
    const firstInstanceId = first?.tileInstanceId;
    if (firstInstanceId === undefined) throw new Error("expected preview tab");
    expect(requirePane(requireCanvas(tabId), paneId).previewTabId).toBe(
      firstInstanceId,
    );

    // ...and the next preview evicts it, payload and all (one per pane).
    const second = store.prepareOpenTileInPaneFocusTargetFromSource(
      tabId,
      paneId,
      SPEC_C,
      { mode: "preview", index: null, source: SOURCE },
    );
    const secondInstanceId = second?.tileInstanceId;
    if (secondInstanceId === undefined) {
      throw new Error("expected second preview tab");
    }
    const afterEvict = requireCanvas(tabId);
    expect(requirePane(afterEvict, paneId).previewTabId).toBe(secondInstanceId);
    expect(requirePane(afterEvict, paneId).tabInstanceIds).not.toContain(
      firstInstanceId,
    );
    expect(afterEvict.tilesByInstanceId[firstInstanceId]).toBeUndefined();

    // Background is membership only: no focus target, active tab untouched.
    const activeBefore = requirePane(afterEvict, paneId).activeTabId;
    expect(
      store.prepareOpenTileInPaneFocusTargetFromSource(tabId, paneId, CHAT_A, {
        mode: "background",
        index: 0,
        source: SOURCE,
      }),
    ).toBeNull();
    const afterBackground = requireCanvas(tabId);
    const pane = requirePane(afterBackground, paneId);
    expect(pane.activeTabId).toBe(activeBefore);
    expect(pane.previewTabId).toBe(secondInstanceId);
    // `index: 0` inserts at the head of the strip rather than appending.
    expect(pane.tabInstanceIds).toHaveLength(3);
    expect(afterBackground.tilesByInstanceId[pane.tabInstanceIds[0]]?.id).toBe(
      CHAT_A.id,
    );
    expectCanvasInvariants(afterBackground);
  });

  it("prepares split and active-move targets", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-prepare-split", "Prepare Split");
    store.openTileInTab(tabId, SPEC_A);
    const sourcePaneId = requireCanvas(tabId).activePaneId;
    if (sourcePaneId === null) throw new Error("expected source pane");

    const splitTarget = store.prepareSplitPaneWithNodeFocusTarget(
      tabId,
      sourcePaneId,
      "right",
      SPEC_B,
    );
    if (splitTarget === null || splitTarget.tileInstanceId === undefined) {
      throw new Error("expected split target");
    }
    expect(splitTarget.paneId).not.toBe(sourcePaneId);
    expect(
      requireCanvas(tabId).tilesByInstanceId[splitTarget.tileInstanceId]?.id,
    ).toBe(SPEC_B.id);

    const emptyTarget = store.prepareSplitPaneEmptyFocusTarget(
      tabId,
      splitTarget.paneId,
      "horizontal",
    );
    if (emptyTarget === null) throw new Error("expected empty split target");
    expect(emptyTarget.tileInstanceId).toBeUndefined();

    store.setActiveTileTab(
      tabId,
      splitTarget.paneId,
      splitTarget.tileInstanceId,
    );
    const movedTarget = store.prepareMoveActiveTabOnTabStripFocusTarget(tabId, {
      sourcePaneId: splitTarget.paneId,
      tabId: splitTarget.tileInstanceId,
      targetPaneId: emptyTarget.paneId,
      targetIndex: 0,
    });

    expect(movedTarget).toEqual({
      paneId: emptyTarget.paneId,
      tileInstanceId: splitTarget.tileInstanceId,
    });
  });

  it("prepares close fallbacks for active targets and null for inactive close", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-prepare-close", "Prepare Close");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    expect(
      store.prepareCloseCanvasTabFocusTarget(tabId, paneId, SPEC_B.instanceId),
    ).toEqual({ paneId, tileInstanceId: SPEC_A.instanceId });

    store.openTileInTab(tabId, SPEC_B);
    store.setActiveTileTab(tabId, paneId, SPEC_A.instanceId);

    expect(
      store.prepareCloseCanvasTabFocusTarget(tabId, paneId, SPEC_B.instanceId),
    ).toBeNull();
    expect(allTabIds(requireCanvas(tabId))).toEqual([SPEC_A.id]);

    const inactivePaneTarget = store.prepareSplitPaneWithNodeFocusTarget(
      tabId,
      paneId,
      "right",
      SPEC_C,
    );
    if (inactivePaneTarget === null) {
      throw new Error("expected inactive pane setup");
    }
    store.setActiveTilePane(tabId, paneId);
    expect(
      store.prepareCloseCanvasPaneFocusTarget(tabId, inactivePaneTarget.paneId),
    ).toBeNull();

    const emptyFallback = store.prepareCloseAllCanvasTabsFocusTarget(
      tabId,
      paneId,
    );
    if (emptyFallback === null) {
      throw new Error("expected empty fallback target");
    }
    expect(emptyFallback.paneId).not.toBe(paneId);
    expect(emptyFallback.tileInstanceId).toBeUndefined();
    expect(requireNestedFocusTarget(tabId)).toEqual(emptyFallback);
  });

  it("prepares null for resize layout updates while preserving the raw mutation", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-prepare-resize", "Prepare Resize");
    store.openTileInTab(tabId, SPEC_A);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.splitPaneWithNode(tabId, paneId, "right", SPEC_B);
    const canvas = requireCanvas(tabId);
    if (canvas.root === null || canvas.root.kind !== "group") {
      throw new Error("expected split group");
    }

    expect(
      store.prepareResizeSplitFocusTarget(tabId, canvas.root.id, [0.25, 0.75]),
    ).toBeNull();
    expect(requireCanvas(tabId).sizesByGroupId[canvas.root.id]).toEqual([
      0.25, 0.75,
    ]);
    expect(requireNestedFocusTarget(tabId)).toEqual(
      getCurrentNestedFocusTarget(requireCanvas(tabId)),
    );
  });

  it("keeps a freshly-created untitled (empty-name) tab through a projection round-trip", () => {
    // Epics/agents are created with an empty stored title, so the projected
    // tab `name` is "". The tab is a real, structurally-valid tab (id +
    // epicId), and the display layer derives the shown title. It must survive
    // the desktop window-state projection round-trip and not be evicted as if
    // it were junk. A genuinely-malformed sibling (empty epicId) is dropped.
    const snapshot: DesktopPerWindowSnapshot = {
      epicTabs: [
        { id: "tab-untitled", epicId: "epic-untitled", name: "" },
        { id: "tab-malformed", epicId: "", name: "" },
      ],
      activeTabId: "tab-untitled",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    };

    applyEpicCanvasDesktopProjection(snapshot);

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual(["tab-untitled"]);
    expect(state.activeTabId).toBe("tab-untitled");
    const tab = requireTab("tab-untitled");
    expect(tab.epicId).toBe("epic-untitled");
    expect(tab.name).toBe("");
    expect(state.tabsById["tab-malformed"]).toBeUndefined();
  });

  it("duplicates a tab beside the source with independent canvas ids", () => {
    const store = useEpicCanvasStore.getState();
    const sourceTabId = store.openEpicTab("epic-1", "Epic Foo");
    store.openTileInTab(sourceTabId, SPEC_A);
    const sourceGroupId = requireCanvas(sourceTabId).activePaneId;
    if (sourceGroupId === null) throw new Error("expected active group");
    store.splitPaneWithNode(sourceTabId, sourceGroupId, "right", SPEC_B);

    const cloneTabId = useEpicCanvasStore.getState().duplicateTab(sourceTabId);
    if (cloneTabId === null) throw new Error("expected clone");
    const state = useEpicCanvasStore.getState();
    const source = requireTab(sourceTabId);
    const clone = requireTab(cloneTabId);
    const sourceCanvas = requireCanvas(sourceTabId);
    const cloneCanvas = requireCanvas(cloneTabId);

    expect(state.openTabOrder).toEqual([sourceTabId, cloneTabId]);
    expect(state.activeTabId).toBe(cloneTabId);
    expect(clone.name).toBe("Epic Foo (copy)");
    expect(clone.epicId).toBe(source.epicId);
    expect(collectPanes(cloneCanvas.root).map((pane) => pane.id)).not.toEqual(
      collectPanes(sourceCanvas.root).map((pane) => pane.id),
    );
    // Content ids survive the clone (only pane/instance ids are refreshed).
    expect(allTabIds(cloneCanvas)).toEqual(allTabIds(sourceCanvas));
  });

  it("creates a fresh single-tile tab for a dropped sidebar artifact", () => {
    const store = useEpicCanvasStore.getState();
    store.openEpicTab("epic-1", "Epic Foo");

    const tabId = useEpicCanvasStore
      .getState()
      .openTileInNewTab("epic-1", SPEC_C, null);
    if (tabId === null) throw new Error("expected tab");
    const tab = requireTab(tabId);
    const canvas = requireCanvas(tabId);
    const panes = collectPanes(canvas.root);

    expect(tab.epicId).toBe("epic-1");
    expect(tab.name).toBe("Epic Foo (copy)");
    expect(panes).toHaveLength(1);
    expect(tabRefsOfPane(canvas, panes[0])).toEqual([SPEC_C]);
    expect(canvas.activePaneId).toBe(panes[0].id);
  });

  /**
   * Cross-tab canvas isolation guard.
   *
   * Tab A's mutations must not touch tab B's canvas reference. The
   * regression this guards against: a shared canvas reference (or a
   * mutation that walks the wrong tab's tree) would re-render every
   * other tab's tiles whenever any one tab moves a tile around.
   */
  it("keeps tab B's canvas identity stable across tab A mutations (cross-tab isolation)", () => {
    const store = useEpicCanvasStore.getState();
    const tabAId = store.openEpicTab("epic-iso", "Epic Iso");
    store.openTileInTab(tabAId, SPEC_A);
    const tabBId = useEpicCanvasStore.getState().duplicateTab(tabAId);
    if (tabBId === null) throw new Error("expected duplicated tab");

    const tabBSnapshot = requireCanvas(tabBId);
    const tabBRootSnapshot = tabBSnapshot.root;
    const tabBGroupsSnapshot = collectPanes(tabBRootSnapshot).map(
      (pane) => pane.id,
    );

    // Mutation 1: open a new artifact in tab A.
    useEpicCanvasStore.getState().openTileInTab(tabAId, SPEC_B);
    expect(requireCanvas(tabBId)).toBe(tabBSnapshot);

    // Mutation 2: split tab A's active group.
    const tabAActiveGroupId = requireCanvas(tabAId).activePaneId ?? null;
    if (tabAActiveGroupId === null) throw new Error("expected tab A group");
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(tabAId, tabAActiveGroupId, "right", SPEC_C);
    expect(requireCanvas(tabBId)).toBe(tabBSnapshot);

    // Mutation 3: rename tab A.
    useEpicCanvasStore.getState().renameTab(tabAId, "Renamed A");
    expect(requireCanvas(tabBId)).toBe(tabBSnapshot);

    // Tab B's tree is structurally distinct (no shared pane ids).
    const tabAGroupIds = collectPanes(requireCanvas(tabAId).root).map(
      (pane) => pane.id,
    );
    expect(tabBGroupsSnapshot.some((id) => tabAGroupIds.includes(id))).toBe(
      false,
    );
  });

  it("tears a canvas tile tab into a new header tab", () => {
    const store = useEpicCanvasStore.getState();
    const sourceTabId = store.openEpicTab("epic-1", "Epic Foo");
    store.openTileInTab(sourceTabId, SPEC_A);
    store.openTileInTab(sourceTabId, SPEC_B);
    const sourceCanvas = requireCanvas(sourceTabId);
    const sourceGroupId = sourceCanvas.activePaneId;
    if (sourceGroupId === null) throw new Error("expected active group");

    const newTabId = useEpicCanvasStore.getState().tearOffTabIntoNewHeaderTab({
      sourceTabId,
      sourcePaneId: sourceGroupId,
      sourceTileTabId: SPEC_A.instanceId,
      insertIndex: 1,
    });
    if (newTabId === null) throw new Error("expected tear-off tab");
    const state = useEpicCanvasStore.getState();
    const sourceAfter = requireCanvas(sourceTabId);
    const newCanvas = requireCanvas(newTabId);
    const newPanes = collectPanes(newCanvas.root);

    expect(state.openTabOrder).toEqual([sourceTabId, newTabId]);
    expect(allTabIds(sourceAfter)).toEqual([SPEC_B.id]);
    expect(newPanes).toHaveLength(1);
    expect(tabRefsOfPane(newCanvas, newPanes[0])).toEqual([SPEC_A]);
    expect(state.activeTabId).toBe(newTabId);
  });

  /**
   * Backs the corrected doc comment at `commitHeaderStripDrop`
   * (`root-dnd-commits.ts`) - the tile that tears off keeps its OWN
   * instanceId; only the new HEADER TAB record gets a fresh id
   * (`newTabId` above, an `EpicViewTab.tabId`, not a tile instanceId). The
   * old comment's "clone semantics: new instance ids" conflated the two.
   * Mutation-verified: temporarily minting a fresh instanceId for the moved
   * tile in `tearOffTabIntoNewHeaderTab` (simulating what the old comment
   * claimed) turns this red.
   */
  it("ticket 20: tearing a tab off preserves the tile's own instanceId (MOVE, not clone)", () => {
    const store = useEpicCanvasStore.getState();
    const sourceTabId = store.openEpicTab("epic-1", "Epic Foo");
    store.openTileInTab(sourceTabId, SPEC_A);
    const sourceGroupId = requireCanvas(sourceTabId).activePaneId;
    if (sourceGroupId === null) throw new Error("expected active group");

    const newTabId = useEpicCanvasStore.getState().tearOffTabIntoNewHeaderTab({
      sourceTabId,
      sourcePaneId: sourceGroupId,
      sourceTileTabId: SPEC_A.instanceId,
      insertIndex: 1,
    });
    if (newTabId === null) throw new Error("expected tear-off tab");

    const newCanvas = requireCanvas(newTabId);
    const newPane = collectPanes(newCanvas.root).at(0);
    if (newPane === undefined) throw new Error("expected a promoted pane");

    expect(newPane.activeTabId).toBe(SPEC_A.instanceId);
    expect(newPane.tabInstanceIds).toEqual([SPEC_A.instanceId]);
    expect(newCanvas.tilesByInstanceId[SPEC_A.instanceId]?.id).toBe(SPEC_A.id);
  });

  it("closes every header tab for a deleted epic", () => {
    const store = useEpicCanvasStore.getState();
    const firstDeletedTabId = store.openEpicTab("epic-delete", "Delete Me");
    const secondDeletedTabId = store.duplicateTab(firstDeletedTabId);
    if (secondDeletedTabId === null) throw new Error("expected clone");
    const keptTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-keep", "Keep Me");
    useEpicCanvasStore.getState().setActiveTab(secondDeletedTabId);

    useEpicCanvasStore.getState().closeTabsForEpics(["epic-delete"]);

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([keptTabId]);
    expect(state.activeTabId).toBe(keptTabId);
    expect(state.tabsById[firstDeletedTabId]).toBeUndefined();
    expect(state.tabsById[secondDeletedTabId]).toBeUndefined();
    expect(state.tabsById[keptTabId]?.epicId).toBe("epic-keep");
    expect(state.mostRecentTabIdByEpicId["epic-delete"]).toBeUndefined();
    expect(state.artifactTreeByEpicId["epic-delete"]).toBeUndefined();
  });

  it("splitPaneEmptyRightInTab returns the new empty group id (now active)", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-split", "Epic");
    store.openTileInTab(tabId, SPEC_A);
    const sourceGroupId = requireCanvas(tabId).activePaneId;
    if (sourceGroupId === null) throw new Error("expected a source group");

    const newGroupId = useEpicCanvasStore
      .getState()
      .splitPaneEmptyRightInTab(tabId, sourceGroupId);

    expect(newGroupId).not.toBeNull();
    expect(newGroupId).not.toBe(sourceGroupId);
    // splitPaneEmpty makes the new empty pane active.
    expect(requireCanvas(tabId).activePaneId).toBe(newGroupId);
    const emptyPane = collectPanes(requireCanvas(tabId).root).find(
      (pane) => pane.id === newGroupId,
    );
    expect(emptyPane?.tabInstanceIds).toHaveLength(0);
  });

  it("splitPaneEmptyInTab returns null when the tab does not exist", () => {
    expect(
      useEpicCanvasStore
        .getState()
        .splitPaneEmptyInTab("missing-tab", "missing-group", "horizontal"),
    ).toBeNull();
  });
});

describe("makeSelectIsActiveEpicArtifact", () => {
  it("agrees with the active-id selector, per node, as a boolean", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-active", "Active");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);

    const state = useEpicCanvasStore.getState();
    const activeId = makeSelectActiveEpicArtifactId(tabId)(state);
    if (activeId === null) throw new Error("expected an active artifact");
    const otherId = activeId === SPEC_A.id ? SPEC_B.id : SPEC_A.id;

    // True only for the active node; false for any other / unknown / no tab.
    expect(makeSelectIsActiveEpicArtifact(tabId, activeId)(state)).toBe(true);
    expect(makeSelectIsActiveEpicArtifact(tabId, otherId)(state)).toBe(false);
    expect(makeSelectIsActiveEpicArtifact(tabId, "art-missing")(state)).toBe(
      false,
    );
    expect(makeSelectIsActiveEpicArtifact(undefined, activeId)(state)).toBe(
      false,
    );
  });

  it("flips for exactly the two affected nodes when the active artifact changes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-flip", "Flip");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);

    const before = useEpicCanvasStore.getState();
    const firstActive = makeSelectActiveEpicArtifactId(tabId)(before);
    if (firstActive === null) throw new Error("expected an active artifact");
    const previousId = firstActive === SPEC_A.id ? SPEC_B.id : SPEC_A.id;

    // Re-open the previously-inactive artifact to make it active.
    store.openTileInTab(tabId, previousId === SPEC_A.id ? SPEC_A : SPEC_B);
    const after = useEpicCanvasStore.getState();

    expect(makeSelectIsActiveEpicArtifact(tabId, previousId)(after)).toBe(true);
    expect(makeSelectIsActiveEpicArtifact(tabId, firstActive)(after)).toBe(
      false,
    );
  });
});

describe("makeSelectIsActiveTile", () => {
  it("resolves a renderer-only tile the artifact selector deliberately hides", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pr", "PR");
    const tile = makePrDetailTile({
      hostId: TEST_HOST_ID,
      githubHost: "github.com",
      owner: "traycerai",
      repo: "traycer-internal",
      prNumber: 4226,
      name: "Remote Host Support",
    });
    store.openTileInTab(tabId, tile);

    const state = useEpicCanvasStore.getState();
    // The artifact selector returns null for a PR tile by design (its id must
    // never become `lastFocusedArtifactId`), which is exactly why the PR panel
    // cannot reuse it to light up its row.
    expect(makeSelectActiveEpicArtifactId(tabId)(state)).toBeNull();
    expect(makeSelectIsActiveTile(tabId, tile.id, null)(state)).toBe(true);
  });

  it("is false for another tile, a null id, and an unknown tab", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pr-2", "PR");
    const shown = makePrDetailTile({
      hostId: TEST_HOST_ID,
      githubHost: "github.com",
      owner: "traycerai",
      repo: "traycer-internal",
      prNumber: 4226,
      name: "Shown",
    });
    const hidden = makePrDetailTile({
      hostId: TEST_HOST_ID,
      githubHost: "github.com",
      owner: "traycerai",
      repo: "traycer",
      prNumber: 675,
      name: "Hidden",
    });
    store.openTileInTab(tabId, shown);

    const state = useEpicCanvasStore.getState();
    expect(makeSelectIsActiveTile(tabId, hidden.id, null)(state)).toBe(false);
    expect(makeSelectIsActiveTile(tabId, null, null)(state)).toBe(false);
    expect(makeSelectIsActiveTile(undefined, shown.id, null)(state)).toBe(
      false,
    );
    expect(makeSelectIsActiveTile("tab-missing", shown.id, null)(state)).toBe(
      false,
    );
  });

  it("follows the ACTIVE pane, so a tile parked in the other pane is not active", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pr-3", "PR");
    const left = makePrDetailTile({
      hostId: TEST_HOST_ID,
      githubHost: "github.com",
      owner: "traycerai",
      repo: "traycer-internal",
      prNumber: 4226,
      name: "Left",
    });
    const right = makePrDetailTile({
      hostId: TEST_HOST_ID,
      githubHost: "github.com",
      owner: "traycerai",
      repo: "traycer",
      prNumber: 675,
      name: "Right",
    });
    store.openTileInTab(tabId, left);
    // Two `openTileInTab` calls land in the SAME pane, which makes this the
    // active-TAB case, not the active-PANE one - and the assertions below pass
    // either way. Split first so `right` genuinely sits in another pane.
    const sourcePaneId = requireCanvas(tabId).activePaneId;
    if (sourcePaneId === null) throw new Error("expected an active pane");
    const otherPaneId = useEpicCanvasStore
      .getState()
      .splitPaneEmptyRightInTab(tabId, sourcePaneId);
    if (otherPaneId === null) throw new Error("expected a second pane");
    useEpicCanvasStore.getState().openTileInPane(tabId, otherPaneId, right, {
      mode: "permanent",
      index: null,
    });

    // `splitPaneEmpty` makes the NEW pane active, so `right` is the tile the
    // user is looking at and `left` is parked beside it.
    expect(requireCanvas(tabId).activePaneId).toBe(otherPaneId);
    const state = useEpicCanvasStore.getState();
    expect(makeSelectIsActiveTile(tabId, right.id, null)(state)).toBe(true);
    expect(makeSelectIsActiveTile(tabId, left.id, null)(state)).toBe(false);
  });

  it("does not treat a same-id terminal on another host as the active tile", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-fleet-active", "Fleet");
    const sharedId = "shared-term";
    const hostA: EpicCanvasTileRef = {
      id: sharedId,
      instanceId: "inst-host-a",
      type: "terminal",
      name: "Host A shell",
      hostId: "host-a",
      authority: "host",
      legacyFallback: {
        name: "Host A shell",
        titleSource: "manual",
        cwd: "/a",
      },
    };
    const hostB: EpicCanvasTileRef = {
      id: sharedId,
      instanceId: "inst-host-b",
      type: "terminal",
      name: "Host B shell",
      hostId: "host-b",
      authority: "host",
      legacyFallback: {
        name: "Host B shell",
        titleSource: "manual",
        cwd: "/b",
      },
    };
    store.openTileInTab(tabId, hostA);
    const sourcePaneId = requireCanvas(tabId).activePaneId;
    if (sourcePaneId === null) throw new Error("expected an active pane");
    const otherPaneId = useEpicCanvasStore
      .getState()
      .splitPaneEmptyRightInTab(tabId, sourcePaneId);
    if (otherPaneId === null) throw new Error("expected a second pane");
    useEpicCanvasStore.getState().openTileInPane(tabId, otherPaneId, hostB, {
      mode: "permanent",
      index: null,
    });

    const state = useEpicCanvasStore.getState();
    expect(makeSelectIsActiveTile(tabId, sharedId, "host-b")(state)).toBe(true);
    expect(makeSelectIsActiveTile(tabId, sharedId, "host-a")(state)).toBe(
      false,
    );
    expect(makeSelectIsActiveTile(tabId, sharedId, null)(state)).toBe(true);
  });
});

// A deterministic two-group split: `group-left` is the globally-active group and
// holds an active (SPEC_A) + preview (SPEC_B) tab; `group-right` holds its own
// active tab (SPEC_C) but is NOT the globally-active group.
function seedTwoGroupSplit(): void {
  const leftPane: TilePane = {
    kind: "pane",
    id: "group-left",
    tabInstanceIds: [SPEC_A.instanceId, SPEC_B.instanceId],
    activeTabId: SPEC_A.instanceId,
    previewTabId: SPEC_B.instanceId,
    activationHistory: [SPEC_A.instanceId],
  };
  const rightPane: TilePane = {
    kind: "pane",
    id: "group-right",
    tabInstanceIds: [SPEC_C.instanceId],
    activeTabId: SPEC_C.instanceId,
    previewTabId: null,
    activationHistory: [SPEC_C.instanceId],
  };
  const canvas: EpicCanvasState = {
    activePaneId: "group-left",
    root: {
      kind: "group",
      id: "split-1",
      direction: "horizontal",
      children: [leftPane, rightPane],
    },
    tilesByInstanceId: {
      [SPEC_A.instanceId]: SPEC_A,
      [SPEC_B.instanceId]: SPEC_B,
      [SPEC_C.instanceId]: SPEC_C,
    },
    sizesByGroupId: { "split-1": [0.5, 0.5] },
  };
  useEpicCanvasStore.setState({
    tabsById: {
      "tab-1": {
        tabId: "tab-1",
        epicId: "epic-1",
        name: "Epic 1",
      },
    },
    canvasByTabId: {
      "tab-1": canvas,
    },
  });
}

describe("makeSelectIsActivePane", () => {
  it("is true for only the globally-active pane, as a boolean", () => {
    seedTwoGroupSplit();
    const state = useEpicCanvasStore.getState();

    expect(makeSelectIsActivePane("tab-1", "group-left")(state)).toBe(true);
    expect(makeSelectIsActivePane("tab-1", "group-right")(state)).toBe(false);
    // Unknown pane / unknown view-tab / no view-tab → false.
    expect(makeSelectIsActivePane("tab-1", "group-missing")(state)).toBe(false);
    expect(makeSelectIsActivePane("tab-missing", "group-left")(state)).toBe(
      false,
    );
    expect(makeSelectIsActivePane(undefined, "group-left")(state)).toBe(false);
  });
});

describe("makeSelectTabActivation", () => {
  it("reports per-tab active/preview/globally-active flags", () => {
    seedTwoGroupSplit();
    const state = useEpicCanvasStore.getState();

    // Active + globally-active tab of the active group.
    expect(
      makeSelectTabActivation("tab-1", "group-left", SPEC_A.instanceId)(state),
    ).toEqual({ isActive: true, isPreview: false, isGloballyActive: true });
    // Preview (and inactive) tab of the active group.
    expect(
      makeSelectTabActivation("tab-1", "group-left", SPEC_B.instanceId)(state),
    ).toEqual({ isActive: false, isPreview: true, isGloballyActive: false });
    // Active in its own group, but that group is NOT globally active, so
    // `isGloballyActive` stays false - the flag requires BOTH conditions.
    expect(
      makeSelectTabActivation("tab-1", "group-right", SPEC_C.instanceId)(state),
    ).toEqual({ isActive: true, isPreview: false, isGloballyActive: false });

    // Unknown tile / unknown group / no view-tab → all false.
    expect(
      makeSelectTabActivation("tab-1", "group-left", "missing")(state).isActive,
    ).toBe(false);
    expect(
      makeSelectTabActivation(
        "tab-1",
        "group-missing",
        SPEC_A.instanceId,
      )(state),
    ).toEqual({ isActive: false, isPreview: false, isGloballyActive: false });
    expect(
      makeSelectTabActivation(undefined, "group-left", SPEC_A.instanceId)(state)
        .isGloballyActive,
    ).toBe(false);
  });
});

describe("closeConfirmedDeletedAgentTiles", () => {
  it("closes every matching chat tile after a confirmed host deletion without touching same-id peers", () => {
    const store = useEpicCanvasStore.getState();
    const firstTabId = store.openEpicTab("epic-deleted-chat", "First");
    const secondTabId = store.openEpicTab("epic-deleted-chat", "Second");
    const otherEpicTabId = store.openEpicTab("epic-other", "Other");
    const targetA: EpicCanvasTileRef = {
      ...CHAT_A,
      instanceId: "deleted-chat-a",
    };
    const targetB: EpicCanvasTileRef = {
      ...CHAT_A,
      instanceId: "deleted-chat-b",
    };
    const sameIdOtherHost: EpicCanvasTileRef = {
      ...CHAT_A,
      instanceId: "same-id-other-host",
      hostId: "peer-host",
    };
    const sameIdOtherEpic: EpicCanvasTileRef = {
      ...CHAT_A,
      instanceId: "same-id-other-epic",
    };
    store.openTileInTab(firstTabId, targetA);
    store.openTileInTab(firstTabId, sameIdOtherHost);
    store.openTileInTab(firstTabId, SPEC_A);
    store.openTileInTab(secondTabId, targetB);
    store.openTileInTab(otherEpicTabId, sameIdOtherEpic);

    store.closeConfirmedDeletedAgentTiles(
      "epic-deleted-chat",
      CHAT_A.id,
      TEST_HOST_ID,
    );

    expect(
      requireCanvas(firstTabId).tilesByInstanceId[targetA.instanceId],
    ).toBeUndefined();
    expect(
      requireCanvas(secondTabId).tilesByInstanceId[targetB.instanceId],
    ).toBeUndefined();
    expect(
      requireCanvas(firstTabId).tilesByInstanceId[sameIdOtherHost.instanceId],
    ).toEqual(sameIdOtherHost);
    expect(
      requireCanvas(firstTabId).tilesByInstanceId[SPEC_A.instanceId],
    ).toEqual(SPEC_A);
    expect(
      requireCanvas(otherEpicTabId).tilesByInstanceId[
        sameIdOtherEpic.instanceId
      ],
    ).toEqual(sameIdOtherEpic);
  });

  it("closes a chat open only in a tab's modal, showing the tile before it", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-deleted-modal", "Modal");
    const otherChat: EpicCanvasTileRef = {
      ...CHAT_A,
      id: "chat-other",
      instanceId: "inst-chat-other",
    };
    [SPEC_A, otherChat, CHAT_A].forEach((node) => {
      store.placeTileInModalFromSource(tabId, node, SOURCE, undefined);
    });

    store.closeConfirmedDeletedAgentTiles(
      "epic-deleted-modal",
      CHAT_A.id,
      TEST_HOST_ID,
    );

    const modal = useEpicCanvasStore.getState().modalCanvasByTabId[tabId];
    expect(tileModalView(modal)?.tile.id).toBe(otherChat.id);
    expect(
      Object.values(modal?.tilesByInstanceId ?? {}).map((tile) => tile?.id),
    ).toEqual([SPEC_A.id, otherChat.id]);
  });
});

describe("closedTilePayloadsByTabId", () => {
  it("captures a tile payload when the tile is closed via closeCanvasTab", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-closed-payload", "Closed Payload");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        SPEC_A.instanceId
      ],
    ).toBeUndefined();
  });

  it("preserves pending-create for an accepted durable terminal when the tab closes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pending-terminal", "Pending Term");
    const terminal: EpicCanvasTileRef = {
      id: "term-pending-create",
      instanceId: "inst-pending-create",
      type: "terminal",
      name: "Pending create",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Pending create",
        titleSource: "default",
        cwd: "/repo",
      },
    };
    acceptEpicTerminalDurableCreate({
      hostId: TEST_HOST_ID,
      terminalId: terminal.id,
      epicId: "epic-pending-terminal",
      cwd: "/repo",
      cols: 80,
      rows: 24,
    });
    store.markTerminalPendingCreate(TEST_HOST_ID, terminal.id);
    store.openTileInTab(tabId, terminal);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeCanvasTab(tabId, paneId, terminal.instanceId);

    expect(hasPendingTerminal(TEST_HOST_ID, terminal.id)).toBe(true);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        terminal.instanceId
      ],
    ).toBeUndefined();
  });

  it("keeps pending-create state with a cached tile until the create flow unmarks it", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pending-payload", "Pending Payload");
    store.markArtifactPendingCreate(SPEC_A.id);
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);

    const afterClose = useEpicCanvasStore.getState();
    expect(afterClose.pendingCreateArtifactIds.has(SPEC_A.id)).toBe(false);
    expect(
      afterClose.closedTilePayloadsByTabId[tabId]?.[SPEC_A.instanceId]
        ?.pendingCreate,
    ).toBe(true);

    store.unmarkArtifactPendingCreate(SPEC_A.id);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.pendingCreate,
    ).toBe(false);
  });

  it("clears pending-create when host-driven ref removal bypasses closeCanvasTab", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-pending-host-remove", "Pending Host");
    const terminal: EpicCanvasTileRef = {
      id: "term-pending",
      instanceId: "inst-pending",
      type: "terminal",
      name: "Pending create",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Pending create",
        titleSource: "default",
        cwd: "/repo",
      },
    };
    store.markTerminalPendingCreate(TEST_HOST_ID, terminal.id);
    store.openTileInTab(tabId, terminal);
    expect(hasPendingTerminal(TEST_HOST_ID, terminal.id)).toBe(true);

    store.removeHostTerminalRefs(TEST_HOST_ID, terminal.id);

    expect(hasPendingTerminal(TEST_HOST_ID, terminal.id)).toBe(false);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        terminal.instanceId
      ],
    ).toBeUndefined();
  });

  it("discardClosedTilePayload drops a single cached entry", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-discard-payload", "Discard Payload");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);

    store.discardClosedTilePayload(tabId, SPEC_A.instanceId);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toBeUndefined();
  });

  it("discardClosedTilePayload is a no-op for a tabId/instanceId that isn't cached", () => {
    const store = useEpicCanvasStore.getState();
    const before = useEpicCanvasStore.getState().closedTilePayloadsByTabId;

    store.discardClosedTilePayload("no-such-tab", "no-such-instance");

    expect(useEpicCanvasStore.getState().closedTilePayloadsByTabId).toBe(
      before,
    );
  });

  it("captures a preview tile when successive preview opens evict the prior", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-preview-evict", "Preview Evict");
    store.openTilePreviewInTab(tabId, SPEC_A);
    store.openTilePreviewInTab(tabId, SPEC_B);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        SPEC_A.instanceId
      ],
    ).toBeUndefined();
  });

  it("preserves closed-tile payloads across a plain Task close (closeTab)", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-task-close", "Task Close");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);

    store.closeTab(tabId);

    // Task is hidden but preserved, including its closed-tile cache.
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId);
    expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeDefined();
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);
  });

  it("GC's closed-tile payloads on permanent tab discard", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-discard", "Discard");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId],
    ).toBeDefined();

    store.discardTabState(tabId);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId],
    ).toBeUndefined();
  });

  it("GC's closed-tile payloads on closeTabsForEpics", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-delete", "Delete Epic");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);

    store.closeTabsForEpics(["epic-delete"]);

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId],
    ).toBeUndefined();
  });

  it("scopes terminal pending-create and closed-payload recovery by owner host", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-host-scope", "Host Scope");
    const sharedId = "term-shared";
    const otherHostId = "host-other";
    const terminalA: EpicCanvasTileRef = {
      id: sharedId,
      instanceId: "inst-shared-a",
      type: "terminal",
      name: "Host A",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Host A",
        titleSource: "default",
        cwd: "/repo-a",
      },
    };
    const terminalB: EpicCanvasTileRef = {
      id: sharedId,
      instanceId: "inst-shared-b",
      type: "terminal",
      name: "Host B",
      hostId: otherHostId,
      authority: "host",
      legacyFallback: {
        name: "Host B",
        titleSource: "default",
        cwd: "/repo-b",
      },
    };
    store.openTileInTab(tabId, SPEC_B);
    store.openTileInTab(tabId, terminalA);
    store.openTileInTab(tabId, terminalB);
    acceptEpicTerminalDurableCreate({
      hostId: TEST_HOST_ID,
      terminalId: sharedId,
      epicId: "epic-host-scope",
      cwd: "/repo-a",
      cols: 80,
      rows: 24,
    });
    acceptEpicTerminalDurableCreate({
      hostId: otherHostId,
      terminalId: sharedId,
      epicId: "epic-host-scope",
      cwd: "/repo-b",
      cols: 80,
      rows: 24,
    });
    store.markTerminalPendingCreate(TEST_HOST_ID, sharedId);
    store.markTerminalPendingCreate(otherHostId, sharedId);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeCanvasTab(tabId, paneId, terminalA.instanceId);
    store.closeCanvasTab(tabId, paneId, terminalB.instanceId);
    store.unmarkTerminalPendingCreate(TEST_HOST_ID, sharedId);

    expect(hasPendingTerminal(TEST_HOST_ID, sharedId)).toBe(false);
    expect(hasPendingTerminal(otherHostId, sharedId)).toBe(true);
    const afterUnmark = useEpicCanvasStore.getState();
    expect(
      afterUnmark.closedTilePayloadsByTabId[tabId]?.[terminalA.instanceId]
        ?.pendingCreate,
    ).toBe(false);
    expect(
      afterUnmark.closedTilePayloadsByTabId[tabId]?.[terminalB.instanceId]
        ?.pendingCreate,
    ).toBe(true);

    store.restoreClosedTilePreview(tabId, paneId, terminalB);
    expect(hasPendingTerminal(otherHostId, sharedId)).toBe(true);
  });

  it("purges durable-create jobs on closeTabsForEpics without touching another Epic", () => {
    const store = useEpicCanvasStore.getState();
    const tabA = store.openEpicTab("epic-purge-a", "Purge A");
    const tabB = store.openEpicTab("epic-purge-b", "Purge B");
    const terminalA: EpicCanvasTileRef = {
      id: "term-purge-a",
      instanceId: "inst-purge-a",
      type: "terminal",
      name: "Purge A",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Purge A",
        titleSource: "default",
        cwd: "/repo-a",
      },
    };
    const terminalB: EpicCanvasTileRef = {
      id: "term-purge-b",
      instanceId: "inst-purge-b",
      type: "terminal",
      name: "Purge B",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Purge B",
        titleSource: "default",
        cwd: "/repo-b",
      },
    };
    acceptEpicTerminalDurableCreate({
      hostId: TEST_HOST_ID,
      terminalId: terminalA.id,
      epicId: "epic-purge-a",
      cwd: "/repo-a",
      cols: 80,
      rows: 24,
    });
    acceptEpicTerminalDurableCreate({
      hostId: TEST_HOST_ID,
      terminalId: terminalB.id,
      epicId: "epic-purge-b",
      cwd: "/repo-b",
      cols: 80,
      rows: 24,
    });
    store.markTerminalPendingCreate(TEST_HOST_ID, terminalA.id);
    store.markTerminalPendingCreate(TEST_HOST_ID, terminalB.id);
    store.openTileInTab(tabA, terminalA);
    store.openTileInTab(tabB, terminalB);

    store.closeTabsForEpics(["epic-purge-a"]);

    expect(
      peekEpicTerminalDurableCreate(TEST_HOST_ID, terminalA.id),
    ).toBeNull();
    expect(
      peekEpicTerminalDurableCreate(TEST_HOST_ID, terminalB.id)?.status,
    ).toBe("accepted");
    expect(hasPendingTerminal(TEST_HOST_ID, terminalA.id)).toBe(false);
    expect(hasPendingTerminal(TEST_HOST_ID, terminalB.id)).toBe(true);

    acceptEpicTerminalDurableCreate({
      hostId: TEST_HOST_ID,
      terminalId: terminalA.id,
      epicId: "epic-purge-a",
      cwd: "/repo-a",
      cols: 80,
      rows: 24,
    });
    expect(
      peekEpicTerminalDurableCreate(TEST_HOST_ID, terminalA.id)?.status,
    ).toBe("accepted");
  });

  it("does not treat a chat/artifact pending id as a terminal pending identity", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-cross-kind", "Cross Kind");
    const sharedId = "shared-kind-id";
    const terminal: EpicCanvasTileRef = {
      id: sharedId,
      instanceId: "inst-cross-kind-term",
      type: "terminal",
      name: "Term",
      hostId: TEST_HOST_ID,
      authority: "host",
      legacyFallback: {
        name: "Term",
        titleSource: "default",
        cwd: "/repo",
      },
    };
    store.markArtifactPendingCreate(sharedId);
    store.markTerminalPendingCreate(TEST_HOST_ID, sharedId);
    store.openTileInTab(tabId, terminal);
    store.openTileInTab(tabId, {
      id: sharedId,
      instanceId: "inst-cross-kind-spec",
      type: "spec",
      name: "Spec",
      hostId: TEST_HOST_ID,
    });

    expect(hasPendingTerminal(TEST_HOST_ID, sharedId)).toBe(true);
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(sharedId),
    ).toBe(true);

    store.unmarkTerminalPendingCreate(TEST_HOST_ID, sharedId);
    expect(hasPendingTerminal(TEST_HOST_ID, sharedId)).toBe(false);
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(sharedId),
    ).toBe(true);

    store.unmarkArtifactPendingCreate(sharedId);
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(sharedId),
    ).toBe(false);
    expect(hasPendingTerminal(TEST_HOST_ID, sharedId)).toBe(false);
  });

  it("does not claim a canonical terminal key stored as an artifact pending id", () => {
    const store = useEpicCanvasStore.getState();
    const canonical = terminalPendingCreateMarker(
      TEST_HOST_ID,
      "term-canonical",
    );
    store.markArtifactPendingCreate(canonical);
    expect(hasPendingTerminal(TEST_HOST_ID, "term-canonical")).toBe(false);
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(canonical),
    ).toBe(true);
    store.unmarkTerminalPendingCreate(TEST_HOST_ID, "term-canonical");
    expect(
      useEpicCanvasStore.getState().pendingCreateArtifactIds.has(canonical),
    ).toBe(true);
  });

  it("keeps NUL-containing host/terminal identities distinct through close, restore, and discard", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-nul-identity", "NUL identity");
    const left: EpicCanvasTileRef = {
      id: "c",
      instanceId: "inst-nul-left",
      type: "terminal",
      name: "Left",
      hostId: "a\u0000b",
      authority: "host",
      legacyFallback: {
        name: "Left",
        titleSource: "default",
        cwd: "/left",
      },
    };
    const right: EpicCanvasTileRef = {
      id: "b\u0000c",
      instanceId: "inst-nul-right",
      type: "terminal",
      name: "Right",
      hostId: "a",
      authority: "host",
      legacyFallback: {
        name: "Right",
        titleSource: "default",
        cwd: "/right",
      },
    };
    acceptEpicTerminalDurableCreate({
      hostId: left.hostId,
      terminalId: left.id,
      epicId: "epic-nul-identity",
      cwd: "/left",
      cols: 80,
      rows: 24,
    });
    acceptEpicTerminalDurableCreate({
      hostId: right.hostId,
      terminalId: right.id,
      epicId: "epic-nul-identity",
      cwd: "/right",
      cols: 80,
      rows: 24,
    });
    store.openTileInTab(tabId, SPEC_B);
    store.openTileInTab(tabId, left);
    store.openTileInTab(tabId, right);
    store.markTerminalPendingCreate(left.hostId, left.id);
    store.markTerminalPendingCreate(right.hostId, right.id);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeCanvasTab(tabId, paneId, left.instanceId);
    store.closeCanvasTab(tabId, paneId, right.instanceId);
    expect(hasPendingTerminal(left.hostId, left.id)).toBe(true);
    expect(hasPendingTerminal(right.hostId, right.id)).toBe(true);

    store.unmarkTerminalPendingCreate(left.hostId, left.id);
    expect(hasPendingTerminal(left.hostId, left.id)).toBe(false);
    expect(hasPendingTerminal(right.hostId, right.id)).toBe(true);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        left.instanceId
      ]?.pendingCreate,
    ).toBe(false);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        right.instanceId
      ]?.pendingCreate,
    ).toBe(true);

    store.restoreClosedTilePreview(tabId, paneId, right);
    expect(hasPendingTerminal(right.hostId, right.id)).toBe(true);
    store.unmarkTerminalPendingCreate(right.hostId, right.id);
    expect(hasPendingTerminal(right.hostId, right.id)).toBe(false);
  });

  it("FIFO-evicts the oldest closed-tile payload past the per-tab cap of 20", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-fifo", "FIFO");
    // Seed a pinned base tile so the pane never empties.
    store.openTileInTab(tabId, {
      id: "art-base",
      instanceId: "inst-base",
      type: "spec",
      name: "Base",
      hostId: TEST_HOST_ID,
    });
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    // Open+close 21 distinct tiles; the first closed should be FIFO-evicted.
    for (let i = 0; i < 21; i += 1) {
      const ref: EpicCanvasTileRef = {
        id: `art-fifo-${i}`,
        instanceId: `inst-fifo-${i}`,
        type: "spec",
        name: `FIFO ${i}`,
        hostId: TEST_HOST_ID,
      };
      store.openTileInTab(tabId, ref);
      store.closeCanvasTab(tabId, paneId, ref.instanceId);
    }

    const cached =
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId] ?? {};
    expect(Object.keys(cached)).toHaveLength(20);
    expect(cached["inst-fifo-0"]).toBeUndefined();
    expect(cached["inst-fifo-1"]?.node).toEqual({
      id: "art-fifo-1",
      instanceId: "inst-fifo-1",
      type: "spec",
      name: "FIFO 1",
      hostId: TEST_HOST_ID,
    });
    expect(cached["inst-fifo-20"]?.node).toEqual({
      id: "art-fifo-20",
      instanceId: "inst-fifo-20",
      type: "spec",
      name: "FIFO 20",
      hostId: TEST_HOST_ID,
    });
  });

  it("keeps the last 20 payloads of tiles closed together in one write", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-fifo-bulk", "FIFO Bulk");
    const ids = Array.from({ length: 22 }, (_unused, i) => `inst-bulk-${i}`);
    for (const instanceId of ids) {
      store.openTileInTab(tabId, {
        id: `art-${instanceId}`,
        instanceId,
        type: "spec",
        name: instanceId,
        hostId: TEST_HOST_ID,
      });
    }
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.closeAllCanvasTabs(tabId, paneId);

    expect(
      Object.keys(
        useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId] ?? {},
      ),
    ).toEqual(ids.slice(2));
  });

  it("restoring at a full cache does not evict an unrelated payload (removal is layered before capture)", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-fifo-restore", "FIFO Restore");
    store.openTileInTab(tabId, {
      id: "art-base",
      instanceId: "inst-base",
      type: "spec",
      name: "Base",
      hostId: TEST_HOST_ID,
    });
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    // Fill the cache to EXACTLY the cap (20), no eviction needed yet.
    for (let i = 0; i < 20; i += 1) {
      const ref: EpicCanvasTileRef = {
        id: `art-fifo-${i}`,
        instanceId: `inst-fifo-${i}`,
        type: "spec",
        name: `FIFO ${i}`,
        hostId: TEST_HOST_ID,
      };
      store.openTileInTab(tabId, ref);
      store.closeCanvasTab(tabId, paneId, ref.instanceId);
    }
    const oldest = "inst-fifo-0";
    const beingRestored = "inst-fifo-19";
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[oldest],
    ).toBeDefined();
    const restoredPayload =
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        beingRestored
      ];
    if (restoredPayload === undefined) {
      throw new Error("expected cached payload for " + beingRestored);
    }

    // A live preview tile occupies the destination pane; restoring R will
    // evict (and thus capture) it in the SAME transaction as R's removal.
    const previewTile: EpicCanvasTileRef = {
      id: "art-preview-occupant",
      instanceId: "inst-preview-occupant",
      type: "spec",
      name: "Preview Occupant",
      hostId: TEST_HOST_ID,
    };
    store.openTilePreviewInTab(tabId, previewTile);

    store.restoreClosedTilePreview(tabId, paneId, restoredPayload.node);

    const cached =
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId] ?? {};
    // Atomic result: R removed (now live), P added, Q (oldest) retained -
    // still exactly 20, not 19 (an over-eviction) and not 21.
    expect(Object.keys(cached)).toHaveLength(20);
    expect(cached[beingRestored]).toBeUndefined();
    expect(cached[oldest]?.node).toEqual({
      id: "art-fifo-0",
      instanceId: oldest,
      type: "spec",
      name: "FIFO 0",
      hostId: TEST_HOST_ID,
    });
    expect(cached[previewTile.instanceId]?.node).toEqual(previewTile);
  });

  it("is session-only: not written into the zustand persist partialize surface", async () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-session-only", "Session Only");
    store.openTileInTab(tabId, SPEC_A);
    store.openTileInTab(tabId, SPEC_B);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);

    // Flush any pending persist write.
    await useEpicCanvasStore.persist.rehydrate();
    const raw = window.localStorage.getItem(epicCanvasKey(null));
    expect(raw).not.toBeNull();
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    expect(isRecord(parsed)).toBe(true);
    if (!isRecord(parsed)) return;
    const state = parsed.state;
    expect(isRecord(state)).toBe(true);
    if (!isRecord(state)) return;
    expect(state.closedTilePayloadsByTabId).toBeUndefined();
  });
});

describe("restoreClosedTilePreview", () => {
  it("reopens under the original instanceId into the preferred pane and evicts the cache entry", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-restore", "Restore");
    // A pinned sibling so the pane survives SPEC_A's close instead of
    // collapsing (a single-tab pane closes itself along with its last tab).
    store.openTileInTab(tabId, {
      id: "art-pinned",
      instanceId: "inst-pinned",
      type: "spec",
      name: "Pinned",
      hostId: TEST_HOST_ID,
    });
    store.openTileInTab(tabId, SPEC_A);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);
    const preserved =
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ];
    expect(preserved?.node).toEqual(SPEC_A);
    if (preserved === undefined) return;

    store.restoreClosedTilePreview(tabId, paneId, preserved.node);

    const canvas = requireCanvas(tabId);
    expect(canvas.activePaneId).toBe(paneId);
    expect(canvas.tilesByInstanceId[SPEC_A.instanceId]).toEqual(SPEC_A);
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toBeUndefined();
  });

  it("falls back to the active pane when the preferred pane id doesn't exist", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-restore-fallback", "Fallback");
    store.openTileInTab(tabId, SPEC_A);
    const activePaneId = requireCanvas(tabId).activePaneId;
    if (activePaneId === null) throw new Error("expected pane");

    store.restoreClosedTilePreview(tabId, "pane-never-existed", SPEC_B);

    const canvas = requireCanvas(tabId);
    expect(canvas.activePaneId).toBe(activePaneId);
    expect(canvas.tilesByInstanceId[SPEC_B.instanceId]).toEqual(SPEC_B);
  });

  it("restores the exact instance when the same content is already open elsewhere", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-restore-duplicate", "Duplicate");
    store.openTileInTab(tabId, SPEC_A);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    // Explicit-pane opens intentionally bypass content dedup and mint another
    // instance for the same content id.
    store.openTileInPane(tabId, paneId, SPEC_A, {
      mode: "permanent",
      index: null,
    });
    const withDuplicate = requirePane(requireCanvas(tabId), paneId);
    const duplicateInstanceId = withDuplicate.tabInstanceIds.find(
      (instanceId) => instanceId !== SPEC_A.instanceId,
    );
    if (duplicateInstanceId === undefined) {
      throw new Error("expected duplicate content instance");
    }
    store.closeCanvasTab(tabId, paneId, SPEC_A.instanceId);

    const preserved =
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ];
    if (preserved === undefined) throw new Error("expected cached payload");
    store.restoreClosedTilePreview(tabId, paneId, preserved.node);

    const canvas = requireCanvas(tabId);
    const pane = requirePane(canvas, paneId);
    expect(pane.tabInstanceIds).toContain(duplicateInstanceId);
    expect(pane.tabInstanceIds).toContain(SPEC_A.instanceId);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(pane.previewTabId).toBe(SPEC_A.instanceId);
    expect(canvas.tilesByInstanceId[duplicateInstanceId]?.id).toBe(SPEC_A.id);
    expect(canvas.tilesByInstanceId[SPEC_A.instanceId]).toEqual(SPEC_A);
  });

  it("captures the evicted preview tile into the cache while restoring another", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-restore-evict", "Restore Evict");
    // A pinned permanent tile plus SPEC_A as the current preview.
    store.openTileInTab(tabId, {
      id: "art-pinned",
      instanceId: "inst-pinned",
      type: "spec",
      name: "Pinned",
      hostId: TEST_HOST_ID,
    });
    store.openTilePreviewInTab(tabId, SPEC_A);
    const paneId = requireCanvas(tabId).activePaneId;
    if (paneId === null) throw new Error("expected pane");

    store.restoreClosedTilePreview(tabId, paneId, SPEC_B);

    // SPEC_A (the prior preview) was evicted and captured; SPEC_B is live.
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        SPEC_A.instanceId
      ]?.node,
    ).toEqual(SPEC_A);
    const canvas = requireCanvas(tabId);
    expect(canvas.tilesByInstanceId[SPEC_A.instanceId]).toBeUndefined();
    expect(canvas.tilesByInstanceId[SPEC_B.instanceId]).toEqual(SPEC_B);
  });
});

/**
 * The 5 mechanism pins in chat-messages.test.tsx prove the
 * handoff registry works; the tear-off instanceId pin above proves MOVE
 * semantics. These wiring tests pin that EACH of the 9 structural action
 * creators calls `flushChatTabViewportHandoff` with the correct instanceId
 * set, from PRE-mutation tree state, and that the sibling paths that must
 * NOT remount anything skip the flush (or flush `[]` for the dissolve
 * predictor's no-op).
 */
function spyOnFlushChatTabViewportHandoff() {
  return vi.spyOn(chatTabViewportHandoff, "flushChatTabViewportHandoff");
}

describe("ticket 20: pre-structural-mutation viewport handoff wiring", () => {
  let flushSpy: Mock<(instanceIds: ReadonlyArray<string>) => void>;

  beforeEach(() => {
    flushSpy = spyOnFlushChatTabViewportHandoff();
  });

  /** Seed a header tab with the given canvas already in place. */
  function seedHeaderTab(
    tabId: string,
    canvas: EpicCanvasState,
    epicId: string,
  ): void {
    useEpicCanvasStore.setState({
      tabsById: {
        [tabId]: { tabId, epicId, name: "Ticket 20" },
      },
      canvasByTabId: { [tabId]: canvas },
      openTabOrder: [tabId],
      activeTabId: tabId,
      mostRecentTabIdByEpicId: { [epicId]: tabId },
    });
  }

  /** Two-pane horizontal split: left holds A+B, right holds C. */
  function twoPaneSplitCanvas(): EpicCanvasState {
    return {
      activePaneId: "pane-left",
      root: {
        kind: "group",
        id: "split-2",
        direction: "horizontal",
        children: [
          {
            kind: "pane",
            id: "pane-left",
            tabInstanceIds: [SPEC_A.instanceId, SPEC_B.instanceId],
            activeTabId: SPEC_A.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_A.instanceId, SPEC_B.instanceId],
          },
          {
            kind: "pane",
            id: "pane-right",
            tabInstanceIds: [SPEC_C.instanceId],
            activeTabId: SPEC_C.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_C.instanceId],
          },
        ],
      },
      tilesByInstanceId: {
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
        [SPEC_C.instanceId]: SPEC_C,
      },
      sizesByGroupId: { "split-2": [0.5, 0.5] },
    };
  }

  /**
   * Nested dissolve fixture: closing `pane-gone` promotes a 2-pane survivor
   * group (the mounts=3/unmounts=2 case). Active tabs: B and C survive.
   */
  function nestedSurvivorDissolveCanvas(): EpicCanvasState {
    return {
      activePaneId: "pane-gone",
      root: {
        kind: "group",
        id: "split-outer",
        direction: "horizontal",
        children: [
          {
            kind: "pane",
            id: "pane-gone",
            tabInstanceIds: [SPEC_A.instanceId],
            activeTabId: SPEC_A.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_A.instanceId],
          },
          {
            kind: "group",
            id: "split-survivor",
            direction: "vertical",
            children: [
              {
                kind: "pane",
                id: "pane-keep-1",
                tabInstanceIds: [SPEC_B.instanceId],
                activeTabId: SPEC_B.instanceId,
                previewTabId: null,
                activationHistory: [SPEC_B.instanceId],
              },
              {
                kind: "pane",
                id: "pane-keep-2",
                tabInstanceIds: [SPEC_C.instanceId],
                activeTabId: SPEC_C.instanceId,
                previewTabId: null,
                activationHistory: [SPEC_C.instanceId],
              },
            ],
          },
        ],
      },
      tilesByInstanceId: {
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
        [SPEC_C.instanceId]: SPEC_C,
      },
      sizesByGroupId: {
        "split-outer": [0.5, 0.5],
        "split-survivor": [0.5, 0.5],
      },
    };
  }

  /** Three flat sibling panes - removing one does NOT dissolve. */
  function threePaneFlatCanvas(): EpicCanvasState {
    return {
      activePaneId: "pane-a",
      root: {
        kind: "group",
        id: "split-3",
        direction: "horizontal",
        children: [
          {
            kind: "pane",
            id: "pane-a",
            tabInstanceIds: [SPEC_A.instanceId],
            activeTabId: SPEC_A.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_A.instanceId],
          },
          {
            kind: "pane",
            id: "pane-b",
            tabInstanceIds: [SPEC_B.instanceId],
            activeTabId: SPEC_B.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_B.instanceId],
          },
          {
            kind: "pane",
            id: "pane-c",
            tabInstanceIds: [SPEC_C.instanceId],
            activeTabId: SPEC_C.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_C.instanceId],
          },
        ],
      },
      tilesByInstanceId: {
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
        [SPEC_C.instanceId]: SPEC_C,
      },
      sizesByGroupId: { "split-3": [1 / 3, 1 / 3, 1 / 3] },
    };
  }

  /** Bare single-pane root with one tile (tear-off / wrap targets). */
  function singlePaneCanvas(node: EpicCanvasTileRef): EpicCanvasState {
    return {
      activePaneId: "pane-root",
      root: {
        kind: "pane",
        id: "pane-root",
        tabInstanceIds: [node.instanceId],
        activeTabId: node.instanceId,
        previewTabId: null,
        activationHistory: [node.instanceId],
      },
      tilesByInstanceId: { [node.instanceId]: node },
      sizesByGroupId: {},
    };
  }

  /**
   * Two panes where the target's painted tab must be resolved from its first
   * live tab because activeTabId is absent or stale. The source keeps a second
   * tab so splitPaneWithTab does not add a dissolve-survivor target that could
   * mask the target-pane assertion.
   */
  function fallbackActiveSplitCanvas(
    targetActiveTabId: string | null,
  ): EpicCanvasState {
    return {
      activePaneId: "pane-left",
      root: {
        kind: "group",
        id: "split-fallback-active",
        direction: "horizontal",
        children: [
          {
            kind: "pane",
            id: "pane-left",
            tabInstanceIds: [SPEC_A.instanceId, SPEC_B.instanceId],
            activeTabId: targetActiveTabId,
            previewTabId: null,
            activationHistory: [SPEC_A.instanceId, SPEC_B.instanceId],
          },
          {
            kind: "pane",
            id: "pane-right",
            tabInstanceIds: [SPEC_C.instanceId, CHAT_A.instanceId],
            activeTabId: SPEC_C.instanceId,
            previewTabId: null,
            activationHistory: [SPEC_C.instanceId, CHAT_A.instanceId],
          },
        ],
      },
      tilesByInstanceId: {
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
        [SPEC_C.instanceId]: SPEC_C,
        [CHAT_A.instanceId]: CHAT_A,
      },
      sizesByGroupId: { "split-fallback-active": [0.5, 0.5] },
    };
  }

  /**
   * When the flush fires, the pre-mutation tree must still be intact - i.e.
   * the action creator called it BEFORE its own `set()`. The spy records the
   * call either way; this implementation only asserts timing.
   */
  function withPreMutationCheck(
    tabId: string,
    paneThatMustStillExist: string,
  ): void {
    flushSpy.mockImplementation(() => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      expect(canvas).toBeDefined();
      if (canvas === undefined) return;
      expect(findPaneById(canvas.root, paneThatMustStillExist)).not.toBeNull();
    });
  }

  // ---- moveTabOnTabStrip ------------------------------------------------

  it("moveTabOnTabStrip: cross-pane move flushes the dragged tab (and not a no-op sibling)", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-left");

    useEpicCanvasStore.getState().moveTabOnTabStrip("tab-1", {
      sourcePaneId: "pane-left",
      tabId: SPEC_B.instanceId,
      targetPaneId: "pane-right",
      targetIndex: 0,
    });

    // SPEC_B was not the only tab in pane-left, so no dissolve targets.
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_B.instanceId]);
  });

  it("moveTabOnTabStrip: cross-pane move of a pane's last tab also flushes dissolve survivors", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-right");

    useEpicCanvasStore.getState().moveTabOnTabStrip("tab-1", {
      sourcePaneId: "pane-right",
      tabId: SPEC_C.instanceId,
      targetPaneId: "pane-left",
      targetIndex: 0,
    });

    expect(flushSpy).toHaveBeenCalledTimes(1);
    // Dragged tab + dissolve survivor (left pane's active tab is SPEC_A).
    expect(flushSpy.mock.calls[0]?.[0]).toEqual([
      SPEC_C.instanceId,
      SPEC_A.instanceId,
    ]);
  });

  it("moveTabOnTabStrip: same-pane reorder does NOT flush (no remount)", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");

    useEpicCanvasStore.getState().moveTabOnTabStrip("tab-1", {
      sourcePaneId: "pane-left",
      tabId: SPEC_B.instanceId,
      targetPaneId: "pane-left",
      targetIndex: 0,
    });

    expect(flushSpy).not.toHaveBeenCalled();
  });

  // ---- insertNodeOnTabStrip ---------------------------------------------

  it("insertNodeOnTabStrip: cross-pane re-insert of an already-open node flushes it", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-right");

    // SPEC_C is already open in pane-right; inserting it onto pane-left is a
    // cross-pane move via findPaneTabByContentId.
    useEpicCanvasStore
      .getState()
      .insertNodeOnTabStrip("tab-1", "pane-left", 0, SPEC_C);

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy.mock.calls[0]?.[0]).toEqual([
      SPEC_C.instanceId,
      SPEC_A.instanceId, // dissolve of emptied pane-right
    ]);
  });

  it("insertNodeOnTabStrip: brand-new node does NOT flush (no existing mount to move)", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");

    useEpicCanvasStore
      .getState()
      .insertNodeOnTabStrip("tab-1", "pane-left", 0, CHAT_A);

    expect(flushSpy).not.toHaveBeenCalled();
  });

  // ---- splitPaneWithNode ------------------------------------------------

  it("splitPaneWithNode: flushes the target pane's active tab (wrap or flat)", () => {
    seedHeaderTab("tab-1", singlePaneCanvas(SPEC_A), "epic-t20");
    withPreMutationCheck("tab-1", "pane-root");

    // Bare root + edge split always wraps the target.
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode("tab-1", "pane-root", "right", SPEC_B);

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  /**
   * `splitPaneAtEdge`
   * resolves a `node` source whose content is ALREADY OPEN elsewhere into a
   * `tab`-kind cross-pane MOVE before doing anything else - the same
   * "already open" resolution `insertNodeOnTabStrip` performs - but this
   * production creator only flushed the target pane's active tab, missing
   * the moved instance and its source-pane dissolve survivors entirely.
   * Mutation-verified: reverting the `existing`/dissolve branch (leaving
   * only the target-active flush) drops `SPEC_B.instanceId` and
   * `SPEC_C.instanceId` from the flushed set - red.
   */
  it(
    "splitPaneWithNode: existing-node edge split (already open elsewhere) " +
      "flushes the moved instance, target active, AND its source-pane dissolve survivor",
    () => {
      seedHeaderTab("tab-1", nestedSurvivorDissolveCanvas(), "epic-t20");
      withPreMutationCheck("tab-1", "pane-keep-1");

      // SPEC_B is already open (as the only tab) in the nested pane-keep-1,
      // sibling to pane-keep-2 (SPEC_C) under split-survivor. Edge-splitting
      // it onto the UNRELATED pane-gone (SPEC_A) resolves internally to a
      // cross-pane tab move: the moved tab (B) always lands in a brand-new
      // pane, the target (A) may wrap, and pane-keep-1 emptying dissolves
      // split-survivor, promoting pane-keep-2 (C) to a new ancestor.
      useEpicCanvasStore
        .getState()
        .splitPaneWithNode("tab-1", "pane-gone", "right", SPEC_B);

      expect(flushSpy).toHaveBeenCalledTimes(1);
      const flushed = flushSpy.mock.calls[0]?.[0] ?? [];
      expect(flushed).toContain(SPEC_A.instanceId); // target active
      expect(flushed).toContain(SPEC_B.instanceId); // moved instance
      expect(flushed).toContain(SPEC_C.instanceId); // dissolve survivor
    },
  );

  it("splitPaneWithNode: brand-new node does NOT trigger the existing-node move flush", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");

    useEpicCanvasStore
      .getState()
      .splitPaneWithNode("tab-1", "pane-left", "right", CHAT_A);

    // Only the target-pane active-tab (wrap-risk) flush fires - no moved
    // instance or dissolve survivor, since CHAT_A was not open anywhere.
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  // ---- splitPaneWithTab -------------------------------------------------

  it("splitPaneWithTab: flushes the dragged tab + target active + dissolve survivors", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-right");

    // Drag SPEC_C (only tab in pane-right) onto an edge of pane-left →
    // remounts the dragged tab, may wrap pane-left (its active is A), and
    // dissolves pane-right's parent (survivor is pane-left → A again).
    useEpicCanvasStore.getState().splitPaneWithTab("tab-1", {
      sourcePaneId: "pane-right",
      tabId: SPEC_C.instanceId,
      targetPaneId: "pane-left",
      position: "bottom", // cross-axis wrap of pane-left
    });

    expect(flushSpy).toHaveBeenCalledTimes(1);
    const flushed = flushSpy.mock.calls[0]?.[0] ?? [];
    expect(flushed).toContain(SPEC_C.instanceId); // dragged
    expect(flushed).toContain(SPEC_A.instanceId); // target active (+ dissolve)
  });

  it("splitPaneWithTab: same-pane edge split still flushes the dragged tab", () => {
    // Dragging a non-last tab from pane-left onto an edge of the same pane:
    // still creates a brand-new pane for the dragged tab → remounts it.
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");

    useEpicCanvasStore.getState().splitPaneWithTab("tab-1", {
      sourcePaneId: "pane-left",
      tabId: SPEC_B.instanceId,
      targetPaneId: "pane-left",
      position: "bottom",
    });

    expect(flushSpy).toHaveBeenCalledTimes(1);
    const flushed = flushSpy.mock.calls[0]?.[0] ?? [];
    expect(flushed).toContain(SPEC_B.instanceId);
    expect(flushed).toContain(SPEC_A.instanceId); // target active
    // sourcePane was not emptied (A remains) and source===target, so no dissolve.
    expect(flushed).toHaveLength(2);
  });

  const newSplitNode: EpicCanvasTileRef = {
    ...CHAT_A,
    id: "chat-new-split-node",
    instanceId: "inst-chat-new-split-node",
    name: "New split chat",
  };
  const fallbackActiveCases: ReadonlyArray<{
    activeCase: string;
    activeTabId: string | null;
  }> = [
    { activeCase: "null activeTabId", activeTabId: null },
    { activeCase: "stale activeTabId", activeTabId: "inst-stale-active" },
  ];
  const splitTargetCases: ReadonlyArray<{
    entryPoint: string;
    expected: ReadonlyArray<string>;
    invoke: (tabId: string) => void;
  }> = [
    {
      entryPoint: "splitPaneWithNode",
      expected: [SPEC_A.instanceId],
      invoke: (tabId) => {
        useEpicCanvasStore
          .getState()
          .splitPaneWithNode(tabId, "pane-left", "bottom", newSplitNode);
      },
    },
    {
      entryPoint: "splitPaneWithTab",
      expected: [SPEC_C.instanceId, SPEC_A.instanceId],
      invoke: (tabId) => {
        useEpicCanvasStore.getState().splitPaneWithTab(tabId, {
          sourcePaneId: "pane-right",
          tabId: SPEC_C.instanceId,
          targetPaneId: "pane-left",
          position: "bottom",
        });
      },
    },
    {
      entryPoint: "splitPaneEmptyInTab",
      expected: [SPEC_A.instanceId],
      invoke: (tabId) => {
        useEpicCanvasStore
          .getState()
          .splitPaneEmptyInTab(tabId, "pane-left", "vertical");
      },
    },
  ];
  const fallbackSplitTargetCases = fallbackActiveCases.flatMap((activeCase) =>
    splitTargetCases.map((splitCase) => ({ ...activeCase, ...splitCase })),
  );

  it.each(fallbackSplitTargetCases)(
    "$entryPoint flushes the painted first tab for a $activeCase target",
    ({ activeTabId, expected, invoke }) => {
      seedHeaderTab(
        "tab-fallback-active",
        fallbackActiveSplitCanvas(activeTabId),
        "epic-t20",
      );

      invoke("tab-fallback-active");

      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(flushSpy).toHaveBeenCalledWith(expected);
    },
  );

  // ---- splitPaneEmptyInTab ----------------------------------------------

  it("splitPaneEmptyInTab: flushes the target pane's active tab", () => {
    seedHeaderTab("tab-1", singlePaneCanvas(SPEC_A), "epic-t20");
    withPreMutationCheck("tab-1", "pane-root");

    useEpicCanvasStore
      .getState()
      .splitPaneEmptyInTab("tab-1", "pane-root", "horizontal");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  // ---- closeCanvasTab ---------------------------------------------------

  it("closeCanvasTab: last-tab close that dissolves flushes survivor actives", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-right");

    useEpicCanvasStore
      .getState()
      .closeCanvasTab("tab-1", "pane-right", SPEC_C.instanceId);

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  it("closeCanvasTab: non-last-tab close does NOT flush (pane stays, no dissolve)", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");

    useEpicCanvasStore
      .getState()
      .closeCanvasTab("tab-1", "pane-left", SPEC_B.instanceId);

    expect(flushSpy).not.toHaveBeenCalled();
  });

  it("closeCanvasTab: last-tab close with >2 siblings flushes [] (no dissolve remount)", () => {
    seedHeaderTab("tab-1", threePaneFlatCanvas(), "epic-t20");

    useEpicCanvasStore
      .getState()
      .closeCanvasTab("tab-1", "pane-a", SPEC_A.instanceId);

    // Still called (last-tab path), but dissolve predictor returns [].
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([]);
  });

  // ---- closeAllCanvasTabs -----------------------------------------------

  it("closeAllCanvasTabs: dissolve flushes survivor actives", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-right");

    useEpicCanvasStore.getState().closeAllCanvasTabs("tab-1", "pane-right");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  it("closeAllCanvasTabs: >2 siblings flushes [] (no dissolve)", () => {
    seedHeaderTab("tab-1", threePaneFlatCanvas(), "epic-t20");

    useEpicCanvasStore.getState().closeAllCanvasTabs("tab-1", "pane-a");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([]);
  });

  // ---- closeCanvasPane --------------------------------------------------

  it("closeCanvasPane: dissolve flushes survivor actives", () => {
    seedHeaderTab("tab-1", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-left");

    useEpicCanvasStore.getState().closeCanvasPane("tab-1", "pane-left");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_C.instanceId]);
  });

  it("closeCanvasPane: >2 siblings flushes [] (no dissolve remount)", () => {
    seedHeaderTab("tab-1", threePaneFlatCanvas(), "epic-t20");

    useEpicCanvasStore.getState().closeCanvasPane("tab-1", "pane-b");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([]);
  });

  it("closeCanvasPane: multi-pane promoted survivor flushes EVERY descendant active tab", () => {
    seedHeaderTab("tab-1", nestedSurvivorDissolveCanvas(), "epic-t20");
    withPreMutationCheck("tab-1", "pane-gone");

    useEpicCanvasStore.getState().closeCanvasPane("tab-1", "pane-gone");

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([
      SPEC_B.instanceId,
      SPEC_C.instanceId,
    ]);
  });

  // ---- tearOffTabIntoNewHeaderTab ---------------------------------------

  it("tearOffTabIntoNewHeaderTab: always flushes the torn-off tile instanceId", () => {
    // Two tabs in one pane: tear-off does not dissolve a sibling pane.
    const canvas: EpicCanvasState = {
      activePaneId: "pane-root",
      root: {
        kind: "pane",
        id: "pane-root",
        tabInstanceIds: [SPEC_A.instanceId, SPEC_B.instanceId],
        activeTabId: SPEC_A.instanceId,
        previewTabId: null,
        activationHistory: [SPEC_A.instanceId, SPEC_B.instanceId],
      },
      tilesByInstanceId: {
        [SPEC_A.instanceId]: SPEC_A,
        [SPEC_B.instanceId]: SPEC_B,
      },
      sizesByGroupId: {},
    };
    seedHeaderTab("tab-src", canvas, "epic-t20");
    withPreMutationCheck("tab-src", "pane-root");

    const newTabId = useEpicCanvasStore.getState().tearOffTabIntoNewHeaderTab({
      sourceTabId: "tab-src",
      sourcePaneId: "pane-root",
      sourceTileTabId: SPEC_A.instanceId,
      insertIndex: 1,
    });
    expect(newTabId).not.toBeNull();

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).toHaveBeenCalledWith([SPEC_A.instanceId]);
  });

  it("tearOffTabIntoNewHeaderTab: only-tab tear-off also flushes dissolve survivors", () => {
    seedHeaderTab("tab-src", twoPaneSplitCanvas(), "epic-t20");
    withPreMutationCheck("tab-src", "pane-right");

    const newTabId = useEpicCanvasStore.getState().tearOffTabIntoNewHeaderTab({
      sourceTabId: "tab-src",
      sourcePaneId: "pane-right",
      sourceTileTabId: SPEC_C.instanceId,
      insertIndex: 1,
    });
    expect(newTabId).not.toBeNull();

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy.mock.calls[0]?.[0]).toEqual([
      SPEC_C.instanceId,
      SPEC_A.instanceId,
    ]);
  });

  it("a failed viewport capture cannot abort remaining captures or the structural mutation", () => {
    const throwingChat: EpicCanvasTileRef = {
      ...CHAT_A,
      id: "chat-capture-throws",
      instanceId: "inst-chat-capture-throws",
      name: "Throwing capture",
    };
    const healthyChat: EpicCanvasTileRef = {
      ...CHAT_A,
      id: "chat-capture-healthy",
      instanceId: "inst-chat-capture-healthy",
      name: "Healthy capture",
    };
    const identity: ChatTabPersistenceIdentity = {
      epicId: "epic-t20",
      chatId: throwingChat.id,
      tileInstanceId: throwingChat.instanceId,
    };
    evictChatTabState([identity.tileInstanceId]);
    evictChatTabStateForChat(identity);
    onTestFinished(() => {
      evictChatTabState([identity.tileInstanceId]);
      evictChatTabStateForChat(identity);
    });

    seedHeaderTab(
      "tab-capture-isolation",
      {
        activePaneId: "pane-gone",
        root: {
          kind: "group",
          id: "split-outer",
          direction: "horizontal",
          children: [
            {
              kind: "pane",
              id: "pane-gone",
              tabInstanceIds: [SPEC_A.instanceId],
              activeTabId: SPEC_A.instanceId,
              previewTabId: null,
              activationHistory: [SPEC_A.instanceId],
            },
            {
              kind: "group",
              id: "split-survivor",
              direction: "vertical",
              children: [
                {
                  kind: "pane",
                  id: "pane-throwing",
                  tabInstanceIds: [throwingChat.instanceId],
                  activeTabId: throwingChat.instanceId,
                  previewTabId: null,
                  activationHistory: [throwingChat.instanceId],
                },
                {
                  kind: "pane",
                  id: "pane-healthy",
                  tabInstanceIds: [healthyChat.instanceId],
                  activeTabId: healthyChat.instanceId,
                  previewTabId: null,
                  activationHistory: [healthyChat.instanceId],
                },
              ],
            },
          ],
        },
        tilesByInstanceId: {
          [SPEC_A.instanceId]: SPEC_A,
          [throwingChat.instanceId]: throwingChat,
          [healthyChat.instanceId]: healthyChat,
        },
        sizesByGroupId: {
          "split-outer": [0.5, 0.5],
          "split-survivor": [0.5, 0.5],
        },
      },
      "epic-t20",
    );

    const captureFailure = new Error("capture failed");
    const unregisterThrowing =
      chatTabViewportHandoff.registerChatTabViewportCapture(
        throwingChat.instanceId,
        () => {
          throw captureFailure;
        },
        {
          viewKey: throwingChat.instanceId,
          contentKey: null,
          deletionKey: null,
          epicId: "epic-t20",
          hostId: throwingChat.hostId,
          durability: "renderer-live",
        },
      );
    onTestFinished(unregisterThrowing);
    const healthyCapture = vi.fn();
    const unregisterHealthy =
      chatTabViewportHandoff.registerChatTabViewportCapture(
        healthyChat.instanceId,
        healthyCapture,
        {
          viewKey: healthyChat.instanceId,
          contentKey: null,
          deletionKey: null,
          epicId: "epic-t20",
          hostId: healthyChat.hostId,
          durability: "renderer-live",
        },
      );
    onTestFinished(unregisterHealthy);
    const logError = vi.spyOn(appLogger, "error").mockImplementation(() => {});

    expect(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasPane("tab-capture-isolation", "pane-gone");
    }).not.toThrow();

    expect(healthyCapture).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith(
      "reading position capture failed during structural handoff",
      { viewKey: throwingChat.instanceId },
      captureFailure,
    );
    expect(
      findPaneById(requireCanvas("tab-capture-isolation").root, "pane-gone"),
    ).toBeNull();
    expect(peekSavedChatTabState(identity) !== null).toBe(false);
    expect(restoreChatTabState(identity, [])).toEqual({
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    });
  });
});

describe("a task's reserved tab record", () => {
  function persistedTabIds(): readonly string[] {
    const raw = window.localStorage.getItem(epicCanvasKey(null));
    if (raw === null) throw new Error("expected persisted canvas state");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.state))
      throw new Error("expected persisted state record");
    const { tabsById, canvasByTabId } = parsed.state;
    if (!isRecord(tabsById) || !isRecord(canvasByTabId))
      throw new Error("expected persisted tab records");
    return [...Object.keys(tabsById), ...Object.keys(canvasByTabId)];
  }

  it("is readable by tab id but not open, and refuses an id that is taken or open", () => {
    const store = useEpicCanvasStore.getState();
    const claim = prepareGuardedEpicTab("reserved-tab", "epic-r", undefined);

    expect(store.reserveEpicTab(claim)).toBe(true);
    const state = useEpicCanvasStore.getState();
    expect(state.tabsById["reserved-tab"]).toBe(claim.tab);
    expect(state.canvasByTabId["reserved-tab"]).toBe(claim.canvas);
    expect(state.openTabOrder).not.toContain("reserved-tab");

    expect(
      store.reserveEpicTab(
        prepareGuardedEpicTab("reserved-tab", "epic-r", undefined),
      ),
    ).toBe(false);
    const openId = store.openEpicTab("epic-open", "Open");
    expect(
      store.reserveEpicTab(
        prepareGuardedEpicTab(openId, "epic-open", undefined),
      ),
    ).toBe(false);
  });

  it("is left out of the persisted state until adopted", () => {
    const store = useEpicCanvasStore.getState();
    const claim = prepareGuardedEpicTab("reserved-tab", "epic-r", undefined);
    store.openEpicTab("epic-other", "Other");
    store.reserveEpicTab(claim);

    expect(persistedTabIds()).not.toContain("reserved-tab");

    expect(store.adoptReservedEpicTab(claim.tab)).toBe(true);
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(
      "reserved-tab",
    );
    expect(persistedTabIds()).toContain("reserved-tab");
  });

  it("is adopted only as the exact reserved record, and only once", () => {
    const store = useEpicCanvasStore.getState();
    const claim = prepareGuardedEpicTab("reserved-tab", "epic-r", undefined);
    store.reserveEpicTab(claim);

    expect(store.adoptReservedEpicTab({ ...claim.tab, name: "Impostor" })).toBe(
      false,
    );
    expect(store.adoptReservedEpicTab(claim.tab)).toBe(true);
    expect(store.adoptReservedEpicTab(claim.tab)).toBe(false);
    expect(
      useEpicCanvasStore
        .getState()
        .openTabOrder.filter((id) => id === "reserved-tab"),
    ).toHaveLength(1);
  });

  it("is released with its canvas, and an opened record is not", () => {
    const store = useEpicCanvasStore.getState();
    const claim = prepareGuardedEpicTab("reserved-tab", "epic-r", undefined);
    store.reserveEpicTab(claim);

    expect(store.releaseReservedEpicTab(claim.tab)).toBe(true);
    const released = useEpicCanvasStore.getState();
    expect(released.tabsById["reserved-tab"]).toBeUndefined();
    expect(released.canvasByTabId["reserved-tab"]).toBeUndefined();

    const opened = prepareGuardedEpicTab("opened-tab", "epic-o", undefined);
    store.reserveEpicTab(opened);
    store.adoptReservedEpicTab(opened.tab);
    expect(store.releaseReservedEpicTab(opened.tab)).toBe(false);
    expect(useEpicCanvasStore.getState().tabsById["opened-tab"]).toBe(
      opened.tab,
    );
  });
});

describe("a tab's modal canvas", () => {
  function openInModal(tabId: string, node: EpicCanvasTileRef): void {
    useEpicCanvasStore
      .getState()
      .placeTileInModalFromSource(tabId, node, SOURCE, undefined);
  }

  function shownInModal(tabId: string) {
    const view = tileModalView(
      useEpicCanvasStore.getState().modalCanvasByTabId[tabId],
    );
    if (view === null) throw new Error("expected an open modal");
    return view;
  }

  it("has its tile closed when the tile's host goes", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-modal-host", "Modal");
    store.openTileInTab(tabId, SPEC_A);
    openInModal(tabId, { ...SPEC_B, hostId: "host-leaving" });
    const canvas = requireCanvas(tabId);

    const closed = useEpicCanvasStore
      .getState()
      .closeTilesOnHosts(new Set(["host-leaving"]));

    expect(closed).toBe(1);
    expect(
      useEpicCanvasStore.getState().modalCanvasByTabId[tabId],
    ).toBeUndefined();
    expect(requireCanvas(tabId)).toBe(canvas);
  });

  it("has its terminal renamed without replacing the tabs' canvases", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-modal-rename", "Modal");
    store.openTileInTab(tabId, SPEC_A);
    openInModal(tabId, {
      id: "terminal-modal",
      instanceId: "inst-terminal-modal",
      type: "terminal",
      name: "shell",
      hostId: TEST_HOST_ID,
      titleSource: "default",
      cwd: "/repo",
    });
    const canvases = useEpicCanvasStore.getState().canvasByTabId;

    useEpicCanvasStore
      .getState()
      .updateTerminalNameSnapshots(TEST_HOST_ID, "terminal-modal", "build");

    expect(shownInModal(tabId).tile.name).toBe("build");
    expect(useEpicCanvasStore.getState().canvasByTabId).toBe(canvases);
  });

  it.each([
    [
      "discardTabState",
      (tabId: string): void => {
        useEpicCanvasStore.getState().discardTabState(tabId);
      },
    ],
    [
      "discardGuardedEpicTab",
      (tabId: string): void => {
        useEpicCanvasStore.getState().discardGuardedEpicTab({
          tab: requireTab(tabId),
          canvas: requireCanvas(tabId),
        });
      },
    ],
  ])("goes with its tab on %s", (_name, discard) => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-modal-discard", "Modal");
    openInModal(tabId, SPEC_A);

    discard(tabId);

    expect(useEpicCanvasStore.getState().tabsById[tabId]).toBeUndefined();
    expect(
      useEpicCanvasStore.getState().modalCanvasByTabId[tabId],
    ).toBeUndefined();
  });

  it("switches its active tile when a tab of its pane is chosen", () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-modal-switch", "Modal");
    openInModal(tabId, SPEC_A);
    const first = shownInModal(tabId);
    openInModal(tabId, SPEC_B);

    useEpicCanvasStore
      .getState()
      .setActiveTileTab(tabId, first.paneId, first.tile.instanceId);

    expect(shownInModal(tabId).tile.id).toBe(SPEC_A.id);
  });
});
