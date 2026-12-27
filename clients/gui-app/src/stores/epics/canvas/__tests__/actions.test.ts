import { describe, expect, it } from "vitest";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import {
  adoptHostTerminalProjection,
  closeAllTabs,
  closeOtherTabs,
  closePane,
  closeRightTabs,
  closeTab,
  ensureEmptyCanvasPane,
  paneTabRefs,
  cloneEpicCanvasState,
  dropOnTabStrip,
  findActiveGitFileDiffTile,
  findAddressTile,
  findPaneTabForRef,
  findPaneTabByContentId,
  openBlankTabInPane,
  openTile,
  openTileInBotsPane,
  openTileInSidePane,
  placeTile,
  placeTileInBackgroundTab,
  placeTileInPane,
  promotePreview,
  restorePreview,
  renameArtifact,
  replaceTab,
  resizeSplit,
  setActivePane,
  setActiveTab,
  splitPaneAtEdge,
  splitPaneEmpty,
  rebindPendingBrowserTile,
  toggleGitDiffBundleFileCollapsed,
  toggleSnapshotDiffBundleFileCollapsed,
  updateBrowserTileViewportPreset,
  updateGitDiffTileView,
  withLegacyTaskPaneRoles,
} from "@/stores/epics/canvas/actions";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import {
  collectPanes,
  findPaneById,
  getTreeDepth,
} from "@/stores/epics/canvas/tile-tree";
import { MAX_TREE_DEPTH } from "@/stores/epics/canvas/tile-tree-constants";
import type { TilePane, TilePaneRole } from "@/stores/epics/canvas/tile-tree";
import type {
  BrowserSessionTileRef,
  EpicCanvasState,
  EpicArtifactRef,
  EpicCanvasTileRef,
  EpicNodeRef,
  GitDiffTileRef,
} from "@/stores/epics/canvas/types";
import {
  isBlankTileRef,
  makeOpenableNodeRef,
} from "@/stores/epics/canvas/types";
import {
  GIT_BUNDLE_CHANGES,
  GIT_FILE_A,
  GIT_FILE_A_DUP,
  GIT_FILE_B,
  CHAT_A,
  SNAPSHOT_BUNDLE_CHANGES,
  SPEC_A,
  SPEC_B,
  SPEC_C,
  TEST_HOST_ID,
  asPane,
  expectCanvasInvariants,
  paneLayout,
  paneTabIds,
  rootGroup,
  rootPane,
} from "./canvas-test-fixtures";
import { makeManagedCommandOutputTileRef } from "@/stores/epics/canvas/tile-schema/managed-command-output-tile";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";

/** Permanent (pinned) open - `openTile` with `preview: false`. */
function openPinned(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
): EpicCanvasState {
  return openTile(state, node, false, null);
}

/** Preview open - `openTile` with `preview: true`. */
function openPreview(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
): EpicCanvasState {
  return openTile(state, node, true, null);
}

/** Max depth of the tree under `state.root` (a bare pane is depth 1). */
function getTreeDepthOf(state: EpicCanvasState): number {
  function depth(node: NonNullable<EpicCanvasState["root"]>): number {
    if (node.kind === "pane") return 1;
    return 1 + Math.max(...node.children.map((child) => depth(child)));
  }
  return state.root === null ? 0 : depth(state.root);
}

function paneById(state: EpicCanvasState, paneId: string) {
  const pane = findPaneById(state.root, paneId);
  if (pane === null) throw new Error(`expected pane ${paneId}`);
  return pane;
}

function activationContentIds(
  state: EpicCanvasState,
  pane: TilePane,
): ReadonlyArray<string> {
  return pane.activationHistory.map((instanceId) => {
    const ref = state.tilesByInstanceId[instanceId];
    if (ref === undefined) {
      throw new Error(`missing tile payload for ${instanceId}`);
    }
    return ref.id;
  });
}

describe("openTile (pinned open)", () => {
  it("seeds a root pane when canvas is empty", () => {
    const next = openPinned(createEmptyCanvas(), SPEC_A);
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(1);
    expect(paneTabRefs(next, pane)[0]).toEqual(SPEC_A);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(next.activePaneId).toBe(pane.id);
    expectCanvasInvariants(next);
  });

  it("appends to active pane as permanent tab", () => {
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);
    const next = openPinned(seeded, SPEC_B);
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.previewTabId).toBeNull();
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_B.id, SPEC_A.id]);
    expectCanvasInvariants(next);
  });

  it("fills an active blank 'New tab' in place instead of stacking beside it", () => {
    // Repro for the terminal-agent "phantom New tab": a fresh epic seeds a
    // blank "New tab" placeholder (EmptyEpicBlankRoot) while the agent tile is
    // still loading; when the agent tile then opens via `openTile`, it must
    // REPLACE the active blank rather than append a second tab - matching
    // `openTileInPane`'s fill-in-place semantics (browser new-tab behavior).
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    state = openBlankTabInPane(state, paneId);
    expect(rootPane(state).tabInstanceIds).toHaveLength(2);
    expect(isBlankTileRef(paneTabRefs(state, rootPane(state))[1])).toBe(true);

    state = openPinned(state, SPEC_B);
    const pane = rootPane(state);

    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(paneTabIds(state, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(isBlankTileRef(paneTabRefs(state, pane)[1])).toBe(false);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expectCanvasInvariants(state);
  });

  it("dedupes by focusing existing tab", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const beforeId = rootPane(state).id;
    const next = openPinned(state, SPEC_A);
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(pane.id).toBe(beforeId);
  });

  it("records an existing tab focus when the tab was only synthetically active", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = placeTileInBackgroundTab(state, SPEC_B).canvas;
    state = placeTileInBackgroundTab(state, SPEC_C).canvas;
    state = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "node",
      node: CHAT_A,
    });
    const targetPaneId = state.activePaneId;
    if (targetPaneId === null) throw new Error("expected target pane");
    state = dropOnTabStrip(
      state,
      {
        kind: "tab",
        sourcePaneId,
        tabId: SPEC_A.instanceId,
        node: SPEC_A,
      },
      targetPaneId,
      1,
    );
    expect(paneById(state, sourcePaneId).activationHistory).toEqual([]);

    const next = openPinned(state, SPEC_B);
    const sourcePane = paneById(next, sourcePaneId);

    expect(next.activePaneId).toBe(sourcePaneId);
    expect(sourcePane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(next, sourcePane)).toEqual([SPEC_B.id]);
    expectCanvasInvariants(next);
  });

  it("records a same-pane focus when the tab was only synthetically active", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = placeTileInBackgroundTab(state, SPEC_B).canvas;
    state = placeTileInBackgroundTab(state, SPEC_C).canvas;
    state = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "node",
      node: CHAT_A,
    });
    const targetPaneId = state.activePaneId;
    if (targetPaneId === null) throw new Error("expected target pane");
    state = dropOnTabStrip(
      state,
      {
        kind: "tab",
        sourcePaneId,
        tabId: SPEC_A.instanceId,
        node: SPEC_A,
      },
      targetPaneId,
      1,
    );
    state = setActivePane(state, sourcePaneId);
    const beforeRoot = state.root;
    expect(paneById(state, sourcePaneId).activeTabId).toBe(SPEC_B.instanceId);
    expect(paneById(state, sourcePaneId).activationHistory).toEqual([]);

    const next = openPinned(state, SPEC_B);
    const sourcePane = paneById(next, sourcePaneId);

    expect(next.root).not.toBe(beforeRoot);
    expect(next.activePaneId).toBe(sourcePaneId);
    expect(sourcePane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(next, sourcePane)).toEqual([SPEC_B.id]);
    expectCanvasInvariants(next);
  });
});

describe("openTileInBackgroundTab", () => {
  it("appends a tab without changing the active tab or pane", () => {
    // SPEC_A is open and focused; registering SPEC_B in the background (as the
    // setup-terminal driver does) must not steal focus from SPEC_A.
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);
    const next = placeTileInBackgroundTab(seeded, SPEC_B).canvas;
    const pane = rootPane(next);
    expect(paneTabIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id]);
    expect(next.activePaneId).toBe(pane.id);
    expectCanvasInvariants(next);
  });

  it("is idempotent for an already-open tile (no duplicate, focus untouched)", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B); // SPEC_B is now the active tab
    const next = placeTileInBackgroundTab(state, SPEC_A).canvas;
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
  });

  it("is a no-op on an empty canvas (does not seed a focused tab)", () => {
    const next = placeTileInBackgroundTab(createEmptyCanvas(), SPEC_A).canvas;
    expect(next.root).toBeNull();
  });
});

