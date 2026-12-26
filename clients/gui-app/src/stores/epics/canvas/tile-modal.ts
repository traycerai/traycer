import { v4 as uuidv4 } from "uuid";
import {
  createSingleTileCanvas,
  findPaneTabForRef,
  placeTileInPane,
  setActiveTab,
  type PlacedCanvas,
} from "@/stores/epics/canvas/actions";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * What a tab shows in a modal over its canvas: a canvas of one pane, whose tabs
 * are the tiles the person went through and whose active tab is the one on
 * show. A canvas of its own, so each reducer and lookup a tile relies on works
 * in the modal as it does in a pane. Never saved.
 */
type ModalCanvas = EpicCanvasState | undefined;

export interface TileModalView {
  readonly paneId: string;
  readonly tile: EpicCanvasTileRef;
  /** Whether a tile was on show before this one. */
  readonly canGoBack: boolean;
}

/** The tile on show in a tab's modal, or `null` while the modal is closed. */
export function tileModalView(canvas: ModalCanvas): TileModalView | null {
  if (canvas === undefined || canvas.activePaneId === null) return null;
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  const tile =
    pane === null || pane.activeTabId === null
      ? undefined
      : canvas.tilesByInstanceId[pane.activeTabId];
  if (pane === null || tile === undefined) return null;
  return { paneId: pane.id, tile, canGoBack: pane.tabInstanceIds.length > 1 };
}

/**
 * Puts `node` on show. A tile the person already went through comes back to
 * the front rather than twice, so Back still leads to the one it was opened
 * from. A new one is `created` under an instance id of its own, because a
 * row's ref outlives one open.
 */
export function placeTileInModal(
  canvas: ModalCanvas,
  node: EpicCanvasTileRef,
): PlacedCanvas {
  const view = tileModalView(canvas);
  if (canvas === undefined || view === null) {
    const created = { ...node, instanceId: uuidv4() };
    return {
      canvas: createSingleTileCanvas(created),
      placement: { kind: "created", instanceId: created.instanceId },
    };
  }
  const held = findPaneTabForRef(canvas, node);
  if (held !== null) {
    return {
      canvas: setActiveTab(canvas, view.paneId, held.instanceId),
      placement: { kind: "focused-existing", instanceId: held.instanceId },
    };
  }
  return placeTileInPane(canvas, view.paneId, node, {
    mode: "permanent",
    index: null,
  });
}

/** The canvases a tab's tiles are on: its own, and its modal's while one is open. */
export interface TabCanvases {
  readonly canvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>;
  readonly modalCanvasByTabId: Readonly<
    Record<string, EpicCanvasState | undefined>
  >;
}

/** The canvas of tab `tabId`, and its modal's while one is open. */
export function tabCanvases(
  state: TabCanvases,
  tabId: string,
): ReadonlyArray<EpicCanvasState> {
  return [state.canvasByTabId[tabId], state.modalCanvasByTabId[tabId]].filter(
    (canvas) => canvas !== undefined,
  );
}

/** Every tile of tab `tabId`, on its canvas and in its modal. */
export function tabTiles(
  state: TabCanvases,
  tabId: string,
): ReadonlyArray<EpicCanvasTileRef> {
  return tabCanvases(state, tabId)
    .flatMap((canvas) => Object.values(canvas.tilesByInstanceId))
    .filter((tile) => tile !== undefined);
}

/** The tile `instanceId` of tab `tabId`, on its canvas or in its modal. */
export function tabTile(
  state: TabCanvases,
  tabId: string,
  instanceId: string,
): EpicCanvasTileRef | undefined {
  return (
    state.canvasByTabId[tabId]?.tilesByInstanceId[instanceId] ??
    state.modalCanvasByTabId[tabId]?.tilesByInstanceId[instanceId]
  );
}