describe("openTile (preview open)", () => {
  it("opens as preview (italic) tab", () => {
    const next = openPreview(createEmptyCanvas(), SPEC_A);
    expect(rootPane(next).previewTabId).toBe(SPEC_A.instanceId);
  });

  it("replaces existing preview on next single-click, evicting the prior payload", () => {
    const a = openPreview(createEmptyCanvas(), SPEC_A);
    const b = openPreview(a, SPEC_B);
    const pane = rootPane(b);
    expect(pane.tabInstanceIds).toHaveLength(1);
    expect(pane.previewTabId).toBe(SPEC_B.instanceId);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(b, pane)).toEqual([SPEC_B.id]);
    // The evicted preview's payload is gone too.
    expect(b.tilesByInstanceId[SPEC_A.instanceId]).toBeUndefined();
    expectCanvasInvariants(b);
  });

  it("promotePreview clears previewTabId without touching root", () => {
    const a = openPreview(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(a).id;
    const promoted = promotePreview(a, paneId);
    expect(rootPane(promoted).previewTabId).toBeNull();
  });

  it("restorePreview puts back a promotion a cancelled drag should undo", () => {
    const a = openPreview(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(a).id;
    const previewTabId = rootPane(a).previewTabId;
    expect(previewTabId).not.toBeNull();
    const promoted = promotePreview(a, paneId);
    expect(rootPane(promoted).previewTabId).toBeNull();
    const restored = restorePreview(promoted, paneId, previewTabId ?? "");
    expect(rootPane(restored).previewTabId).toBe(previewTabId);
    expectCanvasInvariants(restored);
  });

  it("restorePreview refuses to resurrect a preview for a departed tab", () => {
    // A cancel must not conjure a preview slot pointing at a tile that is no
    // longer in the pane - that would be a residual of its own.
    const a = openPreview(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(a).id;
    const promoted = promotePreview(a, paneId);
    const restored = restorePreview(promoted, paneId, "not-in-this-pane");
    expect(rootPane(restored).previewTabId).toBeNull();
    expect(restored).toBe(promoted);
  });
});

describe("git diff tiles", () => {
  it("opens and dedupes by semantic identity, not random tile id", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    state = openPinned(state, GIT_FILE_A_DUP);
    const pane = rootPane(state);

    expect(pane.tabInstanceIds).toHaveLength(1);
    expect(paneTabIds(state, pane)[0]).toBe(GIT_FILE_A.id);
    expect(pane.activeTabId).toBe(GIT_FILE_A.instanceId);
  });

  it("replaces a git diff preview and drops the replaced tile-local state", () => {
    const wrappedPreview: GitDiffTileRef = {
      ...GIT_FILE_A,
      view: { collapsedFilePaths: ["src/a.ts"] },
    };
    const previewed = openPreview(createEmptyCanvas(), wrappedPreview);
    const replaced = openPreview(previewed, GIT_FILE_B);
    const pane = rootPane(replaced);

    expect(paneTabRefs(replaced, pane)).toEqual([GIT_FILE_B]);
    expect(pane.previewTabId).toBe(GIT_FILE_B.instanceId);
    expect(
      replaced.tilesByInstanceId[wrappedPreview.instanceId],
    ).toBeUndefined();
    expect(findPaneTabByContentId(replaced, wrappedPreview.id)).toBeNull();
  });

  it("moves an already-open semantic git diff tile on split drop", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    const targetPaneId = rootPane(state).id;
    state = openPinned(state, SPEC_B);

    const next = splitPaneAtEdge(state, targetPaneId, "right", {
      kind: "node",
      node: GIT_FILE_A_DUP,
    });

    expect(next.root?.kind).toBe("group");
    const panes = collectPanes(next.root);
    expect(panes.flatMap((pane) => pane.tabInstanceIds)).toHaveLength(2);
    const moved = findPaneTabByContentId(next, GIT_FILE_A.id);
    expect(moved?.pane.id).not.toBe(targetPaneId);
    expect(moved?.ref.id).toBe(GIT_FILE_A.id);
  });

  it("updates tile-local view state and bundle collapsed paths without touching root", () => {
    let state = openPinned(createEmptyCanvas(), GIT_BUNDLE_CHANGES);
    const rootBefore = state.root;
    state = updateGitDiffTileView(state, GIT_BUNDLE_CHANGES.id, {
      collapsedFilePaths: ["src/manual.ts"],
    });
    state = toggleGitDiffBundleFileCollapsed(
      state,
      GIT_BUNDLE_CHANGES.id,
      "src/a.ts",
    );
    // The decoupling win: payload edits never recreate the tree.
    expect(state.root).toBe(rootBefore);
    const pane = rootPane(state);
    const tab = paneTabRefs(state, pane)[0];
    if (tab.type !== "git-diff") throw new Error("expected git diff");

    expect(tab.view).toEqual({
      collapsedFilePaths: ["src/manual.ts", "src/a.ts"],
    });
  });

  it("updates collapsed paths for snapshot cumulative bundles without touching root", () => {
    let state = openPinned(createEmptyCanvas(), SNAPSHOT_BUNDLE_CHANGES);
    const rootBefore = state.root;
    state = toggleSnapshotDiffBundleFileCollapsed(
      state,
      SNAPSHOT_BUNDLE_CHANGES.id,
      "src/a.ts",
    );
    expect(state.root).toBe(rootBefore);
    const pane = rootPane(state);
    const tab = paneTabRefs(state, pane)[0];
    if (tab.type !== "snapshot-diff") throw new Error("expected snapshot diff");

    expect(tab.view.collapsedFilePaths).toEqual(["src/a.ts"]);
  });
});

describe("closeTab cascade", () => {
  it("falls back to the most recently activated surviving tab, not the strip neighbor", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    const next = closeTab(state, paneId, SPEC_A.instanceId);
    const pane = rootPane(next);

    expect(pane.activeTabId).toBe(SPEC_C.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_C.id, SPEC_B.id]);
    expectCanvasInvariants(next);
  });

  it("repeated active closes walk the activation stack without recording synthetic fallback", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    state = closeTab(state, paneId, SPEC_A.instanceId);
    state = closeTab(state, paneId, SPEC_C.instanceId);
    const pane = rootPane(state);

    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(state, pane)).toEqual([SPEC_B.id]);
    expectCanvasInvariants(state);
  });

  it("prunes a non-active close without changing the active tab", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    const next = closeTab(state, paneId, SPEC_B.instanceId);
    const pane = rootPane(next);

    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id, SPEC_C.id]);
    expectCanvasInvariants(next);
  });

  it("removes a non-last tab without collapsing the pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;
    const next = closeTab(state, paneId, SPEC_A.instanceId);
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(1);
    expect(paneTabIds(next, pane)[0]).toBe(SPEC_B.id);
    expect(next.tilesByInstanceId[SPEC_A.instanceId]).toBeUndefined();
    expectCanvasInvariants(next);
  });

  it("preserves the root pane as empty when last tab closes at root", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    const next = closeTab(state, paneId, SPEC_A.instanceId);
    const pane = rootPane(next);
    expect(pane.tabInstanceIds).toHaveLength(0);
    expect(pane.activationHistory).toEqual([]);
    expect(next.activePaneId).toBe(pane.id);
    expectCanvasInvariants(next);
  });

  it("preserves a non-root pane when its last tab is a blank picker", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    const blank = makeBlankTileRef();
    state = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "node",
      node: blank,
    });
    if (state.activePaneId === null) throw new Error("expected active pane");
    const blankPaneId = state.activePaneId;

    const next = closeTab(state, blankPaneId, blank.instanceId);

    expect(paneById(next, blankPaneId).tabInstanceIds).toEqual([]);
    expect(next.tilesByInstanceId[blank.instanceId]).toBeUndefined();
    expect(collectPanes(next.root).map((item) => item.id)).toContain(
      blankPaneId,
    );
  });

  it("preserves a blank-only pane when closing all tabs", () => {
    const blank = makeBlankTileRef();
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "node",
      node: blank,
    });
    if (state.activePaneId === null) throw new Error("expected active pane");
    const blankPaneId = state.activePaneId;

    const next = closeAllTabs(state, blankPaneId);

    expect(paneById(next, blankPaneId).tabInstanceIds).toEqual([]);
    expect(collectPanes(next.root).map((item) => item.id)).toContain(
      blankPaneId,
    );
  });

  it("collapses non-root pane when its last tab closes; sibling absorbs into root pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    rootGroup(state);
    if (state.activePaneId === null) throw new Error("expected active");
    const next = closeTab(state, state.activePaneId, SPEC_B.instanceId);
    // Single surviving child dissolves the group back to a bare pane.
    const pane = rootPane(next);
    expect(paneTabIds(next, pane)[0]).toBe(SPEC_A.id);
    expectCanvasInvariants(next);
  });
});

describe("close-family activation history", () => {
  it("closeOtherTabs records the kept context target", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    const next = closeOtherTabs(state, paneId, SPEC_B.instanceId);
    const pane = rootPane(next);

    expect(paneTabIds(next, pane)).toEqual([SPEC_B.id]);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_B.id]);
    expectCanvasInvariants(next);
  });

  it("closeRightTabs prunes removed ids without recording when the active tab is kept", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    const next = closeRightTabs(state, paneId, SPEC_B.instanceId);
    const pane = rootPane(next);

    expect(paneTabIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expectCanvasInvariants(next);
  });

  it("closeRightTabs records the context target when the active tab is removed", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);
    state = setActiveTab(state, paneId, SPEC_C.instanceId);

    const next = closeRightTabs(state, paneId, SPEC_B.instanceId);
    const pane = rootPane(next);

    expect(paneTabIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(pane.activeTabId).toBe(SPEC_B.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_B.id, SPEC_A.id]);
    expectCanvasInvariants(next);
  });

  it("closeAllTabs leaves a root drop pane with empty activation history", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;

    const next = closeAllTabs(state, paneId);
    const pane = rootPane(next);

    expect(pane.tabInstanceIds).toEqual([]);
    expect(pane.activeTabId).toBeNull();
    expect(pane.activationHistory).toEqual([]);
    expectCanvasInvariants(next);
  });

  it("closePane replaces the root pane with empty activation history", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;

    const next = closePane(state, paneId);
    const pane = rootPane(next);

    expect(pane.tabInstanceIds).toEqual([]);
    expect(pane.activeTabId).toBeNull();
    expect(pane.activationHistory).toEqual([]);
    expectCanvasInvariants(next);
  });
});

describe("splitPaneAtEdge", () => {
  it("wraps the target pane in a fresh cross-direction group with the dragged node", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    const next = splitPaneAtEdge(state, paneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const group = rootGroup(next);
    expect(group.direction).toBe("horizontal");
    // Wrapping a bare pane uses even [0.5, 0.5] sizes.
    expect(next.sizesByGroupId[group.id]).toEqual([0.5, 0.5]);
    const located = findPaneTabByContentId(next, SPEC_B.id);
    expect(located).not.toBeNull();
    expect(next.activePaneId).toBe(located?.pane.id);
    expectCanvasInvariants(next);
  });

  it("flattens a same-direction split into the parent group (N-ary, no nesting)", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    // First split makes a 2-child horizontal group.
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const group = rootGroup(state);
    expect(group.children).toHaveLength(2);

    // A second horizontal split of the original pane flattens into the same
    // group rather than nesting a new binary split.
    const next = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_C,
    });
    const flat = rootGroup(next);
    expect(flat.direction).toBe("horizontal");
    expect(flat.children).toHaveLength(3);
    expect(flat.children.every((child) => child.kind === "pane")).toBe(true);
    expect(next.sizesByGroupId[flat.id]).toHaveLength(3);
    expectCanvasInvariants(next);
  });

  it("moves an already-open sidebar node instead of only focusing it", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;
    const next = splitPaneAtEdge(state, paneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    rootGroup(next);
    const moved = findPaneTabByContentId(next, SPEC_B.id);
    const original = findPaneById(next.root, paneId);
    expect(moved?.pane.id).not.toBe(paneId);
    expect(original === null ? null : paneTabIds(next, original)).toEqual([
      SPEC_A.id,
    ]);
    if (original === null) throw new Error("expected original pane");
    expect(activationContentIds(next, original)).toEqual([SPEC_A.id]);
    const movedHistory =
      moved === null ? null : activationContentIds(next, moved.pane);
    expect(movedHistory).toEqual([SPEC_B.id]);
    expect(next.activePaneId).toBe(moved?.pane.id);
    expectCanvasInvariants(next);
  });

  it("prunes split-source history and leaves source fallback unrecorded", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = placeTileInBackgroundTab(state, SPEC_B).canvas;
    state = placeTileInBackgroundTab(state, SPEC_C).canvas;

    const next = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "tab",
      sourcePaneId,
      tabId: SPEC_A.instanceId,
      node: SPEC_A,
    });
    const sourcePane = paneById(next, sourcePaneId);
    const moved = findPaneTabByContentId(next, SPEC_A.id);

    expect(sourcePane.activeTabId).toBe(SPEC_B.instanceId);
    expect(sourcePane.activationHistory).toEqual([]);
    expect(moved?.pane.id).not.toBe(sourcePaneId);
    const movedHistory =
      moved === null ? null : activationContentIds(next, moved.pane);
    expect(movedHistory).toEqual([SPEC_A.id]);
    expectCanvasInvariants(next);
  });

  it("collapses the source pane when moving an already-open sidebar node into a split", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const targetPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, targetPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const sourcePaneId = state.activePaneId;
    if (sourcePaneId === null) throw new Error("expected source pane");
    const next = splitPaneAtEdge(state, targetPaneId, "bottom", {
      kind: "node",
      node: SPEC_B,
    });
    expect(findPaneById(next.root, sourcePaneId)).toBeNull();
    expect(
      collectPanes(next.root).flatMap((pane) => pane.tabInstanceIds),
    ).toHaveLength(2);
    expect(findPaneTabByContentId(next, SPEC_B.id)).not.toBeNull();
    expectCanvasInvariants(next);
  });

  // Dropping a pane's ONLY tab on that pane's own edge is the common way to
  // split a freshly opened Git Diff / Terminal, and the pane drop zone paints
  // the half-pane split preview for it. The commit must produce that split -
  // the dragged tile in the highlighted half, the source pane left behind as
  // an empty opener pane - instead of silently discarding the drop.
  it("splits a sole tab onto its own pane edge, leaving an empty opener pane", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    const next = splitPaneAtEdge(state, paneId, "right", {
      kind: "node",
      node: SPEC_A,
    });

    const group = rootGroup(next);
    expect(group.direction).toBe("horizontal");
    const [leading, trailing] = collectPanes(next.root);
    expect(leading.id).toBe(paneId);
    expect(leading.tabInstanceIds).toEqual([]);
    expect(paneTabIds(next, trailing)).toEqual([SPEC_A.id]);
    expect(next.activePaneId).toBe(trailing.id);
    expectCanvasInvariants(next);
  });

  it("splits a sole tab onto the leading edge with the tile in the leading pane", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    const next = splitPaneAtEdge(state, paneId, "left", {
      kind: "tab",
      sourcePaneId: paneId,
      tabId: SPEC_A.instanceId,
      node: SPEC_A,
    });

    const [leading, trailing] = collectPanes(next.root);
    expect(paneTabIds(next, leading)).toEqual([SPEC_A.id]);
    expect(trailing.id).toBe(paneId);
    expect(trailing.tabInstanceIds).toEqual([]);
    expectCanvasInvariants(next);
  });

  // Only the SAME-pane drop keeps the emptied pane: dragging a pane's last tab
  // into a DIFFERENT pane still collapses the pane it came from.
  it("still collapses the source pane when its last tab lands on another pane's edge", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const targetPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, targetPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const sourcePaneId = state.activePaneId;
    if (sourcePaneId === null) throw new Error("expected source pane");

    const next = splitPaneAtEdge(state, targetPaneId, "bottom", {
      kind: "tab",
      sourcePaneId,
      tabId: SPEC_B.instanceId,
      node: SPEC_B,
    });

    expect(findPaneById(next.root, sourcePaneId)).toBeNull();
    expect(collectPanes(next.root)).toHaveLength(2);
    expectCanvasInvariants(next);
  });

  it("rejects an edge split that would exceed MAX_TREE_DEPTH (no-op)", () => {
    // Build alternating cross-direction wraps to reach the depth cap. A bare
    // pane is depth 1; each cross-direction wrap adds one level.
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    // depth 2: horizontal group [paneA | paneB]
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const paneBId = state.activePaneId;
    if (paneBId === null) throw new Error("expected pane B");
    // depth 3: wrap paneB vertically -> [paneA | [paneB / paneC]]
    state = splitPaneAtEdge(state, paneBId, "bottom", {
      kind: "node",
      node: SPEC_C,
    });
    const paneCId = state.activePaneId;
    if (paneCId === null) throw new Error("expected pane C");
    expect(getTreeDepthOf(state)).toBe(3);
    // depth 4: wrap paneC horizontally -> still within the cap.
    const SPEC_D: EpicNodeRef = {
      id: "art-d",
      instanceId: "inst-d",
      type: "spec",
      name: "Spec D",
      hostId: TEST_HOST_ID,
    };
    state = splitPaneAtEdge(state, paneCId, "right", {
      kind: "node",
      node: SPEC_D,
    });
    expect(getTreeDepthOf(state)).toBe(4);
    const paneDId = state.activePaneId;
    if (paneDId === null) throw new Error("expected pane D");

    // A cross-direction wrap of paneD would make depth 5 -> rejected.
    const SPEC_E: EpicNodeRef = {
      id: "art-e",
      instanceId: "inst-e",
      type: "spec",
      name: "Spec E",
      hostId: TEST_HOST_ID,
    };
    const rejected = splitPaneAtEdge(state, paneDId, "bottom", {
      kind: "node",
      node: SPEC_E,
    });
    expect(rejected).toBe(state);
  });
});

describe("dropOnTabStrip", () => {
  it("moves an already-open sidebar node into the target strip", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const targetPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, targetPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const next = dropOnTabStrip(
      state,
      { kind: "node", node: SPEC_B },
      targetPaneId,
      0,
    );
    const targetPane = findPaneById(next.root, targetPaneId);
    expect(targetPane === null ? null : paneTabIds(next, targetPane)).toEqual([
      SPEC_B.id,
      SPEC_A.id,
    ]);
    expect(findPaneTabByContentId(next, SPEC_B.id)?.index).toBe(0);
    expect(next.activePaneId).toBe(targetPaneId);
    expectCanvasInvariants(next);
  });

  it("prunes cross-pane source history and leaves source fallback unrecorded", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = placeTileInBackgroundTab(state, SPEC_B).canvas;
    state = placeTileInBackgroundTab(state, SPEC_C).canvas;
    state = splitPaneAtEdge(state, sourcePaneId, "right", {
      kind: "node",
      node: CHAT_A,
    });
    const targetPaneId = state.activePaneId;
    if (targetPaneId === null) throw new Error("expected target pane");

    const next = dropOnTabStrip(
      state,
      {
        kind: "tab",
        sourcePaneId,
        tabId: SPEC_A.instanceId,
        node: SPEC_A,
      },
      targetPaneId,
      1,
    );
    const sourcePane = paneById(next, sourcePaneId);
    const targetPane = paneById(next, targetPaneId);

    expect(sourcePane.activeTabId).toBe(SPEC_B.instanceId);
    expect(sourcePane.activationHistory).toEqual([]);
    expect(activationContentIds(next, targetPane)[0]).toBe(SPEC_A.id);
    expect(next.activePaneId).toBe(targetPaneId);
    expectCanvasInvariants(next);
  });

  it("reorders an already-open sidebar node inside the target strip", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;
    const next = dropOnTabStrip(
      state,
      { kind: "node", node: SPEC_A },
      paneId,
      2,
    );
    const pane = findPaneById(next.root, paneId);
    expect(pane === null ? null : paneTabIds(next, pane)).toEqual([
      SPEC_B.id,
      SPEC_A.id,
    ]);
    expect(next.activePaneId).toBe(paneId);
  });

  it("activates an already-open sidebar node dropped at its current position", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;

    const next = dropOnTabStrip(
      state,
      { kind: "node", node: SPEC_A },
      paneId,
      0,
    );
    const pane = paneById(next, paneId);

    expect(paneTabIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)[0]).toBe(SPEC_A.id);
    expect(next.activePaneId).toBe(paneId);
    expectCanvasInvariants(next);
  });

  it("focuses an inactive pane when its already-active tab is dropped in place", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    state = splitPaneAtEdge(state, paneId, "right", {
      kind: "node",
      node: SPEC_B,
    });

    expect(state.activePaneId).not.toBe(paneId);
    expect(activationContentIds(state, paneById(state, paneId))).toEqual([
      SPEC_A.id,
    ]);

    const next = dropOnTabStrip(
      state,
      { kind: "node", node: SPEC_A },
      paneId,
      0,
    );
    const pane = paneById(next, paneId);

    expect(next.activePaneId).toBe(paneId);
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id]);
    expectCanvasInvariants(next);
  });

  it("promotes a preview tab dropped at its current position", () => {
    let state = openPreview(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    expect(rootPane(state).previewTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(state, rootPane(state))).toEqual([
      SPEC_A.id,
      SPEC_B.id,
    ]);

    const next = dropOnTabStrip(
      state,
      { kind: "node", node: SPEC_A },
      paneId,
      0,
    );
    const pane = paneById(next, paneId);

    expect(pane.previewTabId).toBeNull();
    expect(pane.activeTabId).toBe(SPEC_A.instanceId);
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(next.activePaneId).toBe(paneId);
    expectCanvasInvariants(next);
  });
});

describe("splitPaneEmpty", () => {
  it("places an empty placeholder pane on the trailing side", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_C);
    const paneId = rootPane(state).id;
    const next = splitPaneEmpty(state, paneId, "horizontal");
    const group = rootGroup(next);
    const trailing = asPane(group.children[1]);
    expect(trailing.tabInstanceIds).toHaveLength(0);
    expect(next.activePaneId).toBe(trailing.id);
    expectCanvasInvariants(next);
  });
});

describe("resizeSplit", () => {
  it("writes only sizesByGroupId, leaving root reference unchanged", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const group = rootGroup(state);
    const rootBefore = state.root;

    const next = resizeSplit(state, group.id, [0.7, 0.3]);
    // A resize must never recreate the tree object.
    expect(next.root).toBe(rootBefore);
    expect(next.sizesByGroupId[group.id]).toEqual([0.7, 0.3]);
  });

  it("clamps below-floor fractions via clampNormalizedSizes", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const group = rootGroup(state);
    const next = resizeSplit(state, group.id, [0.02, 0.98]);
    const sizes = next.sizesByGroupId[group.id];
    expect(sizes?.[0]).toBeCloseTo(0.1, 10);
    expect(sizes?.[1]).toBeCloseTo(0.9, 10);
  });

  it("is a no-op when the clamped sizes match the stored sizes", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const group = rootGroup(state);
    state = resizeSplit(state, group.id, [0.7, 0.3]);
    expect(resizeSplit(state, group.id, [0.7, 0.3])).toBe(state);
  });
});

describe("setActiveTab", () => {
  it("flips the pane's active tab and focuses the pane globally", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;
    const next = setActiveTab(state, paneId, SPEC_A.instanceId);
    const pane = findPaneById(next.root, paneId);
    expect(pane?.activeTabId).toBe(SPEC_A.instanceId);
    if (pane === null) throw new Error("expected pane");
    expect(activationContentIds(next, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    expect(next.activePaneId).toBe(paneId);
  });
});

describe("setActivePane", () => {
  it("focuses a pane without recording a tab activation", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const before = collectPanes(state.root).map((pane) =>
      activationContentIds(state, pane),
    );

    const next = setActivePane(state, firstPaneId);

    expect(next.activePaneId).toBe(firstPaneId);
    expect(
      collectPanes(next.root).map((pane) => activationContentIds(next, pane)),
    ).toEqual(before);
    expectCanvasInvariants(next);
  });
});

describe("cloneEpicCanvasState", () => {
  it("preserves content ids but mints fresh pane/group and instance ids", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const firstPaneId = rootPane(state).id;
    state = openPreview(state, SPEC_B);
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_C,
    });

    const cloned = cloneEpicCanvasState(state);

    expect(cloned).not.toBe(state);
    expect(cloned.root).not.toBe(state.root);
    // Fresh pane ids.
    expect(collectPanes(cloned.root).map((pane) => pane.id)).not.toEqual(
      collectPanes(state.root).map((pane) => pane.id),
    );
    // Fresh tab instanceIds.
    expect(Object.keys(cloned.tilesByInstanceId).toSorted()).not.toEqual(
      Object.keys(state.tilesByInstanceId).toSorted(),
    );
    // Content ids preserved, in pane order.
    expect(
      collectPanes(cloned.root).flatMap((pane) => paneTabIds(cloned, pane)),
    ).toEqual(
      collectPanes(state.root).flatMap((pane) => paneTabIds(state, pane)),
    );
    expect(
      collectPanes(cloned.root).map((pane) =>
        pane.activationHistory.map(
          (instanceId) => cloned.tilesByInstanceId[instanceId]?.id,
        ),
      ),
    ).toEqual(
      collectPanes(state.root).map((pane) =>
        pane.activationHistory.map(
          (instanceId) => state.tilesByInstanceId[instanceId]?.id,
        ),
      ),
    );
    expect(
      collectPanes(cloned.root).flatMap((pane) => [...pane.activationHistory]),
    ).not.toEqual(
      collectPanes(state.root).flatMap((pane) => [...pane.activationHistory]),
    );
    // activePaneId remapped (not preserved, not null).
    expect(cloned.activePaneId).not.toBe(state.activePaneId);
    expect(cloned.activePaneId).not.toBeNull();
    expect(findPaneById(cloned.root, cloned.activePaneId ?? "")).not.toBeNull();
    expectCanvasInvariants(cloned);
  });
});

describe("updateBrowserTileViewportPreset", () => {
  it("writes viewportPreset on a browser-session pointer", () => {
    const pointer: BrowserSessionTileRef = {
      id: "browser-session:s:t",
      instanceId: "inst-session-1",
      type: "browser-session",
      name: "Browser",
      hostId: TEST_HOST_ID,
      sessionId: "s",
      tabId: "t",
      viewportPreset: "responsive",
    };
    const state = openPinned(createEmptyCanvas(), pointer);
    const next = updateBrowserTileViewportPreset(
      state,
      pointer.instanceId,
      "mobile",
    );

    expect(next.tilesByInstanceId[pointer.instanceId]).toEqual({
      ...pointer,
      viewportPreset: "mobile",
    });
    expect(
      updateBrowserTileViewportPreset(next, pointer.instanceId, "mobile"),
    ).toBe(next);
  });
});

describe("rebindPendingBrowserTile", () => {
  function pendingPointer(requestId: string): BrowserSessionTileRef {
    return {
      id: `browser-session:pending:${requestId}`,
      instanceId: `inst-${requestId}`,
      type: "browser-session",
      name: "Browser",
      hostId: TEST_HOST_ID,
      sessionId: null,
      tabId: null,
      viewportPreset: "responsive",
      pending: {
        requestId,
        hostId: TEST_HOST_ID,
        scope: { kind: "epic", epicId: "epic-1" },
        requestedUrl: "about:blank",
        clickedAt: 0,
      },
    };
  }

  it("rebinds the matching pending tile in place, preserving id/instanceId/pane", () => {
    const pointer = pendingPointer("req-1");
    const state = openPinned(createEmptyCanvas(), pointer);
    const paneBefore = collectPanes(state.root).find((pane) =>
      pane.tabInstanceIds.includes(pointer.instanceId),
    );

    const next = rebindPendingBrowserTile(state, "req-1", {
      sessionId: "sess-1",
      tabId: "tab-1",
    });

    expect(next.tilesByInstanceId[pointer.instanceId]).toEqual({
      ...pointer,
      sessionId: "sess-1",
      tabId: "tab-1",
      pending: undefined,
    });
    const paneAfter = collectPanes(next.root).find((pane) =>
      pane.tabInstanceIds.includes(pointer.instanceId),
    );
    expect(paneAfter?.id).toBe(paneBefore?.id);
    expect(next.tilesByInstanceId[pointer.instanceId]?.id).toBe(pointer.id);
    expectCanvasInvariants(next);
  });

  it("only rebinds the tile whose requestId matches - a second pending tile is untouched", () => {
    const first = pendingPointer("req-1");
    const second = pendingPointer("req-2");
    let state = openPinned(createEmptyCanvas(), first);
    state = openPinned(state, second);

    const next = rebindPendingBrowserTile(state, "req-1", {
      sessionId: "sess-1",
      tabId: "tab-1",
    });

    expect(next.tilesByInstanceId[first.instanceId]).toMatchObject({
      sessionId: "sess-1",
      tabId: "tab-1",
    });
    // The other pending tile's own request never resolved, so it must stay
    // exactly as it was - not dropped, not rebound onto the wrong tab.
    expect(next.tilesByInstanceId[second.instanceId]).toEqual(second);
  });

  it("no-ops when no tile is waiting on that requestId", () => {
    const pointer = pendingPointer("req-1");
    const state = openPinned(createEmptyCanvas(), pointer);

    expect(
      rebindPendingBrowserTile(state, "req-does-not-exist", {
        sessionId: "sess-1",
        tabId: "tab-1",
      }),
    ).toBe(state);
    // Already-rebound tile: calling rebind again on the same requestId (the
    // late-result-after-dismiss race) must not re-match by coincidence.
    const rebound = rebindPendingBrowserTile(state, "req-1", {
      sessionId: "sess-1",
      tabId: "tab-1",
    });
    expect(
      rebindPendingBrowserTile(rebound, "req-1", {
        sessionId: "sess-2",
        tabId: "tab-2",
      }),
    ).toBe(rebound);
  });
});

describe("instanceId / content-id decoupling", () => {
  it("dedup collapses two opens of one content id even with distinct instanceIds", () => {
    const firstInstance: EpicNodeRef = { ...SPEC_A, instanceId: "inst-1" };
    const secondInstance: EpicNodeRef = { ...SPEC_A, instanceId: "inst-2" };
    let state = openPinned(createEmptyCanvas(), firstInstance);
    state = openPinned(state, secondInstance);
    const pane = rootPane(state);

    // Single-open is keyed on content id: the second open focuses the
    // existing tab rather than appending a second instance.
    expect(pane.tabInstanceIds).toHaveLength(1);
    expect(pane.tabInstanceIds[0]).toBe("inst-1");
    expect(pane.activeTabId).toBe("inst-1");
  });

  it("keeps one tab per host for the same host-minted content id", () => {
    // Host-minted ids (a chat, a shell) are unique per host, not globally: a
    // cross-host clone carries the source's ids verbatim. Dedup on the id
    // alone handed the second host back a tab bound to the FIRST - a window
    // onto a machine that does not own that content and cannot stream it.
    const onHostA = makeManagedCommandOutputTileRef({
      commandId: "cmd-1",
      hostId: TEST_HOST_ID,
    });
    const onHostB = makeManagedCommandOutputTileRef({
      commandId: "cmd-1",
      hostId: "other-host",
    });

    let state = openPinned(createEmptyCanvas(), onHostA);
    state = openPinned(state, onHostB);

    expect(rootPane(state).tabInstanceIds).toEqual([
      onHostA.instanceId,
      onHostB.instanceId,
    ]);

    // ...while re-opening a host's own window still focuses the tab it has.
    const reopened = openPinned(state, onHostA);
    expect(rootPane(reopened).tabInstanceIds).toHaveLength(2);
    expect(rootPane(reopened).activeTabId).toBe(onHostA.instanceId);
  });

  it("setActiveTab resolves by instanceId; content id is a no-op", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;

    // Passing the content id matches no tab instance -> unchanged state.
    expect(setActiveTab(state, paneId, SPEC_A.id)).toBe(state);

    const next = setActiveTab(state, paneId, SPEC_A.instanceId);
    expect(findPaneById(next.root, paneId)?.activeTabId).toBe(
      SPEC_A.instanceId,
    );
  });

  it("closeTab resolves by instanceId; content id is a no-op", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    const paneId = rootPane(state).id;

    // Content id never matches a tab instance -> no tab is removed.
    expect(closeTab(state, paneId, SPEC_B.id)).toBe(state);

    const next = closeTab(state, paneId, SPEC_B.instanceId);
    const pane = findPaneById(next.root, paneId);
    expect(pane === null ? null : paneTabIds(next, pane)).toEqual([SPEC_A.id]);
  });

  it("preview selection tracks instanceId while rename stays keyed on content id", () => {
    const previewed = openPreview(createEmptyCanvas(), SPEC_A);
    expect(rootPane(previewed).previewTabId).toBe(SPEC_A.instanceId);
    const rootBefore = previewed.root;

    // Rename matches by content id and updates the open tab in place,
    // touching only tilesByInstanceId. `null` host scope is the shared
    // (not host-bound) document-edit case.
    const renamed = renameArtifact(previewed, SPEC_A.id, "Renamed Spec", null);
    expect(renamed.root).toBe(rootBefore);
    const pane = rootPane(renamed);
    const tab = paneTabRefs(renamed, pane)[0];
    expect(tab.name).toBe("Renamed Spec");
    expect(tab.instanceId).toBe(SPEC_A.instanceId);
    expect(pane.previewTabId).toBe(SPEC_A.instanceId);
  });

  it("marks a renamed terminal tab as manually titled", () => {
    const terminal: EpicCanvasTileRef = {
      id: "terminal-1",
      instanceId: "inst-terminal-1",
      type: "terminal",
      name: "New Terminal",
      titleSource: "default",
      hostId: TEST_HOST_ID,
      cwd: "/repo",
    };
    const previewed = openPreview(createEmptyCanvas(), terminal);

    const renamed = renameArtifact(
      previewed,
      terminal.id,
      "Custom shell",
      terminal.hostId,
    );
    const tab = paneTabRefs(renamed, rootPane(renamed))[0];
    expect(tab).toMatchObject({
      name: "Custom shell",
      titleSource: "manual",
    });
  });
});

describe("openTileInPane (non-dedup, target-scoped open)", () => {
  it("opens a SECOND instance of already-open content into the target pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    state = placeTileInPane(state, paneId, SPEC_A, {
      mode: "permanent",
      index: null,
    }).canvas;
    const pane = rootPane(state);

    // Same content id appears twice; the two tabs differ only by instanceId.
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(paneTabIds(state, pane)).toEqual([SPEC_A.id, SPEC_A.id]);
    const [first, second] = pane.tabInstanceIds;
    expect(first).not.toBe(second);
    // The freshly minted instance is active, in the target pane.
    expect(pane.activeTabId).toBe(second);
    expect(state.activePaneId).toBe(paneId);
    expectCanvasInvariants(state);
  });

  it("leaves pinned-open dedup unchanged (focus-if-open)", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_A);
    expect(rootPane(state).tabInstanceIds).toHaveLength(1);
  });

  it("honors the explicit target pane even when it is not the active pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const targetPaneId = rootPane(state).id;
    // Split off a second pane; the new (sibling) pane becomes active.
    state = splitPaneAtEdge(state, targetPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    expect(state.activePaneId).not.toBe(targetPaneId);

    // Open into the NON-active original pane.
    state = placeTileInPane(state, targetPaneId, SPEC_C, {
      mode: "permanent",
      index: null,
    }).canvas;

    const target = findPaneById(state.root, targetPaneId);
    expect(target === null ? null : paneTabIds(state, target)).toEqual([
      SPEC_A.id,
      SPEC_C.id,
    ]);
    expect(target?.activeTabId).toBe(target?.tabInstanceIds[1]);
    // The target pane becomes active after the open.
    expect(state.activePaneId).toBe(targetPaneId);
  });

  it("is a no-op when the target pane does not exist", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    expect(
      placeTileInPane(state, "missing-pane", SPEC_B, {
        mode: "permanent",
        index: null,
      }).canvas,
    ).toBe(state);
  });
});

describe("what a placement reports", () => {
  const PERMANENT = { mode: "permanent", index: null } as const;

  it("reports a pane open as created under the instance it minted, never the ref's", () => {
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(seeded).id;

    const placed = placeTileInPane(seeded, paneId, SPEC_B, PERMANENT);

    expect(placed.placement.kind).toBe("created");
    const reported =
      placed.placement.kind === "not-placed"
        ? null
        : placed.placement.instanceId;
    expect(reported).not.toBeNull();
    expect(reported).not.toBe(SPEC_B.instanceId);
    expect(
      reported === null ? null : placed.canvas.tilesByInstanceId[reported],
    ).toMatchObject({
      id: SPEC_B.id,
    });
    expect(rootPane(placed.canvas).tabInstanceIds).toContain(reported);
  });

  it("reports a background pane open as created under the minted instance too", () => {
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);

    const placed = placeTileInPane(seeded, rootPane(seeded).id, SPEC_B, {
      mode: "background",
      index: null,
    });

    expect(placed.placement.kind).toBe("created");
    expect(
      placed.placement.kind === "not-placed"
        ? null
        : placed.canvas.tilesByInstanceId[placed.placement.instanceId],
    ).toMatchObject({ id: SPEC_B.id });
  });

  it("reports not-placed, and leaves the canvas as it was, for a pane that does not exist", () => {
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);

    const placed = placeTileInPane(seeded, "missing-pane", SPEC_B, PERMANENT);

    expect(placed.placement).toEqual({ kind: "not-placed" });
    expect(placed.canvas).toBe(seeded);
  });

  it("reports an open of a tile already on the canvas as the one it focused, not a new one", () => {
    const seeded = openPinned(createEmptyCanvas(), SPEC_A);
    const [existing] = rootPane(seeded).tabInstanceIds;

    const placed = placeTile(seeded, SPEC_A, false, null);

    expect(placed.placement).toEqual({
      kind: "focused-existing",
      instanceId: existing,
    });
  });
});

describe("openBlankTabInPane", () => {
  it("leaves an already-empty pane empty", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const sourcePaneId = rootPane(state).id;
    state = splitPaneEmpty(state, sourcePaneId, "horizontal");
    if (state.activePaneId === null) throw new Error("expected active pane");
    const emptyPaneId = state.activePaneId;

    const next = openBlankTabInPane(state, emptyPaneId);

    expect(next).toBe(state);
    expect(paneById(next, emptyPaneId).tabInstanceIds).toEqual([]);
  });

  it("appends a blank, active 'New tab' to a populated pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    state = openBlankTabInPane(state, paneId);
    const pane = rootPane(state);

    expect(pane.tabInstanceIds).toHaveLength(2);
    const blank = paneTabRefs(state, pane)[1];
    expect(isBlankTileRef(blank)).toBe(true);
    expect(blank.name).toBe("New tab");
    expect(pane.activeTabId).toBe(blank.instanceId);
    expect(activationContentIds(state, pane)).toEqual([blank.id, SPEC_A.id]);
    expect(state.activePaneId).toBe(paneId);
    expectCanvasInvariants(state);
  });

  it("reuses the active blank instead of stacking (repeated invocation)", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    state = openBlankTabInPane(state, paneId);
    const firstBlankId = rootPane(state).activeTabId;

    // Second invocation while the active tab is already blank just focuses it.
    state = openBlankTabInPane(state, paneId);
    const pane = rootPane(state);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.activeTabId).toBe(firstBlankId);
  });

  it("reuses an existing blank even when another tab is active", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    state = openBlankTabInPane(state, paneId);
    const blankId = rootPane(state).activeTabId;
    if (blankId === null) throw new Error("expected blank tab");
    state = setActiveTab(state, paneId, SPEC_A.instanceId);

    const next = openBlankTabInPane(state, paneId);

    expect(paneById(next, paneId).tabInstanceIds).toHaveLength(2);
    expect(paneById(next, paneId).activeTabId).toBe(blankId);
    expect(
      isBlankTileRef(
        paneTabRefs(next, paneById(next, paneId)).find(
          (tab) => tab.instanceId === blankId,
        ) ?? SPEC_A,
      ),
    ).toBe(true);
  });

  it("is a no-op when the target pane does not exist", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    expect(openBlankTabInPane(state, "missing-pane")).toBe(state);
  });
});

describe("openTileInPane fill-in-place (blank replacement)", () => {
  it("replaces an active blank tab in place rather than appending", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;
    state = openBlankTabInPane(state, paneId);
    expect(rootPane(state).tabInstanceIds).toHaveLength(2);
    const blankIndex = 1;

    // Picking content while the blank is active replaces it at the same index.
    state = placeTileInPane(state, paneId, SPEC_B, {
      mode: "permanent",
      index: null,
    }).canvas;
    const pane = rootPane(state);

    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(paneTabIds(state, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
    const replaced = paneTabRefs(state, pane)[blankIndex];
    expect(isBlankTileRef(replaced)).toBe(false);
    expect(pane.activeTabId).toBe(replaced.instanceId);
    expect(activationContentIds(state, pane)).toEqual([SPEC_B.id, SPEC_A.id]);
    expectCanvasInvariants(state);
  });

  it("appends (does not replace) when the active tab is not blank", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const paneId = rootPane(state).id;

    state = placeTileInPane(state, paneId, SPEC_B, {
      mode: "permanent",
      index: null,
    }).canvas;
    const pane = rootPane(state);
    expect(paneTabIds(state, pane)).toEqual([SPEC_A.id, SPEC_B.id]);
  });
});

describe("findAddressTile", () => {
  const CHAT_A_ARTIFACT: EpicArtifactRef = makeOpenableNodeRef({
    id: CHAT_A.id,
    instanceId: CHAT_A.instanceId,
    type: "chat",
    name: "Chat A",
    hostId: TEST_HOST_ID,
  });
  const tagged = (
    instanceId: string,
    owner: string | null,
  ): EpicCanvasTileRef =>
    owner === null
      ? { ...CHAT_A, instanceId }
      : { ...CHAT_A_ARTIFACT, instanceId, ownerUserId: owner };

  function holding(
    ...tiles: ReadonlyArray<EpicCanvasTileRef>
  ): EpicCanvasState {
    return {
      root: {
        kind: "pane",
        id: "p1",
        tabInstanceIds: tiles.map((tile) => tile.instanceId),
        activeTabId: tiles[0]?.instanceId ?? null,
        previewTabId: null,
        activationHistory: tiles.slice(0, 1).map((tile) => tile.instanceId),
      },
      activePaneId: "p1",
      tilesByInstanceId: Object.fromEntries(
        tiles.map((tile) => [tile.instanceId, tile]),
      ),
      sizesByGroupId: {},
    };
  }

  it("is foreign, with no hit, for a tile at the address with another public identity", () => {
    expect(
      findAddressTile(
        holding({ ...CHAT_A_ARTIFACT, publicId: "renamed-chat" }),
        { ...CHAT_A, publicId: CHAT_A.id },
        undefined,
      ),
    ).toEqual({ hit: null, foreign: true });
  });

  it.each([
    ["tagged with a different owner", "owner-a"],
    ["untagged", null],
  ])("is a hit, not foreign, for a tile %s", (_name, tag) => {
    const found = findAddressTile(holding(tagged("a", tag)), CHAT_A, undefined);

    expect(found.foreign).toBe(false);
    expect(found.hit?.instanceId).toBe("a");
  });

  it("reports a conflicting identity and still finds the matching identity when both are held", () => {
    const found = findAddressTile(
      holding(
        { ...CHAT_A_ARTIFACT, instanceId: "a", publicId: "renamed-chat" },
        tagged("b", "owner-b"),
      ),
      { ...CHAT_A, publicId: CHAT_A.id },
      undefined,
    );

    expect(found.foreign).toBe(true);
    expect(found.hit?.instanceId).toBe("b");
  });

  it("prefers the checked identity over an earlier id-less tab", () => {
    const checked = { ...CHAT_A_ARTIFACT, publicId: "their-claimed-id" };
    const found = findAddressTile(
      holding(tagged("legacy", null), {
        ...checked,
        instanceId: "identified",
        ownerUserId: "owner-a",
      }),
      checked,
      "owner-a",
    );

    expect(found.foreign).toBe(false);
    expect(found.hit?.instanceId).toBe("identified");
  });

  it("dedupes equal public IDs on one computer and keeps a second computer bound", () => {
    const opened = {
      ...CHAT_A_ARTIFACT,
      instanceId: "a",
      publicId: "Renamed-chat",
    };
    const requested = {
      ...opened,
      id: "other-storage-id",
      publicId: "renamed-chat",
    };
    const state = holding(opened);
    expect(findPaneTabForRef(state, requested)?.instanceId).toBe("a");
    expect(
      findPaneTabForRef(state, { ...requested, hostId: "elsewhere" }),
    ).toBeNull();
    expect(
      findPaneTabForRef(state, { ...opened, publicId: "another-chat" }),
    ).toBeNull();
  });

  it("finds nothing for another chat or another host", () => {
    const state = holding(tagged("a", "owner-a"));

    expect(
      findAddressTile(state, { ...CHAT_A, id: "chat-other" }, undefined),
    ).toEqual({
      hit: null,
      foreign: false,
    });
    expect(
      findAddressTile(state, { ...CHAT_A, hostId: "host-other" }, undefined),
    ).toEqual({ hit: null, foreign: false });
  });
});

describe("findActiveGitFileDiffTile", () => {
  it("returns null for an empty canvas", () => {
    expect(findActiveGitFileDiffTile(createEmptyCanvas())).toBeNull();
  });

  it("returns the focused group's active file diff tile", () => {
    const state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    expect(findActiveGitFileDiffTile(state)?.id).toBe(GIT_FILE_A.id);
  });

  it("ignores a focused bundle diff tile", () => {
    const state = openPinned(createEmptyCanvas(), GIT_BUNDLE_CHANGES);
    expect(findActiveGitFileDiffTile(state)).toBeNull();
  });

  it("falls back to the unique other group's active file diff tile", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    const gitPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, gitPaneId, "right", {
      kind: "node",
      node: SPEC_A,
    });
    expect(findActiveGitFileDiffTile(state)?.id).toBe(GIT_FILE_A.id);
  });

  it("returns null when two unfocused groups both show file diff tiles", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: GIT_FILE_B,
    });
    const secondPaneId = state.activePaneId;
    if (secondPaneId === null) throw new Error("expected active pane");
    state = splitPaneAtEdge(state, secondPaneId, "right", {
      kind: "node",
      node: SPEC_A,
    });
    expect(findActiveGitFileDiffTile(state)).toBeNull();
  });

  it("prefers the focused group over other groups' file diff tiles", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    const gitPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, gitPaneId, "right", {
      kind: "node",
      node: GIT_FILE_B,
    });
    expect(findActiveGitFileDiffTile(state)?.id).toBe(GIT_FILE_B.id);
  });

  it("stays on the last git group when focus moves to a non-git tab elsewhere", () => {
    let state = openPinned(createEmptyCanvas(), GIT_FILE_A);
    const gitGroupId = (state.root as { id: string }).id;
    state = splitPaneAtEdge(state, gitGroupId, "right", {
      kind: "node",
      node: SPEC_A,
    });
    expect(state.activePaneId).not.toBe(gitGroupId);
    expect(findActiveGitFileDiffTile(state)?.id).toBe(GIT_FILE_A.id);
  });
});

describe("openTile no-op short-circuits (same reference)", () => {
  it("returns the same reference for a pinned re-open of the active tab in the focused pane", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    expect(openTile(state, SPEC_A, false, null)).toBe(state);
  });

  it("returns the same reference for a preview open of an already-active pinned tab in the focused pane", () => {
    // Previously `openTilePreview` rebuilt an identical state object here;
    // the unified `openTile` short-circuits to the same reference.
    const state = openPinned(createEmptyCanvas(), SPEC_A);
    expect(openTile(state, SPEC_A, true, null)).toBe(state);
  });

  it("returns the same reference for a preview re-open of the active preview tab in the focused pane", () => {
    const state = openPreview(createEmptyCanvas(), SPEC_A);
    expect(openTile(state, SPEC_A, true, null)).toBe(state);
  });

  it("is NOT a no-op when a pinned open promotes the active preview tab", () => {
    // Promote-on-pin must still produce a new state with the preview cleared.
    const state = openPreview(createEmptyCanvas(), SPEC_A);
    const next = openTile(state, SPEC_A, false, null);
    expect(next).not.toBe(state);
    expect(rootPane(next).previewTabId).toBeNull();
    expect(rootPane(next).activeTabId).toBe(SPEC_A.instanceId);
    expectCanvasInvariants(next);
  });

  it("is NOT a no-op when the focused pane differs from the holding pane", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    const holdingPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, holdingPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    expect(state.activePaneId).not.toBe(holdingPaneId);
    const next = openTile(state, SPEC_A, false, null);
    expect(next).not.toBe(state);
    expect(next.root).toBe(state.root);
    expect(next.activePaneId).toBe(holdingPaneId);
  });
});

describe("adoptHostTerminalProjection", () => {
  const TERMINAL_ID = "terminal-adopt";

  function projection(overrides: {
    readonly manualTitle?: string | null;
    readonly cwd?: string;
    readonly shellArgs?: string[];
  }): PlainTerminalProjection {
    return {
      record: {
        terminalId: TERMINAL_ID,
        hostId: TEST_HOST_ID,
        scope: { kind: "epic", epicId: "epic-1" },
        launch: {
          cwd: overrides.cwd ?? "/work",
          shellCommand: "/bin/zsh",
          shellArgs: overrides.shellArgs ?? ["-l"],
        },
        manualTitle: overrides.manualTitle ?? null,
        revision: 1,
        createdAt: "2026-08-16T10:00:00.000Z",
        updatedAt: "2026-08-16T10:00:00.000Z",
      },
      runtime: {
        status: "running",
        sessionId: TERMINAL_ID,
        currentCwd: "/work",
        activeProcessName: "bun",
        cols: 100,
        rows: 30,
      },
    };
  }

  const LEGACY_REF: EpicCanvasTileRef = {
    id: TERMINAL_ID,
    instanceId: "instance-adopt",
    type: "terminal",
    name: "Shell",
    hostId: TEST_HOST_ID,
    titleSource: "default",
    cwd: "/work",
  };

  it("adopts a legacy ref once and then leaves the canvas identity alone", () => {
    const state = openPinned(createEmptyCanvas(), LEGACY_REF);
    const adopted = adoptHostTerminalProjection(
      state,
      TEST_HOST_ID,
      projection({}),
    );
    expect(adopted).not.toBe(state);
    const adoptedRef = adopted.tilesByInstanceId[LEGACY_REF.instanceId];
    expect(adoptedRef?.type === "terminal" && adoptedRef.authority).toBe(
      "host",
    );

    // A repeated stream projection carrying the same values must not mint a
    // new canvas identity, or every tick re-renders every canvas subscriber.
    const again = adoptHostTerminalProjection(
      adopted,
      TEST_HOST_ID,
      projection({}),
    );
    expect(again).toBe(adopted);
    expect(again.tilesByInstanceId[LEGACY_REF.instanceId]).toBe(adoptedRef);
  });

  it("still re-projects when a projected field actually changes", () => {
    const state = adoptHostTerminalProjection(
      openPinned(createEmptyCanvas(), LEGACY_REF),
      TEST_HOST_ID,
      projection({}),
    );
    for (const changed of [
      projection({ manualTitle: "Renamed" }),
      projection({ cwd: "/elsewhere" }),
      projection({ shellArgs: ["-l", "-i"] }),
    ]) {
      expect(
        adoptHostTerminalProjection(state, TEST_HOST_ID, changed),
      ).not.toBe(state);
    }
  });
});

describe("replaceTab (a published copy giving way to its live chat)", () => {
  it("puts the replacement in the old tab's slot, active and in its history place", () => {
    let state = openPinned(createEmptyCanvas(), SPEC_A);
    state = openPinned(state, SPEC_B);
    state = openPinned(state, SPEC_C);
    state = setActiveTab(state, rootPane(state).id, SPEC_B.instanceId);
    const paneId = rootPane(state).id;

    const next = replaceTab(state, paneId, SPEC_B.instanceId, CHAT_A);

    expectCanvasInvariants(next);
    const pane = rootPane(next);
    expect(paneTabIds(next, pane)).toEqual([SPEC_A.id, CHAT_A.id, SPEC_C.id]);
    expect(pane.activeTabId).toBe(CHAT_A.instanceId);
    expect(pane.activationHistory[0]).toBe(CHAT_A.instanceId);
    expect(next.tilesByInstanceId[SPEC_B.instanceId]).toBeUndefined();
  });

  it("closes the old tab and focuses the open one when the replacement is already open under its host", () => {
    let state = openPinned(createEmptyCanvas(), CHAT_A);
    state = splitPaneEmpty(state, rootPane(state).id, "horizontal");
    if (state.activePaneId === null) throw new Error("expected active pane");
    const secondPaneId = state.activePaneId;
    state = placeTileInPane(state, secondPaneId, SPEC_A, {
      mode: "permanent",
      index: null,
    }).canvas;
    // `openTileInPane` mints the tab's instance, so read it off the pane.
    const [specInstanceId] = paneById(state, secondPaneId).tabInstanceIds;

    const next = replaceTab(state, secondPaneId, specInstanceId, {
      ...CHAT_A,
      instanceId: "inst-chat-a-second",
    });

    expectCanvasInvariants(next);
    // One chat tab, under its original instance; the pane the replaced tab
    // emptied is gone and the surviving pane is the active one.
    expect(
      collectPanes(next.root).map((pane) => paneTabIds(next, pane)),
    ).toEqual([[CHAT_A.id]]);
    expect(next.tilesByInstanceId[CHAT_A.instanceId]).toBe(CHAT_A);
    expect(next.activePaneId).toBe(rootPane(next).id);
  });

  it("is a no-op for an instance that is not a tab of the pane", () => {
    const state = openPinned(createEmptyCanvas(), SPEC_A);

    expect(replaceTab(state, rootPane(state).id, "inst-missing", CHAT_A)).toBe(
      state,
    );
  });
});

describe("withLegacyTaskPaneRoles (a layout saved before bots panes)", () => {
  const BOT: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-bot",
    instanceId: "inst-bot",
  };
  const THREAD: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-thread",
    instanceId: "inst-thread",
  };
  const PANE_ROLES: Readonly<Record<string, TilePaneRole>> = {
    [BOT.id]: "bots",
    [THREAD.id]: "threads",
  };
  function roleOfChat(chatId: string): TilePaneRole | null {
    return Object.hasOwn(PANE_ROLES, chatId) ? PANE_ROLES[chatId] : null;
  }

  /** A spec beside a preview bot; a thread; a child agent's chat. */
  function legacyLayout(): EpicCanvasState {
    let state = openPreview(openPinned(createEmptyCanvas(), SPEC_A), BOT);
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: THREAD,
    });
    state = splitPaneAtEdge(state, firstPaneId, "bottom", {
      kind: "node",
      node: CHAT_A,
    });
    return setActivePane(state, firstPaneId);
  }

  it("gives each pane the role of its chats and moves nothing", () => {
    const state = legacyLayout();
    const next = withLegacyTaskPaneRoles(state, roleOfChat);

    expectCanvasInvariants(next);
    const roleByTab = (canvas: EpicCanvasState) =>
      collectPanes(canvas.root).map((pane) => [
        paneTabIds(canvas, pane),
        pane.role,
      ]);
    expect(roleByTab(next)).toEqual([
      [[SPEC_A.id, BOT.id], "bots"],
      [[CHAT_A.id], undefined],
      [[THREAD.id], "threads"],
    ]);
    // Everything but the role is the saved layout's: the tabs, which is
    // active, the preview, the splits and their sizes, the active pane.
    const withoutRoles = collectPanes(next.root).map(
      ({ role: _role, ...pane }) => pane,
    );
    expect(withoutRoles).toEqual(collectPanes(state.root));
    expect(next.sizesByGroupId).toBe(state.sizesByGroupId);
    expect(next.activePaneId).toBe(state.activePaneId);
    expect(next.tilesByInstanceId).toBe(state.tilesByInstanceId);
  });

  it("reads a layout once: a pane with a role leaves the rest to the person", () => {
    const upgraded = withLegacyTaskPaneRoles(legacyLayout(), roleOfChat);
    // The person splits the bot out on its own: a free pane holding a bot.
    const botPane = findPaneTabByContentId(upgraded, BOT.id);
    if (botPane === null) throw new Error("expected the bot's pane");
    const rearranged = splitPaneAtEdge(upgraded, botPane.pane.id, "left", {
      kind: "tab",
      sourcePaneId: botPane.pane.id,
      tabId: botPane.instanceId,
      node: BOT,
    });
    expect(
      collectPanes(rearranged.root).some(
        (pane) =>
          pane.role === undefined &&
          paneTabIds(rearranged, pane).includes(BOT.id),
      ),
    ).toBe(true);

    expect(withLegacyTaskPaneRoles(rearranged, roleOfChat)).toBe(rearranged);
  });

  it("leaves a layout with no bot or thread in it as it is", () => {
    const state = openPinned(openPinned(createEmptyCanvas(), SPEC_A), CHAT_A);

    expect(withLegacyTaskPaneRoles(state, roleOfChat)).toBe(state);
  });
});

describe("opening a thread or a bot into a canvas with no content", () => {
  const BOT: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-bot",
    instanceId: "inst-bot",
  };
  const THREAD: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-thread",
    instanceId: "inst-thread",
  };

  /** A bot fills a one-pane canvas and its tab is closed, which leaves one empty pane. */
  function canvasEmptiedOfItsBot(): EpicCanvasState {
    const withBot = openTileInBotsPane(createEmptyCanvas(), BOT);
    const closed = closeTab(withBot, rootPane(withBot).id, BOT.instanceId);
    expect(paneLayout(closed)).toEqual([{ role: undefined, tabs: [] }]);
    return closed;
  }

  it("puts a thread opened after the last bot closed in the one pane, as a threads pane", () => {
    const next = openTileInSidePane(canvasEmptiedOfItsBot(), THREAD);

    expect(paneLayout(next)).toEqual([{ role: "threads", tabs: [THREAD.id] }]);
    expectCanvasInvariants(next);
  });

  it("puts a bot opened after the last bot closed in the one pane, as a bots pane", () => {
    const next = openTileInBotsPane(canvasEmptiedOfItsBot(), BOT);

    expect(paneLayout(next)).toEqual([{ role: "bots", tabs: [BOT.id] }]);
    expectCanvasInvariants(next);
  });

  it("puts a thread opened on a task's first visit in the one pane, as a threads pane", () => {
    const next = openTileInSidePane(
      ensureEmptyCanvasPane(createEmptyCanvas()),
      THREAD,
    );

    expect(paneLayout(next)).toEqual([{ role: "threads", tabs: [THREAD.id] }]);
    expectCanvasInvariants(next);
  });

  it("puts a bot opened on a task's first visit in the one pane, as a bots pane", () => {
    const next = openTileInBotsPane(
      ensureEmptyCanvasPane(createEmptyCanvas()),
      BOT,
    );

    expect(paneLayout(next)).toEqual([{ role: "bots", tabs: [BOT.id] }]);
    expectCanvasInvariants(next);
  });

  it("opens a thread to the right of a bot's pane", () => {
    const withBot = openTileInBotsPane(createEmptyCanvas(), BOT);

    const next = openTileInSidePane(withBot, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
    expectCanvasInvariants(next);
  });
});

describe("opening a thread in a layout saved with bots in more than one pane", () => {
  const BOT_ONE: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-bot-one",
    instanceId: "inst-bot-one",
  };
  const BOT_TWO: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-bot-two",
    instanceId: "inst-bot-two",
  };
  const THREAD: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-thread",
    instanceId: "inst-thread",
  };
  const OLDER_THREAD: EpicNodeRef = {
    ...CHAT_A,
    id: "chat-older-thread",
    instanceId: "inst-older-thread",
  };
  const ROLES: Readonly<Record<string, TilePaneRole>> = {
    [BOT_ONE.id]: "bots",
    [BOT_TWO.id]: "bots",
    [OLDER_THREAD.id]: "threads",
  };
  function roleOfChat(chatId: string): TilePaneRole | null {
    return Object.hasOwn(ROLES, chatId) ? ROLES[chatId] : null;
  }

  /** The first bot's pane, as a layout saved before the panes had roles. */
  function firstBotPane(): EpicCanvasState {
    return openPinned(createEmptyCanvas(), BOT_ONE);
  }

  /** The layout the update reads: every pane with a bot becomes a bots pane. */
  function upgraded(state: EpicCanvasState): EpicCanvasState {
    return withLegacyTaskPaneRoles(state, roleOfChat);
  }

  it("opens a thread after the last of two side-by-side bots panes", () => {
    let state = firstBotPane();
    state = splitPaneAtEdge(state, rootPane(state).id, "right", {
      kind: "node",
      node: BOT_TWO,
    });
    const before = upgraded(state);
    expect(paneLayout(before)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
    ]);

    const next = openTileInSidePane(before, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
    // One row of three, not a row inside a row.
    const row = rootGroup(next);
    expect(row.direction).toBe("horizontal");
    expect(row.children.map((child) => child.kind)).toEqual([
      "pane",
      "pane",
      "pane",
    ]);
    expectCanvasInvariants(next);
  });

  it("opens a thread after the last bots pane when a free pane sits between two", () => {
    let state = firstBotPane();
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: BOT_TWO,
    });
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: SPEC_A,
    });
    const before = upgraded(state);
    expect(paneLayout(before)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: undefined, tabs: [SPEC_A.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
    ]);

    const next = openTileInSidePane(before, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: undefined, tabs: [SPEC_A.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
    expect(rootGroup(next).direction).toBe("horizontal");
    expectCanvasInvariants(next);
  });

  it("opens a thread to the right of two stacked bots panes, as a pane of its own", () => {
    let state = firstBotPane();
    state = splitPaneAtEdge(state, rootPane(state).id, "bottom", {
      kind: "node",
      node: BOT_TWO,
    });
    const before = upgraded(state);
    expect(rootGroup(before).direction).toBe("vertical");

    const next = openTileInSidePane(before, THREAD);

    const root = rootGroup(next);
    expect(root.direction).toBe("horizontal");
    expect(root.children).toHaveLength(2);
    const [stack, threads] = root.children;
    if (stack.kind !== "group") throw new Error("expected the stack");
    expect(stack.direction).toBe("vertical");
    expect(collectPanes(stack).map((pane) => paneTabIds(next, pane))).toEqual([
      [BOT_ONE.id],
      [BOT_TWO.id],
    ]);
    expect(collectPanes(stack).map((pane) => pane.role)).toEqual([
      "bots",
      "bots",
    ]);
    expect(asPane(threads).role).toBe("threads");
    expect(paneTabIds(next, asPane(threads))).toEqual([THREAD.id]);
    expectCanvasInvariants(next);
  });

  it("opens a thread right of the last bots pane when the depth cap refuses a pane beside the whole stack", () => {
    // One stack at the root holds both bots panes and a free subtree four
    // levels deep, so a new pane beside the whole stack would nest too deep.
    let state = firstBotPane();
    const botsPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, botsPaneId, "bottom", {
      kind: "node",
      node: SPEC_A,
    });
    const specAPaneId = collectPanes(state.root)[1].id;
    state = splitPaneAtEdge(state, specAPaneId, "bottom", {
      kind: "node",
      node: BOT_TWO,
    });
    state = splitPaneAtEdge(state, specAPaneId, "right", {
      kind: "node",
      node: SPEC_B,
    });
    const specBPaneId = collectPanes(state.root)[2].id;
    state = splitPaneAtEdge(state, specBPaneId, "bottom", {
      kind: "node",
      node: SPEC_C,
    });
    const before = upgraded(state);
    expect(paneLayout(before)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: undefined, tabs: [SPEC_A.id] },
      { role: undefined, tabs: [SPEC_B.id] },
      { role: undefined, tabs: [SPEC_C.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
    ]);
    // The stack is the whole layout and sits at the depth cap.
    expect(rootGroup(before).direction).toBe("vertical");
    expect(getTreeDepth(rootGroup(before))).toBe(MAX_TREE_DEPTH);

    const next = openTileInSidePane(before, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: undefined, tabs: [SPEC_A.id] },
      { role: undefined, tabs: [SPEC_B.id] },
      { role: undefined, tabs: [SPEC_C.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
      { role: "threads", tabs: [THREAD.id] },
    ]);
    // The thread sits in a row with the last bots pane, inside the stack.
    const stack = rootGroup(next);
    expect(stack.direction).toBe("vertical");
    const lastChild = stack.children[stack.children.length - 1];
    if (lastChild.kind !== "group") throw new Error("expected a row");
    expect(lastChild.direction).toBe("horizontal");
    expect(
      lastChild.children.map((child) => paneTabIds(next, asPane(child))),
    ).toEqual([[BOT_TWO.id], [THREAD.id]]);
    expect(getTreeDepth(stack)).toBeLessThanOrEqual(MAX_TREE_DEPTH);
    expectCanvasInvariants(next);
  });

  it("still opens a thread right next to a lone bots pane, ahead of the panes after it", () => {
    let state = firstBotPane();
    state = splitPaneAtEdge(state, rootPane(state).id, "right", {
      kind: "node",
      node: SPEC_A,
    });
    const before = upgraded(state);
    expect(paneLayout(before)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: undefined, tabs: [SPEC_A.id] },
    ]);

    const next = openTileInSidePane(before, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: "threads", tabs: [THREAD.id] },
      { role: undefined, tabs: [SPEC_A.id] },
    ]);
    expectCanvasInvariants(next);
  });

  it("opens a thread in the threads pane that is already there, beside two bots panes", () => {
    let state = firstBotPane();
    const firstPaneId = rootPane(state).id;
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: BOT_TWO,
    });
    state = splitPaneAtEdge(state, firstPaneId, "right", {
      kind: "node",
      node: OLDER_THREAD,
    });
    const before = upgraded(state);
    expect(paneLayout(before)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: "threads", tabs: [OLDER_THREAD.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
    ]);

    const next = openTileInSidePane(before, THREAD);

    expect(paneLayout(next)).toEqual([
      { role: "bots", tabs: [BOT_ONE.id] },
      { role: "threads", tabs: [OLDER_THREAD.id, THREAD.id] },
      { role: "bots", tabs: [BOT_TWO.id] },
    ]);
    expectCanvasInvariants(next);
  });
});
