import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import { browserSessionTileId } from "./tile-schema/browser-tile";
/**
 * Pure actions over `EpicCanvasState` (the N-ary split tree + decoupled tile
 * payloads). Every action:
 *
 * - is immutable with structural sharing (untouched sibling subtrees keep
 *   reference identity),
 * - returns the SAME state reference for no-ops so the store can skip the
 *   write entirely,
 * - keeps `tilesByInstanceId` in lockstep with tree membership (every
 *   instanceId reachable from `root` has exactly one payload entry, and
 *   nothing else does),
 * - keeps `sizesByGroupId` pruned to live group ids.
 *
 * Vocabulary (see `tile-tree.ts`): a **pane** is the leaf tab group, a
 * **group** is a split container. Pane-addressed APIs take `paneId`;
 * only the sizes map (`resizeSplit`) addresses a group.
 *
 * Tab identity recap (see `types.ts`): structural ops key on a tab's
 * `instanceId`; dedup and rename key on the payload's content `id`.
 */
import { v4 as uuidv4 } from "uuid";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import type { OfficeViewId } from "@/lib/comm-graph/office/office-types";
import { DEFAULT_TERMINAL_TITLE } from "@/lib/terminals/terminal-title";
import type {
  ChatIdentity,
  CommGraphTileCamera,
  CommGraphTileViewState,
  EpicArtifactRef,
  EpicCanvasTileRef,
  EpicCanvasState,
  BrowserSessionTileRef,
  GitDiffTileRef,
  GitDiffTileViewState,
  PrDiffTileViewState,
  SnapshotDiffTilePayload,
  TilesByInstanceId,
} from "./types";
import {
  isBlankTileRef,
  isBrowserSessionTileRef,
  isChatTabTileRef,
  isCommGraphTileRef,
  isGitDiffTileRef,
  isSnapshotDiffTileRef,
  isPrDiffTileRef,
  isHostEpicTerminalRef,
  isPublishedChatTileRef,
  isUnsupportedEpicTerminalRef,
  sameChat,
  fillMatchedChatPublicId,
} from "./types";
import { isNeutralCamera } from "./tile-schema/comm-graph-tile";
import {
  activationHistoryEqual,
  pruneActivationHistory,
} from "./activation-history";
import type {
  EdgeDropPosition,
  SplitDirection,
  TileLayoutNode,
  TilePane,
  TilePaneRole,
  TileTreeState,
} from "./tile-tree";
import {
  clampNormalizedSizes,
  collectPanes,
  findFixedPane,
  findPaneById,
  findPaneByRole,
  firstPaneId,
  insertPaneAtEdge,
  insertPaneRightOfPanes,
  removePaneFromTree,
  replacePane,
  sizesForGroup,
} from "./tile-tree";
import { createEmptyCanvas } from "./canvas-state";
import { makeBlankTileRef } from "./tile-schema/blank-tile";
import type { PaneTileOpenOptions } from "@/lib/canvas/tile-open/intent";

/**
 * What one open did to a canvas, as the reducer that decided it reports it:
 * `created` names the instance that entered the canvas under the id it landed
 * with, `focused-existing` the tile already on it that the open resolved to.
 */
type CanvasReducerPlacement =
  | { readonly kind: "created"; readonly instanceId: string }
  | { readonly kind: "focused-existing"; readonly instanceId: string }
  | { readonly kind: "not-placed" };

export type TilePlacement =
  | CanvasReducerPlacement
  | { readonly kind: "authority-refused" };

export const TILE_NOT_PLACED = { kind: "not-placed" } as const;

export const TILE_AUTHORITY_REFUSED: TilePlacement = {
  kind: "authority-refused",
};

export interface PlacedCanvas {
  readonly canvas: EpicCanvasState;
  readonly placement: CanvasReducerPlacement;
}

// ---------------------------------------------------------------------------
// Pane / tile helpers
// ---------------------------------------------------------------------------

function createEmptyPane(): TilePane {
  return {
    kind: "pane",
    id: uuidv4(),
    tabInstanceIds: [],
    activeTabId: null,
    previewTabId: null,
    activationHistory: [],
  };
}

/** Give a canvas with no layout its empty opener pane, marked seeded. */
export function ensureEmptyCanvasPane(state: EpicCanvasState): EpicCanvasState {
  if (state.root !== null) return state;
  const root: TilePane = { ...createEmptyPane(), seededOpener: true };
  return { ...state, root, activePaneId: root.id };
}

/** Take the seeded mark off the canvas's opener pane, wherever it now is. */
export function withoutSeededOpener(state: EpicCanvasState): EpicCanvasState {
  if (state.root === null) return state;
  const seeded = collectPanes(state.root).find(
    (pane) => pane.seededOpener === true,
  );
  if (seeded === undefined) return state;
  const root = replacePane(state.root, seeded.id, (current) => {
    const { seededOpener: _retired, ...pane } = current;
    return pane;
  });
  return { ...state, root };
}

function createPaneWithTab(
  node: EpicCanvasTileRef,
  preview: boolean,
): TilePane {
  return {
    kind: "pane",
    id: uuidv4(),
    tabInstanceIds: [node.instanceId],
    activeTabId: node.instanceId,
    previewTabId: preview ? node.instanceId : null,
    activationHistory: [node.instanceId],
  };
}

/** `rest` with `pane` put on its left, over half the canvas. */
function withPaneOnLeft(
  pane: TilePane,
  rest: TileLayoutNode,
  sizesByGroupId: TileTreeState["sizesByGroupId"],
): TileTreeState {
  const row =
    rest.kind === "group" && rest.direction === "horizontal" ? rest : null;
  const id = row?.id ?? uuidv4();
  const sizes = row === null ? [1] : sizesForGroup(sizesByGroupId, row);
  return {
    root: {
      kind: "group",
      id,
      direction: "horizontal",
      children: [pane, ...(row?.children ?? [rest])],
    },
    sizesByGroupId: {
      ...sizesByGroupId,
      [id]: [0.5, ...sizes.map((size) => size / 2)],
    },
  };
}

/**
 * Where a tile aimed at `pane` lands. A fixed pane keeps its one tile, so that
 * is the first pane beside it, or an empty one put there while it is alone.
 */
function landingFor(
  state: EpicCanvasState,
  pane: TilePane,
): { readonly state: EpicCanvasState; readonly pane: TilePane } {
  if (pane.fixed !== true) return { state, pane };
  const beside = paneBesideFixed(state.root);
  if (beside !== null) return { state, pane: beside };
  const empty = createEmptyPane();
  return {
    state: { ...state, ...withPaneOnLeft(pane, empty, state.sizesByGroupId) },
    pane: empty,
  };
}

function paneBesideFixed(root: TileLayoutNode | null): TilePane | null {
  return collectPanes(root).find((pane) => pane.fixed !== true) ?? null;
}

function withTile(
  tiles: TilesByInstanceId,
  node: EpicCanvasTileRef,
): TilesByInstanceId {
  return { ...tiles, [node.instanceId]: node };
}

function withoutTiles(
  tiles: TilesByInstanceId,
  instanceIds: ReadonlyArray<string>,
): TilesByInstanceId {
  const present = instanceIds.filter((id) => Object.hasOwn(tiles, id));
  if (present.length === 0) return tiles;
  const next: Record<string, EpicCanvasTileRef | undefined> = { ...tiles };
  for (const id of present) delete next[id];
  return next;
}

/** A pane's tab payloads in strip order, skipping unresolvable entries. */
export function paneTabRefs(
  state: EpicCanvasState,
  pane: TilePane,
): ReadonlyArray<EpicCanvasTileRef> {
  return pane.tabInstanceIds.flatMap((instanceId) => {
    const ref = state.tilesByInstanceId[instanceId];
    return ref === undefined ? [] : [ref];
  });
}

function prunePaneActivationHistory(
  pane: TilePane,
  tabInstanceIds: ReadonlyArray<string>,
): TilePane {
  const activationHistory = pruneActivationHistory(
    pane.activationHistory,
    tabInstanceIds,
  );
  return activationHistoryEqual(pane.activationHistory, activationHistory)
    ? pane
    : { ...pane, activationHistory };
}

function recordPaneActivation(pane: TilePane, tabId: string): TilePane {
  if (!pane.tabInstanceIds.includes(tabId)) return pane;
  const pruned = pruneActivationHistory(
    pane.activationHistory,
    pane.tabInstanceIds,
  );
  const activationHistory = [
    tabId,
    ...pruned.filter((instanceId) => instanceId !== tabId),
  ];
  if (
    pane.activeTabId === tabId &&
    activationHistoryEqual(pane.activationHistory, activationHistory)
  ) {
    return pane;
  }
  return { ...pane, activeTabId: tabId, activationHistory };
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

function activeGitFileDiffTileOfPane(
  state: EpicCanvasState,
  pane: TilePane,
): GitDiffTileRef | null {
  if (pane.activeTabId === null) return null;
  const activeTab = paneTabRefs(state, pane).find(
    (tab) => tab.instanceId === pane.activeTabId,
  );
  if (activeTab === undefined) return null;
  if (!isGitDiffTileRef(activeTab)) return null;
  return activeTab.diff.kind === "file" ? activeTab : null;
}

/**
 * The single-file git-diff tile the user is "looking at" on the canvas:
 * the focused pane's active tab when it is a file diff tile, otherwise
 * the unique pane whose active tab is a file diff tile. Two or more
 * candidate panes are ambiguous and resolve to null - the git panel
 * shows no active row rather than guessing.
 */
export function findActiveGitFileDiffTile(
  canvas: EpicCanvasState,
): GitDiffTileRef | null {
  const focusedPane =
    canvas.activePaneId === null
      ? null
      : findPaneById(canvas.root, canvas.activePaneId);
  const fromFocused =
    focusedPane === null
      ? null
      : activeGitFileDiffTileOfPane(canvas, focusedPane);
  if (fromFocused !== null) return fromFocused;

  const candidates = collectPanes(canvas.root)
    .map((pane) => activeGitFileDiffTileOfPane(canvas, pane))
    .filter((tile): tile is GitDiffTileRef => tile !== null);
  return candidates.length === 1 ? candidates[0] : null;
}

export interface PaneTabLocation {
  readonly pane: TilePane;
  readonly index: number;
  readonly instanceId: string;
  readonly ref: EpicCanvasTileRef;
}

/**
 * Locate an open tab by content id. Rebound browsers retain their original
 * node id, so their host identity is also accepted for sidebar/deep-link opens.
 *
 * For a host-bound kind, prefer {@link findPaneTabForRef}: ids minted by a
 * host (a chat, a shell) are unique per host, not globally.
 */
export function findPaneTabByContentId(
  state: EpicCanvasState,
  contentId: string,
): PaneTabLocation | null {
  for (const pane of collectPanes(state.root)) {
    for (let index = 0; index < pane.tabInstanceIds.length; index += 1) {
      const instanceId = pane.tabInstanceIds[index];
      const ref = state.tilesByInstanceId[instanceId];
      if (
        ref !== undefined &&
        (ref.id === contentId || tileContentId(ref) === contentId)
      ) {
        return { pane, index, instanceId, ref };
      }
    }
  }
  return null;
}

function tileContentId(ref: TileIdentity): string {
  if (
    ref.type === "browser-session" &&
    typeof ref.sessionId === "string" &&
    typeof ref.tabId === "string"
  ) {
    return browserSessionTileId({ sessionId: ref.sessionId, tabId: ref.tabId });
  }
  return ref.id;
}

/**
 * The identity a tab is deduped and looked up by: content id plus bound host,
 * for the kinds that have one. Deliberately structural - callers that hold a
 * ref-in-progress (a sidebar row about to open one) match on the same rule as
 * callers holding a finished `EpicCanvasTileRef`.
 */
export interface TileIdentity {
  readonly type?: string;
  readonly sessionId?: string | null;
  readonly tabId?: string | null;
  readonly id: string;
  readonly hostId?: string | null;
  readonly ownerUserId?: string;
  readonly publicId?: string | null | undefined;
}

function tileContentMatches(
  ref: EpicCanvasTileRef,
  node: TileIdentity,
): boolean {
  if (node.type === "chat" || node.type === "published-chat") {
    if (ref.type !== node.type || !isChatTabTileRef(ref)) return false;
    if (
      ref.type === "published-chat" &&
      node.ownerUserId !== undefined &&
      ref.ownerUserId !== node.ownerUserId
    )
      return false;
    // A tagged storage-address open needs a tile already qualified for that owner.
    if (
      node.type === "chat" &&
      (typeof node.publicId !== "string" || typeof ref.publicId !== "string") &&
      node.ownerUserId !== undefined &&
      ref.ownerUserId !== node.ownerUserId
    )
      return false;
    return sameChat(ref, node);
  }
  return ref.id === node.id || tileContentId(ref) === tileContentId(node);
}

/** The bound host of a tile kind that has one; null for the rest. */
function tileHostId(ref: TileIdentity): string | null {
  return ref.hostId ?? null;
}

function fillOpenChat(
  state: EpicCanvasState,
  held: EpicCanvasTileRef,
  incoming: EpicCanvasTileRef,
): EpicCanvasState {
  if (!isChatTabTileRef(held) || !isChatTabTileRef(incoming)) return state;
  const identified = fillMatchedChatPublicId(held, incoming);
  return identified === held
    ? state
    : {
        ...state,
        tilesByInstanceId: withTile(state.tilesByInstanceId, identified),
      };
}

/**
 * The dedup lookup an opener uses, holding the whole ref rather than an id
 * alone: same content id AND same bound host.
 *
 * Host-minted ids are unique per host, not globally - a cross-host clone
 * carries the source's chat and shell ids verbatim - so id equality alone
 * would let a door on host B focus host A's open tab and quietly hand back a
 * window bound to the wrong machine. Kinds with no host (artifacts, diffs)
 * compare null to null and dedup exactly as before.
 */
export function findPaneTabForRef(
  state: EpicCanvasState,
  node: TileIdentity,
): PaneTabLocation | null {
  return findPaneTabForRefExcept(state, node, null);
}

/**
 * {@link findPaneTabForRef} skipping one instance: a tile about to be replaced
 * is not a copy of what replaces it, even when the two share an identity.
 */
export function findPaneTabForRefExcept(
  state: EpicCanvasState,
  node: TileIdentity,
  exceptInstanceId: string | null,
): PaneTabLocation | null {
  const hostId = tileHostId(node);
  for (const pane of collectPanes(state.root)) {
    for (let index = 0; index < pane.tabInstanceIds.length; index += 1) {
      const instanceId = pane.tabInstanceIds[index];
      if (instanceId === exceptInstanceId) continue;
      const ref = state.tilesByInstanceId[instanceId];
      if (ref === undefined) continue;
      if (!tileContentMatches(ref, node) || tileHostId(ref) !== hostId)
        continue;
      return { pane, index, instanceId, ref };
    }
  }
  return null;
}

function canCheckEarlierChatTile(
  tile: EpicArtifactRef,
  requested: TileIdentity,
  checkedOwnerUserId: string | undefined,
): boolean {
  return (
    checkedOwnerUserId !== undefined &&
    typeof requested.publicId === "string" &&
    typeof tile.publicId !== "string"
  );
}

function matchesCheckedChatOwner(
  ownerUserId: string | undefined,
  checkedOwnerUserId: string | undefined,
): boolean {
  return (
    checkedOwnerUserId === undefined ||
    (ownerUserId ?? checkedOwnerUserId) === checkedOwnerUserId
  );
}

/** An address checked by the host can still be held by a different chat. */
export function findAddressTile(
  state: EpicCanvasState,
  node: TileIdentity,
  checkedOwnerUserId: string | undefined,
): { readonly hit: PaneTabLocation | null; readonly foreign: boolean } {
  let hit: PaneTabLocation | null = null;
  let legacy: PaneTabLocation | null = null;
  let foreign = false;
  for (const pane of collectPanes(state.root)) {
    for (let index = 0; index < pane.tabInstanceIds.length; index += 1) {
      const instanceId = pane.tabInstanceIds[index];
      const ref = state.tilesByInstanceId[instanceId];
      if (
        ref?.type !== "chat" ||
        ref.id !== node.id ||
        ref.hostId !== node.hostId
      )
        continue;
      if (!matchesCheckedChatOwner(ref.ownerUserId, checkedOwnerUserId)) {
        foreign = true;
        continue;
      }
      const location = { pane, index, instanceId, ref };
      if (canCheckEarlierChatTile(ref, node, checkedOwnerUserId)) {
        if (legacy === null) legacy = location;
        else foreign = true;
      } else if (sameChat(ref, node)) {
        hit ??= location;
      } else {
        foreign = true;
      }
    }
  }
  return {
    hit: hit ?? legacy,
    foreign: foreign || (hit !== null && legacy !== null),
  };
}

function activePaneOrFirst(state: EpicCanvasState): TilePane | null {
  if (state.root === null) return null;
  const active =
    state.activePaneId === null
      ? null
      : findPaneById(state.root, state.activePaneId);
  if (active !== null) return active;
  return findPaneById(state.root, firstPaneId(state.root));
}

// ---------------------------------------------------------------------------
// Pane-local tab list edits
// ---------------------------------------------------------------------------

interface InsertTabResult {
  readonly pane: TilePane;
  /** Instance id of a preview tab evicted by a preview insert, if any. */
  readonly removedPreviewInstanceId: string | null;
}

/**
 * Insert `instanceId` into `pane` at `index`, becoming the active tab. If
 * `preview` is true the inserted tab also becomes the pane's preview tab,
 * evicting any existing preview tab entirely (the caller must GC its
 * payload).
 */
function insertTabInstance(
  pane: TilePane,
  instanceId: string,
  index: number,
  preview: boolean,
): InsertTabResult {
  const clamped = Math.max(0, Math.min(index, pane.tabInstanceIds.length));
  const evictPreview = preview && pane.previewTabId !== null;
  const removedPreviewInstanceId = evictPreview ? pane.previewTabId : null;
  const withoutOldPreview = evictPreview
    ? pane.tabInstanceIds.filter((id) => id !== pane.previewTabId)
    : pane.tabInstanceIds;
  const insertAt = preview
    ? Math.min(clamped, withoutOldPreview.length)
    : clamped;
  const tabInstanceIds = [
    ...withoutOldPreview.slice(0, insertAt),
    instanceId,
    ...withoutOldPreview.slice(insertAt),
  ];
  const paneWithMembership = {
    ...pane,
    tabInstanceIds,
    activeTabId: instanceId,
    previewTabId: preview ? instanceId : pane.previewTabId,
  };
  return {
    pane: prunePaneActivationHistory(paneWithMembership, tabInstanceIds),
    removedPreviewInstanceId,
  };
}

/** Insert `instanceId` at `index` (clamped); `null` appends. */
function selectSyntheticFallback(
  pane: TilePane,
  removedIndex: number,
): string | null {
  if (pane.activationHistory.length > 0) return pane.activationHistory[0];
  if (pane.tabInstanceIds.length === 0) return null;
  return pane.tabInstanceIds[
    Math.min(removedIndex, pane.tabInstanceIds.length - 1)
  ];
}

/**
 * Remove the tab at `index` and prune history only. If the removed tab was
 * active, the active tab is cleared; callers that need source/close fallback
 * must opt into `removeTabAtIndexWithSyntheticFallback`.
 */
function removeTabAtIndexPruneOnly(
  pane: TilePane,
  index: number,
): { readonly pane: TilePane; readonly removedInstanceId: string | null } {
  if (index < 0 || index >= pane.tabInstanceIds.length) {
    return { pane, removedInstanceId: null };
  }
  const removed = pane.tabInstanceIds[index];
  const tabInstanceIds = [
    ...pane.tabInstanceIds.slice(0, index),
    ...pane.tabInstanceIds.slice(index + 1),
  ];
  const activeTabId =
    pane.activeTabId !== null && tabInstanceIds.includes(pane.activeTabId)
      ? pane.activeTabId
      : null;
  const previewTabId = pane.previewTabId === removed ? null : pane.previewTabId;
  const paneWithMembership = {
    ...pane,
    tabInstanceIds,
    activeTabId,
    previewTabId,
  };
  return {
    pane: prunePaneActivationHistory(paneWithMembership, tabInstanceIds),
    removedInstanceId: removed,
  };
}

/**
 * Remove the tab at `index` and, only when that tab was active, choose the
 * replacement synthetically from pruned history first and position second.
 * The fallback is not recorded as a committed activation.
 */
function removeTabAtIndexWithSyntheticFallback(
  pane: TilePane,
  index: number,
): { readonly pane: TilePane; readonly removedInstanceId: string | null } {
  const removed = removeTabAtIndexPruneOnly(pane, index);
  if (
    removed.removedInstanceId === null ||
    pane.activeTabId !== removed.removedInstanceId
  ) {
    return removed;
  }
  const activeTabId = selectSyntheticFallback(removed.pane, index);
  return {
    ...removed,
    pane:
      removed.pane.activeTabId === activeTabId
        ? removed.pane
        : { ...removed.pane, activeTabId },
  };
}

/**
 * Resolve a pane's active tab and its index, mirroring the renderer's
 * fallback (`activeTabId === null` -> first tab). `null` for empty panes.
 */
function resolveActiveTabInstance(
  pane: TilePane,
): { readonly instanceId: string; readonly index: number } | null {
  if (pane.tabInstanceIds.length === 0) return null;
  const found =
    pane.activeTabId === null
      ? -1
      : pane.tabInstanceIds.indexOf(pane.activeTabId);
  const index = found === -1 ? 0 : found;
  return { instanceId: pane.tabInstanceIds[index], index };
}

// ---------------------------------------------------------------------------
// Seed / clone
// ---------------------------------------------------------------------------

function seedRootPane(
  node: EpicCanvasTileRef,
  preview: boolean,
): EpicCanvasState {
  const pane = createPaneWithTab(node, preview);
  return {
    root: pane,
    activePaneId: pane.id,
    tilesByInstanceId: { [node.instanceId]: node },
    sizesByGroupId: {},
  };
}

/** Canvas containing exactly one pane with one tab (tear-off, open-in-new-tab). */
export function createSingleTileCanvas(
  node: EpicCanvasTileRef,
): EpicCanvasState {
  return seedRootPane(node, false);
}

/**
 * Deep-clone a canvas with fresh pane/group ids AND fresh per-tab
 * `instanceId`s so cloned canvases never share a tab identity (content `id`
 * is preserved). `activePaneId` and `sizesByGroupId` are remapped through
 * the same id maps.
 */
export function cloneEpicCanvasState(state: EpicCanvasState): EpicCanvasState {
  if (state.root === null) return createEmptyCanvas();
  const paneIdMap = new Map<string, string>();
  const tiles: Record<string, EpicCanvasTileRef> = {};
  const sizes: Record<string, ReadonlyArray<number>> = {};

  function cloneNode(node: TileLayoutNode): TileLayoutNode {
    if (node.kind === "group") {
      const id = uuidv4();
      const stored = state.sizesByGroupId[node.id];
      if (stored !== undefined) sizes[id] = stored;
      return {
        kind: "group",
        id,
        direction: node.direction,
        children: node.children.map(cloneNode),
      };
    }
    const paneId = uuidv4();
    paneIdMap.set(node.id, paneId);
    const instanceIdMap = new Map<string, string>();
    const tabInstanceIds = node.tabInstanceIds.map((instanceId) => {
      const nextInstanceId = uuidv4();
      instanceIdMap.set(instanceId, nextInstanceId);
      const ref = state.tilesByInstanceId[instanceId];
      if (ref !== undefined) {
        tiles[nextInstanceId] = { ...ref, instanceId: nextInstanceId };
      }
      return nextInstanceId;
    });
    const remap = (instanceId: string | null): string | null =>
      instanceId === null ? null : (instanceIdMap.get(instanceId) ?? null);
    const activationHistory = node.activationHistory.flatMap((instanceId) => {
      const nextInstanceId = instanceIdMap.get(instanceId);
      return nextInstanceId === undefined ? [] : [nextInstanceId];
    });
    const pane: TilePane = {
      kind: "pane",
      id: paneId,
      tabInstanceIds,
      activeTabId: remap(node.activeTabId),
      previewTabId: remap(node.previewTabId),
      activationHistory,
    };
    if (node.role === undefined) return pane;
    return { ...pane, role: node.role };
  }

  const root = cloneNode(state.root);
  return {
    root,
    activePaneId:
      state.activePaneId === null
        ? null
        : (paneIdMap.get(state.activePaneId) ?? null),
    tilesByInstanceId: tiles,
    sizesByGroupId: sizes,
  };
}

// ---------------------------------------------------------------------------
// Open
// ---------------------------------------------------------------------------

/**
 * Open a tile in the canvas. Global dedup: if the content is already open in
 * any pane, focus that tab. Otherwise insert into the active pane. Seeds a
 * root pane when the canvas is empty.
 *
 * `preview` controls the VS Code-style single-click semantics:
 *
 * - `preview: false` (permanent open): the new tab is a regular pinned tab.
 *   Re-opening a tab that is currently the pane's preview promotes it to
 *   permanent (clears `previewTabId`).
 * - `preview: true`: the new tab becomes the pane's preview tab, replacing
 *   (and GC-ing the payload of) any existing preview tab in the destination
 *   pane. Focusing an already-open tab never demotes it to preview.
 *
 * No-op (same reference) when the tab is already active in the already
 * focused pane and no preview promotion applies.
 */
export function openTile(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
  preview: boolean,
  preferredPaneId: string | null,
): EpicCanvasState {
  return placeTile(state, node, preview, preferredPaneId).canvas;
}

/** {@link openTile}, reporting the instance the open landed on. */
export function placeTile(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
  preview: boolean,
  preferredPaneId: string | null,
): PlacedCanvas {
  const created: TilePlacement = {
    kind: "created",
    instanceId: node.instanceId,
  };
  if (state.root === null) {
    return { canvas: seedRootPane(node, preview), placement: created };
  }
  const existing = findPaneTabForRef(state, node);
  if (existing !== null) {
    const filled = fillOpenChat(state, existing.ref, node);
    const focused: TilePlacement = {
      kind: "focused-existing",
      instanceId: existing.instanceId,
    };
    const root = replacePane(state.root, existing.pane.id, (pane) => {
      const previewTabId =
        !preview && pane.previewTabId === existing.instanceId
          ? null
          : pane.previewTabId;
      const paneWithPreview =
        previewTabId === pane.previewTabId ? pane : { ...pane, previewTabId };
      return recordPaneActivation(paneWithPreview, existing.instanceId);
    });
    if (root === state.root && state.activePaneId === existing.pane.id) {
      return { canvas: filled, placement: focused };
    }
    return {
      canvas: { ...filled, root, activePaneId: existing.pane.id },
      placement: focused,
    };
  }
  // Prefer `preferredPaneId` (e.g. a history entry's original pane) when it
  // still exists in the tree; otherwise fall back to the active pane, same
  // as every other caller.
  const preferredPane =
    preferredPaneId === null ? null : findPaneById(state.root, preferredPaneId);
  const target = preferredPane ?? activePaneOrFirst(state);
  if (target === null) return { canvas: state, placement: TILE_NOT_PLACED };
  if (target.fixed === true) {
    const landing = landingFor(state, target);
    return placeTile(landing.state, node, preview, landing.pane.id);
  }

  // Fill-in-place: a permanent open while the active tab is a blank "New tab"
  // replaces that blank at its index rather than stacking a second tab (browser
  // new-tab semantics; mirrors `openTileInPane`). Without this, opening content
  // over the placeholder blank an empty epic seeds - e.g. a terminal tile
  // landing after `EmptyEpicBlankRoot` runs - leaves a phantom "New tab" beside
  // it. Preview opens keep appending: a hover-preview must not consume a blank.
  const active = preview ? null : resolveActiveTabInstance(target);
  const activeRef =
    active === null
      ? null
      : (state.tilesByInstanceId[active.instanceId] ?? null);
  if (active !== null && activeRef !== null && isBlankTileRef(activeRef)) {
    const tabInstanceIds = target.tabInstanceIds.map((id, index) =>
      index === active.index ? node.instanceId : id,
    );
    const root = replacePane(state.root, target.id, (pane) => {
      const nextPane = prunePaneActivationHistory(
        {
          ...pane,
          tabInstanceIds,
          activeTabId: node.instanceId,
          previewTabId:
            pane.previewTabId === active.instanceId ? null : pane.previewTabId,
        },
        tabInstanceIds,
      );
      return recordPaneActivation(nextPane, node.instanceId);
    });
    return {
      canvas: {
        ...state,
        root,
        activePaneId: target.id,
        tilesByInstanceId: withTile(
          withoutTiles(state.tilesByInstanceId, [active.instanceId]),
          node,
        ),
      },
      placement: created,
    };
  }

  return {
    canvas: insertTileInPane(state, target, node, preview),
    placement: created,
  };
}

/**
 * Restore one exact historical tile instance as a preview. Unlike
 * {@link openTile}, this deliberately bypasses content-id dedup: opener paths
 * can create two views of the same content under different instance ids, and
 * history must recreate the specific instance addressed by the landing URL.
 */
export function restoreTilePreview(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
  preferredPaneId: string | null,
): EpicCanvasState {
  if (state.root === null) return seedRootPane(node, true);
  const preferredPane =
    preferredPaneId === null ? null : findPaneById(state.root, preferredPaneId);
  const target = preferredPane ?? activePaneOrFirst(state);
  if (target === null) return state;
  const landing = landingFor(state, target);
  return insertTileInPane(landing.state, landing.pane, node, true);
}

function withPaneRole(
  state: EpicCanvasState,
  paneId: string,
  role: TilePaneRole,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null || pane.role === role) return state;
  const root = replacePane(state.root, paneId, (current) => ({
    ...current,
    role,
  }));
  if (root === state.root) return state;
  return { ...state, root };
}

/**
 * `node` in the canvas's one pane, stamped `role`, when that pane is empty:
 * a first visit's opener, or what a closed last tab leaves. `null` when the
 * canvas holds a tab or more than one pane.
 */
function fillEmptyRootPane(
  state: EpicCanvasState,
  root: TileLayoutNode,
  node: EpicCanvasTileRef,
  role: TilePaneRole,
): EpicCanvasState | null {
  if (root.kind !== "pane" || root.tabInstanceIds.length > 0) return null;
  return withPaneRole(
    insertTileInPane(state, root, node, false),
    root.id,
    role,
  );
}

/**
 * Open `node` in the pane whose role is `threads`.
 *
 * An id already open in any pane is focused there and not moved. Otherwise
 * the tile joins the threads pane, or a new one split to the right of the
 * bots pane (or of the first pane, when the canvas has no bots pane). A
 * layout saved before roles can hold bots in more than one pane: the new pane
 * then goes to the right of all of them, or, where the depth cap refuses
 * that, of the last. An empty canvas, or its one empty pane, becomes a
 * threads pane, which is the full width. A split the depth cap refuses
 * leaves the canvas unchanged.
 */
export function openTileInSidePane(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
): EpicCanvasState {
  if (findPaneTabForRef(state, node) !== null) {
    return openTile(state, node, false, null);
  }
  if (state.root === null) {
    const seeded = seedRootPane(node, false);
    if (seeded.activePaneId === null) return seeded;
    return withPaneRole(seeded, seeded.activePaneId, "threads");
  }
  const filled = fillEmptyRootPane(state, state.root, node, "threads");
  if (filled !== null) return filled;
  const threadsPane = findPaneByRole(state.root, "threads");
  if (threadsPane !== null) {
    return insertTileInPane(state, threadsPane, node, false);
  }
  const botsPanes = collectPanes(state.root).filter(
    (pane) => pane.role === "bots",
  );
  if (botsPanes.length > 1) {
    const beside = threadsPaneRightOf(
      state,
      state.root,
      botsPanes.map((pane) => pane.id),
      node,
    );
    if (beside !== null) return beside;
  }
  const lastBotsPane = botsPanes.at(-1);
  const anchorId =
    lastBotsPane === undefined ? firstPaneId(state.root) : lastBotsPane.id;
  const split = splitPaneAtEdge(state, anchorId, "right", {
    kind: "node",
    node,
  });
  if (split === state || split.activePaneId === null) return split;
  return withPaneRole(split, split.activePaneId, "threads");
}

/**
 * `node` in a new threads pane to the right of every pane in `paneIds`
 * ({@link insertPaneRightOfPanes}), made the active pane; `null` when the
 * depth cap refuses it.
 */
function threadsPaneRightOf(
  state: EpicCanvasState,
  root: TileLayoutNode,
  paneIds: ReadonlyArray<string>,
  node: EpicCanvasTileRef,
): EpicCanvasState | null {
  const pane = createPaneWithTab(node, false);
  const insertion = insertPaneRightOfPanes({
    state: { root, sizesByGroupId: state.sizesByGroupId },
    paneIds,
    newPane: pane,
    createGroupId: uuidv4,
  });
  if (insertion === null) return null;
  return withPaneRole(
    {
      ...state,
      tilesByInstanceId: withTile(state.tilesByInstanceId, node),
      root: insertion.root,
      sizesByGroupId: insertion.sizesByGroupId,
      activePaneId: pane.id,
    },
    pane.id,
    "threads",
  );
}

/**
 * Open `node` in the pane whose role is `bots`.
 *
 * An id already open in any pane is focused there and not moved. Otherwise
 * the tile joins the bots pane, or a new one split to the left of the first
 * pane, so the bot comes back on the left. An empty canvas, or its one empty
 * pane, becomes a bots pane, which is the full width. A split the depth cap
 * refuses leaves the canvas unchanged.
 */
export function openTileInBotsPane(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
): EpicCanvasState {
  if (findPaneTabForRef(state, node) !== null) {
    return openTile(state, node, false, null);
  }
  if (state.root === null) {
    const seeded = seedRootPane(node, false);
    if (seeded.activePaneId === null) return seeded;
    return withPaneRole(seeded, seeded.activePaneId, "bots");
  }
  const filled = fillEmptyRootPane(state, state.root, node, "bots");
  if (filled !== null) return filled;
  const botsPane = findPaneByRole(state.root, "bots");
  if (botsPane !== null) {
    const landing = landingFor(state, botsPane);
    return insertTileInPane(landing.state, landing.pane, node, false);
  }
  const split = splitPaneAtEdge(state, firstPaneId(state.root), "left", {
    kind: "node",
    node,
  });
  if (split === state || split.activePaneId === null) return split;
  return withPaneRole(split, split.activePaneId, "bots");
}

/**
 * Fill one empty pane with `nodes` and stamp it `bots`.
 *
 * `nodes` is already ordered most-recent first; the first becomes the
 * active, leftmost tab. A pane that already has tabs is left untouched, so
 * a saved layout is never rewritten. An empty canvas grows that one pane.
 * No-op when `nodes` is empty.
 */
export function seedBotTabs(
  state: EpicCanvasState,
  paneId: string | null,
  nodes: ReadonlyArray<EpicCanvasTileRef>,
): EpicCanvasState {
  if (nodes.length === 0) return state;
  if (state.root === null) {
    return canvasWithBotPane(state, paneId ?? uuidv4(), nodes);
  }
  if (paneId === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null || pane.tabInstanceIds.length > 0) return state;
  return canvasWithBotPane(state, paneId, nodes);
}

/**
 * Give a layout saved before bots and threads panes their roles: a pane
 * holding one of the task's bots becomes a bots pane, and one holding a thread
 * and no bot a threads pane. Every pane keeps its tabs, their order, its
 * active and preview tab and its place, tool tiles included. `roleOfChat`
 * names the pane a chat makes, or `null` for one that makes none (a child
 * agent's, an artifact's, one not classified yet).
 *
 * Only a layout with no pane in either role is read, so a layout is upgraded
 * once: after that, how the person arranges its panes is theirs.
 */
export function withLegacyTaskPaneRoles(
  state: EpicCanvasState,
  roleOfChat: (chatId: string) => TilePaneRole | null,
): EpicCanvasState {
  if (state.root === null) return state;
  const panes = collectPanes(state.root);
  if (panes.some((pane) => pane.role !== undefined)) return state;
  let root = state.root;
  for (const pane of panes) {
    const role = legacyPaneRole(pane, state.tilesByInstanceId, roleOfChat);
    if (role === null) continue;
    root = replacePane(root, pane.id, (current) => ({ ...current, role }));
  }
  if (root === state.root) return state;
  return { ...state, root };
}

/** A bot anywhere in the pane makes it the bots pane; else a thread, threads. */
function legacyPaneRole(
  pane: TilePane,
  tiles: TilesByInstanceId,
  roleOfChat: (chatId: string) => TilePaneRole | null,
): TilePaneRole | null {
  let role: TilePaneRole | null = null;
  for (const instanceId of pane.tabInstanceIds) {
    const tile = tiles[instanceId];
    const chatId = tile === undefined ? null : tileChatId(tile);
    if (chatId === null) continue;
    const chatRole = roleOfChat(chatId);
    if (chatRole === "bots") return "bots";
    if (chatRole === "threads") role = "threads";
  }
  return role;
}

/**
 * The canvas with the chat `node` names in a fixed pane on the left. A tile
 * already showing that chat, live or as its published copy, is the one kept,
 * and every other tile keeps its pane and order to the right. A fixed pane
 * already there keeps its chat while `isBot` holds for it.
 */
export function withFixedChatPane(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
  isBot: (chatId: string) => boolean,
): EpicCanvasState {
  if (!isChatTabTileRef(node)) return state;
  const fixed = findFixedPane(state.root);
  if (fixed === null) {
    return withChatFixedOnLeft(state, node, findTabOfChat(state, node));
  }
  const [instanceId] = fixed.tabInstanceIds;
  const held = state.tilesByInstanceId[instanceId];
  const heldId = held === undefined ? null : tileChatId(held);
  if (held !== undefined && isChatTabTileRef(held)) {
    if (sameChat(held, node)) return fillOpenChat(state, held, node);
    if (heldId !== null && isBot(heldId)) return state;
  }
  return replaceTab(state, fixed.id, instanceId, node);
}

interface ChatTab {
  readonly pane: TilePane;
  readonly ref: EpicCanvasTileRef;
}

function findTabOfChat(
  state: EpicCanvasState,
  chat: ChatIdentity,
): ChatTab | null {
  for (const pane of collectPanes(state.root)) {
    const ref = paneTabRefs(state, pane).find(
      (tile) => isChatTabTileRef(tile) && sameChat(tile, chat),
    );
    if (ref !== undefined) return { pane, ref };
  }
  return null;
}

function withChatFixedOnLeft(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
  open: ChatTab | null,
): EpicCanvasState {
  const ref =
    open !== null && isChatTabTileRef(open.ref) && isChatTabTileRef(node)
      ? fillMatchedChatPublicId(open.ref, node)
      : (open?.ref ?? node);
  const rest =
    open === null ? state : closeTab(state, open.pane.id, ref.instanceId);
  const tilesByInstanceId = withTile(rest.tilesByInstanceId, ref);
  const pane: TilePane = {
    ...createPaneWithTab(ref, false),
    role: "bots",
    fixed: true,
  };
  const { root } = rest;
  if (
    root === null ||
    collectPanes(root).every((other) => other.tabInstanceIds.length === 0)
  ) {
    // A pane the chat had to itself keeps its id, which keeps the chat mounted.
    const id = open?.pane.id ?? pane.id;
    return {
      root: { ...pane, id },
      activePaneId: id,
      tilesByInstanceId,
      sizesByGroupId: {},
    };
  }
  const inFront =
    open !== null &&
    state.activePaneId === open.pane.id &&
    resolveActiveTabInstance(open.pane)?.instanceId === ref.instanceId;
  return {
    ...withPaneOnLeft(pane, root, rest.sizesByGroupId),
    activePaneId: inFront ? pane.id : rest.activePaneId,
    tilesByInstanceId,
  };
}

function tileChatId(tile: EpicCanvasTileRef): string | null {
  if (tile.type === "chat") return tile.id;
  if (isPublishedChatTileRef(tile)) return tile.chatId;
  return null;
}

function canvasWithBotPane(
  state: EpicCanvasState,
  paneId: string,
  nodes: ReadonlyArray<EpicCanvasTileRef>,
): EpicCanvasState {
  const activeId = nodes[0].instanceId;
  const pane: TilePane = {
    kind: "pane",
    id: paneId,
    tabInstanceIds: nodes.map((node) => node.instanceId),
    activeTabId: activeId,
    previewTabId: null,
    activationHistory: [activeId],
    role: "bots",
  };
  const root =
    state.root === null ? pane : replacePane(state.root, paneId, () => pane);
  let tiles = state.tilesByInstanceId;
  for (const node of nodes) {
    tiles = withTile(tiles, node);
  }
  const keepActive =
    state.activePaneId !== null &&
    state.activePaneId !== paneId &&
    findPaneById(root, state.activePaneId) !== null;
  return {
    ...state,
    root,
    activePaneId: keepActive ? state.activePaneId : paneId,
    tilesByInstanceId: tiles,
  };
}

function insertTileInPane(
  state: EpicCanvasState,
  target: TilePane,
  node: EpicCanvasTileRef,
  preview: boolean,
): EpicCanvasState {
  if (state.root === null) return seedRootPane(node, preview);
  const inserted = insertTabInstance(
    target,
    node.instanceId,
    target.tabInstanceIds.length,
    preview,
  );
  const root = replacePane(state.root, target.id, () =>
    recordPaneActivation(inserted.pane, node.instanceId),
  );
  const tilesWithNode = withTile(state.tilesByInstanceId, node);
  return {
    ...state,
    root,
    activePaneId: target.id,
    tilesByInstanceId:
      inserted.removedPreviewInstanceId === null
        ? tilesWithNode
        : withoutTiles(tilesWithNode, [inserted.removedPreviewInstanceId]),
  };
}

/**
 * Register a tile as a tab in the active pane WITHOUT changing the active
 * tab/pane. Used to persist a server-created terminal (the worktree setup
 * terminal) as a real saved tab - so it survives a restart like a
 * user-opened terminal - without yanking the user off the chat they are
 * reading. Idempotent: if the tile is already open anywhere, it is left
 * untouched, and is the one reported.
 */
export function placeTileInBackgroundTab(
  state: EpicCanvasState,
  node: EpicCanvasTileRef,
): PlacedCanvas {
  const notPlaced: PlacedCanvas = { canvas: state, placement: TILE_NOT_PLACED };
  if (state.root === null) return notPlaced;
  const existing = findPaneTabForRef(state, node);
  if (existing !== null) {
    return {
      canvas: fillOpenChat(state, existing.ref, node),
      placement: { kind: "focused-existing", instanceId: existing.instanceId },
    };
  }
  const target = activePaneOrFirst(state);
  if (target === null) return notPlaced;
  const landing = landingFor(state, target);
  if (landing.state.root === null) return notPlaced;
  const root = replacePane(landing.state.root, landing.pane.id, (pane) => ({
    ...pane,
    tabInstanceIds: [...pane.tabInstanceIds, node.instanceId],
  }));
  if (root === state.root) return notPlaced;
  return {
    canvas: {
      ...landing.state,
      root,
      tilesByInstanceId: withTile(state.tilesByInstanceId, node),
    },
    placement: { kind: "created", instanceId: node.instanceId },
  };
}

/**
 * Open `ref` into an explicit `paneId` as a fresh tab instance, bypassing
 * global dedup. Unlike {@link openTile}, this is the opener's path: it
 * never focuses an already-open tab and never falls back to the active pane.
 *
 * - mints a fresh `instanceId` (a second view of the same content `id` is
 *   allowed - the two tabs differ only by `instanceId`),
 * - inserts into the explicit pane (no active-pane resolution),
 * - makes the target pane and the new tab active.
 *
 * `mode` mirrors the three whole-canvas openers so one pane-scoped call
 * covers all of them: `permanent` is a pinned tab, `preview` also claims the
 * pane's preview slot (evicting and GC-ing the previous preview, like
 * `openTile(..., preview: true)`), and `background` only adds membership -
 * `activeTabId` / `activePaneId` are untouched, like
 * {@link placeTileInBackgroundTab}.
 *
 * `index` is the strip position; `null` appends.
 *
 * Fill-in-place: when the pane's active tab is a blank "New tab", the picked
 * content replaces it at the same index (browser new-tab semantics). Only for
 * `permanent` + `index: null` - a positioned or preview open never eats a
 * blank.
 *
 * No-op (`not-placed`) when the canvas is empty or `paneId` does not
 * resolve to a pane. A pane open is `created` under the id it minted, never
 * under `ref`'s.
 */
export function placeTileInPane(
  state: EpicCanvasState,
  paneId: string,
  ref: EpicCanvasTileRef,
  options: PaneTileOpenOptions,
): PlacedCanvas {
  const { mode, index } = options;
  const notPlaced: PlacedCanvas = { canvas: state, placement: TILE_NOT_PLACED };
  if (state.root === null) return notPlaced;
  const target = findPaneById(state.root, paneId);
  if (target === null) return notPlaced;
  if (target.fixed === true) {
    const landing = landingFor(state, target);
    return placeTileInPane(landing.state, landing.pane.id, ref, options);
  }
  const node: EpicCanvasTileRef = { ...ref, instanceId: uuidv4() };
  const created: TilePlacement = {
    kind: "created",
    instanceId: node.instanceId,
  };

  // Background: membership only. Same contract as `openTileInBackgroundTab`
  // (no active tab/pane change), just into an explicit pane.
  if (mode === "background") {
    const root = replacePane(state.root, paneId, (pane) => ({
      ...pane,
      // `toSpliced` clamps past the end on its own; the `max` keeps a
      // negative index off the "count from the end" path.
      tabInstanceIds: pane.tabInstanceIds.toSpliced(
        index === null ? pane.tabInstanceIds.length : Math.max(0, index),
        0,
        node.instanceId,
      ),
    }));
    return {
      canvas: {
        ...state,
        root,
        tilesByInstanceId: withTile(state.tilesByInstanceId, node),
      },
      placement: created,
    };
  }

  // Fill-in-place only for an unpositioned permanent open: an explicit index
  // is a position, and a preview must not consume a blank (same rule as
  // `openTile`).
  const active =
    mode === "permanent" && index === null
      ? resolveActiveTabInstance(target)
      : null;
  const activeRef =
    active === null
      ? null
      : (state.tilesByInstanceId[active.instanceId] ?? null);

  if (active !== null && activeRef !== null && isBlankTileRef(activeRef)) {
    const tabInstanceIds = target.tabInstanceIds.map((id, at) =>
      at === active.index ? node.instanceId : id,
    );
    // Replace the blank in place; clear preview if it pointed at the blank.
    const root = replacePane(state.root, paneId, (pane) => {
      const nextPane = prunePaneActivationHistory(
        {
          ...pane,
          tabInstanceIds,
          activeTabId: node.instanceId,
          previewTabId:
            pane.previewTabId === active.instanceId ? null : pane.previewTabId,
        },
        tabInstanceIds,
      );
      return recordPaneActivation(nextPane, node.instanceId);
    });
    return {
      canvas: {
        ...state,
        root,
        activePaneId: paneId,
        tilesByInstanceId: withTile(
          withoutTiles(state.tilesByInstanceId, [active.instanceId]),
          node,
        ),
      },
      placement: created,
    };
  }

  const inserted = insertTabInstance(
    target,
    node.instanceId,
    index ?? target.tabInstanceIds.length,
    mode === "preview",
  );
  const root = replacePane(state.root, paneId, () =>
    recordPaneActivation(inserted.pane, node.instanceId),
  );
  const tilesWithNode = withTile(state.tilesByInstanceId, node);
  return {
    canvas: {
      ...state,
      root,
      activePaneId: paneId,
      tilesByInstanceId:
        inserted.removedPreviewInstanceId === null
          ? tilesWithNode
          : withoutTiles(tilesWithNode, [inserted.removedPreviewInstanceId]),
    },
    placement: created,
  };
}

/**
 * Take a tile that nothing shows off the canvas, the way a preview's replacement
 * does: membership and payload go, and nothing about the tile's content is
 * asked to close (a terminal keeps running). Activation is not touched, so this
 * is for a tile that is not its pane's active one.
 */
export function evictTileWithoutClosing(
  state: EpicCanvasState,
  instanceId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = collectPanes(state.root).find((candidate) =>
    candidate.tabInstanceIds.includes(instanceId),
  );
  if (pane === undefined) return state;
  if (pane.tabInstanceIds.length === 1 && findFixedPane(state.root) !== null) {
    return closePane(state, pane.id);
  }
  const removed = removeTabAtIndexPruneOnly(
    pane,
    pane.tabInstanceIds.indexOf(instanceId),
  );
  return {
    ...state,
    root: replacePane(state.root, pane.id, () => removed.pane),
    tilesByInstanceId: withoutTiles(state.tilesByInstanceId, [instanceId]),
  };
}

/**
 * The tile keeps its place whatever opens next: a pane's preview is what the next
 * preview there evicts, so a tile that is held some other way gives the slot up.
 */
export function promotePreviewTile(
  state: EpicCanvasState,
  instanceId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = collectPanes(state.root).find(
    (candidate) => candidate.previewTabId === instanceId,
  );
  if (pane === undefined) return state;
  return promotePreview(state, pane.id);
}

/** Open the picker without adding a redundant tab to an empty pane. */
export function openBlankTabInPane(
  state: EpicCanvasState,
  paneId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const target = findPaneById(state.root, paneId);
  if (target === null) return state;
  if (target.fixed === true) {
    const landing = landingFor(state, target);
    return openBlankTabInPane(landing.state, landing.pane.id);
  }
  if (target.tabInstanceIds.length === 0)
    return state.activePaneId === paneId
      ? state
      : { ...state, activePaneId: paneId };
  const blankId = target.tabInstanceIds.find(
    (id) => state.tilesByInstanceId[id]?.type === "blank",
  );
  if (blankId !== undefined) {
    const root = replacePane(state.root, paneId, (pane) =>
      recordPaneActivation(pane, blankId),
    );
    if (root === state.root && state.activePaneId === paneId) return state;
    return { ...state, root, activePaneId: paneId };
  }
  const node = makeBlankTileRef();
  const inserted = insertTabInstance(
    target,
    node.instanceId,
    target.tabInstanceIds.length,
    false,
  );
  const root = replacePane(state.root, paneId, () =>
    recordPaneActivation(inserted.pane, node.instanceId),
  );
  return {
    ...state,
    root,
    activePaneId: paneId,
    tilesByInstanceId: withTile(state.tilesByInstanceId, node),
  };
}

// ---------------------------------------------------------------------------
// Activation / preview
// ---------------------------------------------------------------------------

/** Promote the pane's preview tab to permanent (clear `previewTabId`). */
export function promotePreview(
  state: EpicCanvasState,
  paneId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const root = replacePane(state.root, paneId, (pane) =>
    pane.previewTabId === null ? pane : { ...pane, previewTabId: null },
  );
  if (root === state.root) return state;
  return { ...state, root };
}

/**
 * Restore a pane's preview slot to `previewTabId`, the inverse of
 * `promotePreview`.
 *
 * Dragging a preview tile promotes it on drag start, so a CANCELLED drag would
 * otherwise leave the promotion behind - a state residual, which is exactly
 * what `Esc restores order and geometry exactly` forbids. Only restores when
 * that tile is still in the pane, so a cancel cannot resurrect a preview for a
 * tab that has since gone.
 *
 * It also refuses when the pane's preview slot has been claimed by a DIFFERENT
 * tile since the drag began - agent activity can open a new preview mid-drag,
 * and restoring over it would evict a preview this gesture never touched.
 * Cancel must undo its own promotion, not the pane's current state.
 */
export function restorePreview(
  state: EpicCanvasState,
  paneId: string,
  previewTabId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const root = replacePane(state.root, paneId, (pane) =>
    pane.tabInstanceIds.includes(previewTabId) && pane.previewTabId === null
      ? { ...pane, previewTabId }
      : pane,
  );
  if (root === state.root) return state;
  return { ...state, root };
}

/**
 * Set the active tab within a pane; also focus that pane globally.
 * `tabId` is a tab `instanceId`.
 */
export function setActiveTab(
  state: EpicCanvasState,
  paneId: string,
  tabId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null) return state;
  if (!pane.tabInstanceIds.includes(tabId)) return state;
  if (pane.activeTabId === tabId && state.activePaneId === paneId) {
    return state;
  }
  const root = replacePane(state.root, paneId, (current) =>
    recordPaneActivation(current, tabId),
  );
  return { ...state, root, activePaneId: paneId };
}

/** Set the globally-active pane without changing its active tab. */
export function setActivePane(
  state: EpicCanvasState,
  paneId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  if (state.activePaneId === paneId) return state;
  if (findPaneById(state.root, paneId) === null) return state;
  return { ...state, activePaneId: paneId };
}

// ---------------------------------------------------------------------------
// Close
// ---------------------------------------------------------------------------

/**
 * Close the tab `tabId` (an instanceId) from `paneId`. Cascade: if removal
 * empties the pane AND it isn't the root, the pane is removed and its parent
 * group shrinks (dissolving when one child remains). The root pane is
 * preserved as an empty drop zone.
 */
export function closeTab(
  state: EpicCanvasState,
  paneId: string,
  tabId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null) return state;
  const index = pane.tabInstanceIds.indexOf(tabId);
  if (index === -1) return state;
  const removed =
    pane.activeTabId === tabId
      ? removeTabAtIndexWithSyntheticFallback(pane, index)
      : removeTabAtIndexPruneOnly(pane, index);
  // A picker tab is temporary UI; dismissing it must not close its split.
  if (
    removed.pane.tabInstanceIds.length > 0 ||
    state.tilesByInstanceId[tabId]?.type === "blank"
  ) {
    const root = replacePane(state.root, paneId, () => removed.pane);
    return {
      ...state,
      root,
      tilesByInstanceId: withoutTiles(state.tilesByInstanceId, [tabId]),
    };
  }
  return closePane(state, paneId);
}

/**
 * Replace the tab `instanceId` in `paneId` with `node`, in place.
 *
 * The replacement takes the old tab's slot: same index, active if the old
 * one was active, the pane's preview if the old one was, and its place in the
 * activation history. The old payload leaves `tilesByInstanceId`; nothing is
 * appended, so no pane dissolves and no sibling moves.
 *
 * Dedup holds here as it does for {@link openTile}: when `node` is already
 * open under another instance (same content id and bound host), that tab is
 * the one focused and the old tab is simply closed - two tabs for one content
 * on one host is what `findPaneTabForRef` exists to prevent.
 *
 * No-op (same reference) when `instanceId` is not a tab of `paneId`.
 */
export function replaceTab(
  state: EpicCanvasState,
  paneId: string,
  instanceId: string,
  node: EpicCanvasTileRef,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null || !pane.tabInstanceIds.includes(instanceId)) return state;
  // Another tab already holding `node` takes over; the outgoing tab itself,
  // which may share `node`'s identity (a terminal giving way to the chat it
  // became), is swapped in place, keeping its pane, split and position.
  // When closing a duplicate that is NOT the active tab, leave focus where the
  // user is instead of stealing it to the existing tab.
  const other = findPaneTabForRefExcept(state, node, instanceId);
  if (other !== null && pane.fixed === true) {
    // A fixed pane can't close its tile, so the other tab gives way.
    const without = closeTab(state, other.pane.id, other.instanceId);
    const replacement =
      isChatTabTileRef(node) && isChatTabTileRef(other.ref)
        ? fillMatchedChatPublicId(node, other.ref)
        : node;
    return replaceTab(without, paneId, instanceId, replacement);
  }
  if (other !== null) {
    const wasActive =
      state.activePaneId === paneId && pane.activeTabId === instanceId;
    const closed = closeTab(
      fillOpenChat(state, other.ref, node),
      paneId,
      instanceId,
    );
    return wasActive ? openTile(closed, node, false, null) : closed;
  }
  const rename = (id: string): string =>
    id === instanceId ? node.instanceId : id;
  const root = replacePane(state.root, paneId, (current) => ({
    ...current,
    tabInstanceIds: current.tabInstanceIds.map(rename),
    activeTabId:
      current.activeTabId === null ? null : rename(current.activeTabId),
    previewTabId:
      current.previewTabId === null ? null : rename(current.previewTabId),
    activationHistory: current.activationHistory.map(rename),
  }));
  return {
    ...state,
    root,
    tilesByInstanceId: withTile(
      withoutTiles(state.tilesByInstanceId, [instanceId]),
      node,
    ),
  };
}

/** Close every tab except `tabId` (an instanceId) in `paneId`. */
export function closeOtherTabs(
  state: EpicCanvasState,
  paneId: string,
  tabId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null) return state;
  if (!pane.tabInstanceIds.includes(tabId)) return state;
  if (pane.tabInstanceIds.length === 1) return state;
  const removedIds = pane.tabInstanceIds.filter((id) => id !== tabId);
  const root = replacePane(state.root, paneId, (current) =>
    recordPaneActivation(
      prunePaneActivationHistory(
        {
          ...current,
          tabInstanceIds: [tabId],
          activeTabId: tabId,
          previewTabId:
            current.previewTabId === tabId ? current.previewTabId : null,
        },
        [tabId],
      ),
      tabId,
    ),
  );
  return {
    ...state,
    root,
    tilesByInstanceId: withoutTiles(state.tilesByInstanceId, removedIds),
  };
}

/** Close every tab to the right of `tabId` (an instanceId) in `paneId`. */
export function closeRightTabs(
  state: EpicCanvasState,
  paneId: string,
  tabId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null) return state;
  const index = pane.tabInstanceIds.indexOf(tabId);
  if (index === -1 || index === pane.tabInstanceIds.length - 1) return state;
  const kept = pane.tabInstanceIds.slice(0, index + 1);
  const removedIds = pane.tabInstanceIds.slice(index + 1);
  const activeTabId =
    pane.activeTabId !== null && kept.includes(pane.activeTabId)
      ? pane.activeTabId
      : kept[kept.length - 1];
  const previewTabId =
    pane.previewTabId !== null && kept.includes(pane.previewTabId)
      ? pane.previewTabId
      : null;
  const shouldRecordTarget =
    pane.activeTabId === null || removedIds.includes(pane.activeTabId);
  const root = replacePane(state.root, paneId, (current) => {
    const nextPane = prunePaneActivationHistory(
      {
        ...current,
        tabInstanceIds: kept,
        activeTabId,
        previewTabId,
      },
      kept,
    );
    return shouldRecordTarget
      ? recordPaneActivation(nextPane, tabId)
      : nextPane;
  });
  return {
    ...state,
    root,
    tilesByInstanceId: withoutTiles(state.tilesByInstanceId, removedIds),
  };
}

/**
 * Close every tab in `paneId`. Cascade rule from `closeTab` applies -
 * a non-root pane is removed; the root pane is left empty.
 */
export function closeAllTabs(
  state: EpicCanvasState,
  paneId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null) return state;
  if (pane.tabInstanceIds.length === 0) return state;
  if (
    pane.tabInstanceIds.every(
      (id) => state.tilesByInstanceId[id]?.type === "blank",
    )
  )
    return pane.tabInstanceIds.reduce(
      (current, id) => closeTab(current, paneId, id),
      state,
    );
  return closePane(state, paneId);
}

/**
 * Remove a pane entirely. If non-root, the parent group shrinks (dissolving
 * when a single child remains). If root, the pane is replaced with an empty
 * pane so the canvas surface remains a drop target. A fixed pane stays.
 */
export function closePane(
  state: EpicCanvasState,
  paneId: string,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null || pane.fixed === true) return state;
  const tiles = withoutTiles(state.tilesByInstanceId, pane.tabInstanceIds);
  const removal = removePaneFromTree(
    { root: state.root, sizesByGroupId: state.sizesByGroupId },
    paneId,
  );
  if (removal === null) return state;
  if (removal.root === null) {
    // Removed the root pane; preserve the canvas as an empty drop zone.
    const empty = createEmptyPane();
    return {
      root: empty,
      activePaneId: empty.id,
      tilesByInstanceId: tiles,
      sizesByGroupId: {},
    };
  }
  const wasActive = state.activePaneId === paneId;
  const activePaneId = wasActive
    ? firstPaneId(removal.root)
    : (state.activePaneId ?? firstPaneId(removal.root));
  return {
    root: removal.root,
    activePaneId,
    tilesByInstanceId: tiles,
    sizesByGroupId: removal.sizesByGroupId,
  };
}

// ---------------------------------------------------------------------------
// Tab strip drops (reorder / move / insert)
// ---------------------------------------------------------------------------

type TabStripSource =
  | { kind: "node"; node: EpicCanvasTileRef }
  | {
      kind: "tab";
      sourcePaneId: string;
      // Tab `instanceId` (per-tab identity), not the content `id`.
      tabId: string;
      node: EpicCanvasTileRef;
    };

function reorderTabInPane(
  state: EpicCanvasState,
  pane: TilePane,
  tabId: string,
  targetIndex: number,
): EpicCanvasState {
  const fromIndex = pane.tabInstanceIds.indexOf(tabId);
  if (fromIndex === -1) return state;
  const adjustedIndex = targetIndex > fromIndex ? targetIndex - 1 : targetIndex;
  if (adjustedIndex === fromIndex) {
    const wantsActive = state.activePaneId !== pane.id;
    const wantsTabActive = pane.activeTabId !== tabId;
    const wantsPromote = pane.previewTabId === tabId;
    if (!wantsActive && !wantsTabActive && !wantsPromote) return state;
    const root =
      state.root === null
        ? null
        : replacePane(state.root, pane.id, (current) =>
            recordPaneActivation(
              {
                ...current,
                activeTabId: tabId,
                previewTabId: wantsPromote ? null : current.previewTabId,
              },
              tabId,
            ),
          );
    return { ...state, root, activePaneId: pane.id };
  }
  const tabInstanceIds = [...pane.tabInstanceIds];
  tabInstanceIds.splice(fromIndex, 1);
  tabInstanceIds.splice(adjustedIndex, 0, tabId);
  const nextPane = recordPaneActivation(
    prunePaneActivationHistory(
      {
        ...pane,
        tabInstanceIds,
        activeTabId: tabId,
        previewTabId: pane.previewTabId === tabId ? null : pane.previewTabId,
      },
      tabInstanceIds,
    ),
    tabId,
  );
  const root =
    state.root === null
      ? null
      : replacePane(state.root, pane.id, () => nextPane);
  return { ...state, root, activePaneId: pane.id };
}

function moveTabAcrossPanes(
  state: EpicCanvasState,
  args: {
    readonly sourcePaneId: string;
    readonly tabId: string;
    readonly targetPaneId: string;
    readonly targetIndex: number;
  },
): EpicCanvasState {
  if (state.root === null) return state;
  const sourcePane = findPaneById(state.root, args.sourcePaneId);
  if (sourcePane === null || sourcePane.fixed === true) return state;
  const fromIndex = sourcePane.tabInstanceIds.indexOf(args.tabId);
  if (fromIndex === -1) return state;

  const removed = removeTabAtIndexWithSyntheticFallback(sourcePane, fromIndex);
  let root = replacePane(state.root, args.sourcePaneId, () => removed.pane);
  const targetPane = findPaneById(root, args.targetPaneId);
  if (targetPane === null) return state;
  const inserted = insertTabInstance(
    targetPane,
    args.tabId,
    args.targetIndex,
    false,
  );
  root = replacePane(root, args.targetPaneId, () =>
    recordPaneActivation(inserted.pane, args.tabId),
  );

  let next: EpicCanvasState = {
    ...state,
    root,
    activePaneId: args.targetPaneId,
  };
  if (removed.pane.tabInstanceIds.length === 0) {
    next = closePane(next, args.sourcePaneId);
    // closePane resets the active pane to the first pane; restore the drop
    // target as the globally-active pane.
    next =
      next.activePaneId === args.targetPaneId
        ? next
        : { ...next, activePaneId: args.targetPaneId };
  }
  return next;
}

/**
 * Insert / move a tab into the destination pane's tab strip at
 * `targetIndex`. Handles both `'node'` (new from sidebar) and `'tab'`
 * (existing tab being moved cross-pane) sources. Node drops preserve
 * single-open-tab semantics by moving an already-open node instead of
 * creating a duplicate or only focusing the existing tab.
 */
export function dropOnTabStrip(
  state: EpicCanvasState,
  source: TabStripSource,
  targetPaneId: string,
  targetIndex: number,
): EpicCanvasState {
  if (state.root === null) return state;
  const targetPane = findPaneById(state.root, targetPaneId);
  if (targetPane === null || targetPane.fixed === true) return state;

  if (source.kind === "node") {
    const existing = findPaneTabForRef(state, source.node);
    if (existing !== null) {
      state = fillOpenChat(state, existing.ref, source.node);
      if (existing.pane.id === targetPaneId) {
        return reorderTabInPane(
          state,
          existing.pane,
          existing.instanceId,
          targetIndex,
        );
      }
      return moveTabAcrossPanes(state, {
        sourcePaneId: existing.pane.id,
        tabId: existing.instanceId,
        targetPaneId,
        targetIndex,
      });
    }
    const inserted = insertTabInstance(
      targetPane,
      source.node.instanceId,
      targetIndex,
      false,
    );
    const root = replacePane(state.root, targetPaneId, () =>
      recordPaneActivation(inserted.pane, source.node.instanceId),
    );
    return {
      ...state,
      root,
      activePaneId: targetPaneId,
      tilesByInstanceId: withTile(state.tilesByInstanceId, source.node),
    };
  }

  if (source.sourcePaneId === targetPaneId) {
    return reorderTabInPane(state, targetPane, source.tabId, targetIndex);
  }
  return moveTabAcrossPanes(state, {
    sourcePaneId: source.sourcePaneId,
    tabId: source.tabId,
    targetPaneId,
    targetIndex,
  });
}

// ---------------------------------------------------------------------------
// Edge splits
// ---------------------------------------------------------------------------

interface ResolvedSplitSource {
  readonly state: EpicCanvasState;
  readonly node: EpicCanvasTileRef;
  readonly collapseSourcePaneId: string | null;
}

function resolveSplitSource(
  state: EpicCanvasState,
  targetPaneId: string,
  source: TabStripSource,
): ResolvedSplitSource | null {
  if (source.kind === "node") {
    return {
      state: {
        ...state,
        tilesByInstanceId: withTile(state.tilesByInstanceId, source.node),
      },
      node: source.node,
      collapseSourcePaneId: null,
    };
  }
  if (state.root === null) return null;
  const sourcePane = findPaneById(state.root, source.sourcePaneId);
  if (sourcePane === null || sourcePane.fixed === true) return null;
  const fromIndex = sourcePane.tabInstanceIds.indexOf(source.tabId);
  if (fromIndex === -1) return null;
  const ref = state.tilesByInstanceId[source.tabId];
  if (ref === undefined) return null;
  const removed = removeTabAtIndexWithSyntheticFallback(sourcePane, fromIndex);
  const root = replacePane(state.root, source.sourcePaneId, () => removed.pane);
  // An emptied source pane normally collapses - a tab dragged OUT of a pane
  // shouldn't leave a hole behind. But when the drop targets that same pane,
  // collapsing would undo the very split the drop preview just promised (the
  // sole-tab case: open a Git Diff or Terminal, drag it to the pane edge). Keep
  // the emptied pane as the split's other half, where it renders the standard
  // opener - the same shape the "Split group" button produces.
  const emptiedSourcePane = removed.pane.tabInstanceIds.length === 0;
  const splitsIntoItself = source.sourcePaneId === targetPaneId;
  return {
    state: { ...state, root },
    node: ref,
    collapseSourcePaneId:
      emptiedSourcePane && !splitsIntoItself ? source.sourcePaneId : null,
  };
}

/**
 * Drop an item on a pane's body edge - splits the pane at that edge with the
 * dragged item populating the new sibling pane. When the pane's parent group
 * already runs in the drop direction the new pane joins that group (the
 * tree stays flat); otherwise the pane is wrapped in a fresh group. The new
 * pane becomes globally active. Both `'node'` and `'tab'` sources are
 * handled; cross-pane tab moves remove from the source first. Drops that
 * would exceed the depth cap are no-ops.
 */
export function splitPaneAtEdge(
  state: EpicCanvasState,
  targetPaneId: string,
  position: EdgeDropPosition,
  source: TabStripSource,
): EpicCanvasState {
  return placeAtPaneEdge(state, targetPaneId, position, source).canvas;
}

function splitOpenTileAtEdge(
  state: EpicCanvasState,
  target: { readonly paneId: string; readonly position: EdgeDropPosition },
  existing: PaneTabLocation,
  incoming: EpicCanvasTileRef,
): PlacedCanvas {
  const result = placeAtPaneEdge(state, target.paneId, target.position, {
    kind: "tab",
    sourcePaneId: existing.pane.id,
    tabId: existing.instanceId,
    node: existing.ref,
  });
  if (result.placement.kind === "not-placed") return result;
  return {
    ...result,
    canvas: fillOpenChat(result.canvas, existing.ref, incoming),
  };
}

/**
 * {@link splitPaneAtEdge}, reporting the instance the new pane holds: a `node`
 * not yet open is `created`; a moved tab, including the tab a `node` already
 * open resolves to, is `focused-existing`. A fixed pane is never split: the
 * new pane goes to the right of the one beside it, or beside it while alone.
 */
export function placeAtPaneEdge(
  state: EpicCanvasState,
  targetPaneId: string,
  position: EdgeDropPosition,
  source: TabStripSource,
): PlacedCanvas {
  const notPlaced: PlacedCanvas = { canvas: state, placement: TILE_NOT_PLACED };
  if (state.root === null) {
    if (source.kind === "node") {
      return {
        canvas: seedRootPane(source.node, false),
        placement: { kind: "created", instanceId: source.node.instanceId },
      };
    }
    return notPlaced;
  }

  if (source.kind === "node") {
    const existing = findPaneTabForRef(state, source.node);
    if (existing !== null) {
      return splitOpenTileAtEdge(
        state,
        { paneId: targetPaneId, position },
        existing,
        source.node,
      );
    }
  }

  const fixed = findFixedPane(state.root);
  if (fixed?.id === targetPaneId) {
    const beside = paneBesideFixed(state.root);
    if (beside !== null) {
      return placeAtPaneEdge(state, beside.id, "right", source);
    }
  }

  const resolved = resolveSplitSource(state, targetPaneId, source);
  if (resolved === null) return notPlaced;
  const working = resolved.state;
  if (working.root === null) return notPlaced;

  // The dragged tab keeps its instanceId (a moved tab is the same tab).
  const pane = createPaneWithTab(resolved.node, false);
  const insertion = insertPaneAtEdge({
    state: { root: working.root, sizesByGroupId: working.sizesByGroupId },
    targetPaneId,
    newPane: pane,
    position: fixed?.id === targetPaneId ? "right" : position,
    createGroupId: uuidv4,
  });
  if (insertion === null) return notPlaced;

  let next: EpicCanvasState = {
    ...working,
    root: insertion.root,
    sizesByGroupId: insertion.sizesByGroupId,
    activePaneId: pane.id,
  };
  if (resolved.collapseSourcePaneId !== null) {
    next = closePane(next, resolved.collapseSourcePaneId);
    next =
      next.activePaneId === pane.id ? next : { ...next, activePaneId: pane.id };
  }
  const instanceId = resolved.node.instanceId;
  return {
    canvas: next,
    placement:
      source.kind === "node"
        ? { kind: "created", instanceId }
        : { kind: "focused-existing", instanceId },
  };
}

/**
 * Split `paneId` along `direction`, placing an empty placeholder pane on the
 * trailing side (right for horizontal, bottom for vertical). The empty pane
 * becomes globally active so a subsequent sidebar click lands there.
 * Depth-capped like every other split.
 */
export function splitPaneEmpty(
  state: EpicCanvasState,
  paneId: string,
  direction: SplitDirection,
): EpicCanvasState {
  if (state.root === null) return state;
  const pane = findPaneById(state.root, paneId);
  if (pane === null || pane.fixed === true) return state;
  const empty = createEmptyPane();
  const insertion = insertPaneAtEdge({
    state: { root: state.root, sizesByGroupId: state.sizesByGroupId },
    targetPaneId: paneId,
    newPane: empty,
    position: direction === "horizontal" ? "right" : "bottom",
    createGroupId: uuidv4,
  });
  if (insertion === null) return state;
  return {
    ...state,
    root: insertion.root,
    sizesByGroupId: insertion.sizesByGroupId,
    activePaneId: empty.id,
  };
}

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------

function sizesEqual(
  a: ReadonlyArray<number>,
  b: ReadonlyArray<number>,
): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function shellArgsEqual(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/**
 * Commit a group's child fractions (clamped + normalized). Touches ONLY
 * `sizesByGroupId` - the tree object is untouched, so layout subscribers
 * keyed on `root` never re-render for a resize. `groupId` addresses a split
 * container (NOT a pane) - the one place the canvas API takes a group id.
 */
export function resizeSplit(
  state: EpicCanvasState,
  groupId: string,
  sizes: ReadonlyArray<number>,
): EpicCanvasState {
  if (state.root === null) return state;
  const clamped = clampNormalizedSizes(sizes);
  const current = state.sizesByGroupId[groupId];
  if (current !== undefined && sizesEqual(current, clamped)) return state;
  return {
    ...state,
    sizesByGroupId: { ...state.sizesByGroupId, [groupId]: clamped },
  };
}

// ---------------------------------------------------------------------------
// Tile payload updates (tree untouched - the decoupling win)
// ---------------------------------------------------------------------------

function updateTilesWhere(
  state: EpicCanvasState,
  matches: (ref: EpicCanvasTileRef) => boolean,
  update: (ref: EpicCanvasTileRef) => EpicCanvasTileRef,
): EpicCanvasState {
  let changed = false;
  const next: Record<string, EpicCanvasTileRef> = {};
  for (const [instanceId, ref] of Object.entries(state.tilesByInstanceId)) {
    if (ref === undefined) continue;
    if (matches(ref)) {
      const updated = update(ref);
      next[instanceId] = updated;
      if (updated !== ref) changed = true;
    } else {
      next[instanceId] = ref;
    }
  }
  if (!changed) return state;
  return { ...state, tilesByInstanceId: next };
}

/**
 * Rename matching tiles; null host scope is reserved for shared document edits. Returns
 * unchanged state if no tab matches.
 */
export function renameArtifact(
  state: EpicCanvasState,
  artifactId: string,
  name: string,
  hostId: string | null,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.id === artifactId && (hostId === null || tileHostId(ref) === hostId),
    (ref) => {
      if (ref.type !== "terminal") {
        return ref.name === name ? ref : { ...ref, name };
      }
      if (isHostEpicTerminalRef(ref)) {
        if (
          ref.name === name &&
          ref.legacyFallback.name === name &&
          ref.legacyFallback.titleSource === "manual"
        ) {
          return ref;
        }
        return {
          ...ref,
          name,
          legacyFallback: {
            ...ref.legacyFallback,
            name,
            titleSource: "manual",
          },
        };
      }
      if (isUnsupportedEpicTerminalRef(ref)) {
        return ref.name === name ? ref : { ...ref, name };
      }
      if (ref.name === name && ref.titleSource === "manual") return ref;
      return { ...ref, name, titleSource: "manual" };
    },
  );
}

export function rebindPendingBrowserTile(
  state: EpicCanvasState,
  requestId: string,
  opened: { readonly sessionId: string; readonly tabId: string },
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.type === "browser-session" && ref.pending?.requestId === requestId,
    (ref) => {
      if (ref.type !== "browser-session") return ref;
      return { ...ref, ...opened, pending: undefined };
    },
  );
}

export function updateHtmlArtifactVersion(
  state: EpicCanvasState,
  tileInstanceId: string,
  htmlVersion: HtmlArtifactVersionSelection | null,
): EpicCanvasState {
  const current = state.tilesByInstanceId[tileInstanceId];
  if (current?.type !== "html") return state;
  if ((current.htmlVersion ?? null) === htmlVersion) return state;
  return {
    ...state,
    tilesByInstanceId: {
      ...state.tilesByInstanceId,
      [tileInstanceId]: { ...current, htmlVersion: htmlVersion ?? undefined },
    },
  };
}

export function updateFileArtifactVersion(
  state: EpicCanvasState,
  tileInstanceId: string,
  fileVersion: FileArtifactVersion | null,
): EpicCanvasState {
  const current = state.tilesByInstanceId[tileInstanceId];
  if (current?.type !== "file") return state;
  if ((current.fileVersion ?? null) === fileVersion) return state;
  return {
    ...state,
    tilesByInstanceId: {
      ...state.tilesByInstanceId,
      [tileInstanceId]: { ...current, fileVersion: fileVersion ?? undefined },
    },
  };
}

export function updateBrowserTileViewportPreset(
  state: EpicCanvasState,
  tileInstanceId: string,
  viewportPreset: BrowserSessionTileRef["viewportPreset"],
): EpicCanvasState {
  const current = state.tilesByInstanceId[tileInstanceId];
  if (current === undefined || !isBrowserSessionTileRef(current)) {
    return state;
  }
  if (current.viewportPreset === viewportPreset) return state;
  return {
    ...state,
    tilesByInstanceId: {
      ...state.tilesByInstanceId,
      [tileInstanceId]: { ...current, viewportPreset },
    },
  };
}

/**
 * Refresh the persisted `name` snapshot of every terminal tile bound to
 * (hostId, sessionId) after a successful host rename. The snapshot is the
 * restart-recovery fallback only - live rendering reads the host's
 * `terminal.list` rows - so this runs post-success, never optimistically.
 * Matched by content id AND host binding: session ids are only unique per
 * host, so a bare id match could rename another host's tile.
 */
export function renameTerminalTiles(
  state: EpicCanvasState,
  hostId: string,
  sessionId: string,
  name: string,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.type === "terminal" && ref.id === sessionId && ref.hostId === hostId,
    (ref) => {
      if (ref.type !== "terminal") return ref;
      if (isHostEpicTerminalRef(ref)) {
        if (
          ref.name === name &&
          ref.legacyFallback.name === name &&
          ref.legacyFallback.titleSource === "manual"
        ) {
          return ref;
        }
        return {
          ...ref,
          name,
          legacyFallback: {
            ...ref.legacyFallback,
            name,
            titleSource: "manual",
          },
        };
      }
      if (isUnsupportedEpicTerminalRef(ref)) return ref;
      if (ref.name === name && ref.titleSource === "manual") return ref;
      return { ...ref, name, titleSource: "manual" };
    },
  );
}

/** Adopt a capable host's canonical winner without changing canvas topology. */
export function adoptHostTerminalProjection(
  state: EpicCanvasState,
  hostId: string,
  terminal: PlainTerminalProjection,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.type === "terminal" &&
      ref.hostId === hostId &&
      ref.id === terminal.record.terminalId,
    (ref) => {
      if (ref.type !== "terminal") return ref;
      if (isUnsupportedEpicTerminalRef(ref)) return ref;
      const fallbackName =
        terminal.record.manualTitle ?? DEFAULT_TERMINAL_TITLE;
      const titleSource =
        terminal.record.manualTitle === null ? "default" : "manual";
      // `updateTilesWhere` treats any new object as a change, so an already
      // adopted ref that matches the projection byte-for-byte would still mint
      // a new canvas identity on every stream tick - re-rendering every canvas
      // subscriber and invalidating the persist cache for every tab.
      if (
        isHostEpicTerminalRef(ref) &&
        ref.legacyFallback.name === fallbackName &&
        ref.legacyFallback.titleSource === titleSource &&
        ref.legacyFallback.cwd === terminal.record.launch.cwd &&
        ref.legacyFallback.shellCommand ===
          terminal.record.launch.shellCommand &&
        shellArgsEqual(
          ref.legacyFallback.shellArgs,
          terminal.record.launch.shellArgs,
        )
      ) {
        return ref;
      }
      return {
        id: ref.id,
        instanceId: ref.instanceId,
        type: "terminal",
        name: ref.name,
        hostId: ref.hostId,
        authority: "host",
        legacyFallback: {
          name: fallbackName,
          titleSource,
          cwd: terminal.record.launch.cwd,
          shellCommand: terminal.record.launch.shellCommand,
          shellArgs: terminal.record.launch.shellArgs,
        },
        ...(ref.origin === undefined ? {} : { origin: ref.origin }),
        ...(ref.originProviderId === undefined
          ? {}
          : { originProviderId: ref.originProviderId }),
      };
    },
  );
}

/**
 * Remove every supported local presentation ref for an authoritative host
 * deletion. Legacy refs are migration evidence, but a deletion/tombstone is
 * conclusive; only unknown future-authority refs remain presentation-only.
 */
export function removeTerminalTiles(
  state: EpicCanvasState,
  hostId: string,
  terminalId: string,
): EpicCanvasState {
  return closeTabsWhere(
    state,
    (ref) =>
      ref.type === "terminal" &&
      !isUnsupportedEpicTerminalRef(ref) &&
      ref.hostId === hostId &&
      ref.id === terminalId,
  );
}

/** Close every tab whose tile matches, each with the cascade of {@link closeTab}. */
export function closeTabsWhere(
  state: EpicCanvasState,
  matches: (ref: EpicCanvasTileRef) => boolean,
): EpicCanvasState {
  const instanceIds = Object.values(state.tilesByInstanceId).flatMap((ref) =>
    ref !== undefined && matches(ref) ? [ref.instanceId] : [],
  );
  return instanceIds.reduce((current, instanceId) => {
    const pane = collectPanes(current.root).find((candidate) =>
      candidate.tabInstanceIds.includes(instanceId),
    );
    return pane === undefined
      ? current
      : closeTab(current, pane.id, instanceId);
  }, state);
}

export function updateGitDiffTileView(
  state: EpicCanvasState,
  tileId: string,
  view: GitDiffTileViewState,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isGitDiffTileRef(ref),
    // Re-narrowed here, not just in the predicate: `view` is per-kind now that
    // the comm-graph tile carries a viewport-shaped one, so a bare spread over
    // the union would type-check against the wrong kind.
    (ref) => (isGitDiffTileRef(ref) ? { ...ref, view } : ref),
  );
}

export function updateSnapshotDiffTileView(
  state: EpicCanvasState,
  tileId: string,
  view: GitDiffTileViewState,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isSnapshotDiffTileRef(ref),
    (ref) => (isSnapshotDiffTileRef(ref) ? { ...ref, view } : ref),
  );
}

/**
 * Rewrite a snapshot-diff tile's PAYLOAD, not its view state.
 *
 * The one payload on these nodes that is not a fact about the request is the
 * segment capture: it records what the source blocks said at open time and is
 * the fallback once those blocks leave the window. Captured mid-stream it
 * freezes a half-written edit into the tile permanently, so it is refreshed
 * once the edit settles - see `settledSnapshotSegmentCapture`, which owns both
 * the settled-enough decision and the "nothing changed" answer.
 *
 * Deliberately narrow. It replaces the whole `diff` payload rather than
 * patching hashes, because the payload is a discriminated union and a partial
 * write would have to re-narrow it at every call site; and it takes an
 * already-decided value rather than a resolver, so the policy stays in one
 * place and this stays a store mutation.
 *
 * Identity-stable when the payload already matches: `updateTilesWhere` reports
 * no change for a returned-as-is ref, so a re-render that recomputes the same
 * capture does not churn the persisted canvas.
 */
export function updateSnapshotDiffTilePayload(
  state: EpicCanvasState,
  tileId: string,
  diff: SnapshotDiffTilePayload,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isSnapshotDiffTileRef(ref),
    (ref) => {
      if (!isSnapshotDiffTileRef(ref)) return ref;
      return ref.diff === diff ? ref : { ...ref, diff };
    },
  );
}

/** Turns a dashboard tile to a tab of the dashboard; `null` is its first. */
export function showDashboardTileTab(
  state: EpicCanvasState,
  tileId: string,
  dashboardTabId: string | null,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && ref.type === "dashboard",
    (ref) => {
      if (ref.type !== "dashboard") return ref;
      return ref.dashboardTabId === dashboardTabId
        ? ref
        : { ...ref, dashboardTabId };
    },
  );
}

/** Two office cameras that say the same thing, `null` (unframed) included. */
function sameOfficeCamera(
  a: CommGraphTileCamera | null,
  b: CommGraphTileCamera | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/**
 * Rewrite a comm-graph tile's WHOLE view value: the mode, the office view
 * choice, and the camera those two decide.
 *
 * Every field is compared, the two office choices included. They are not
 * decoration on a viewport write - they are the reason this action exists
 * beside {@link updateCommGraphTileCamera}, and a compare that skipped them
 * would report "nothing changed" for a pick that only switched views.
 */
export function updateCommGraphTileView(
  state: EpicCanvasState,
  tileId: string,
  view: CommGraphTileViewState,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isCommGraphTileRef(ref),
    (ref) => {
      if (!isCommGraphTileRef(ref)) return ref;
      if (
        ref.view.x === view.x &&
        ref.view.y === view.y &&
        ref.view.zoom === view.zoom &&
        ref.view.mode === view.mode &&
        ref.view.officeView === view.officeView &&
        ref.view.officeAutoView === view.officeAutoView &&
        // The SEVENTH field. Left out, a write that only re-stamps which view
        // the camera frames is read as a no-op and dropped - which is exactly
        // the shape of the reset on a tile whose camera is already neutral.
        ref.view.officeCameraView === view.officeCameraView &&
        // And the EIGHTH, by the same argument one field over. Since the
        // split the office's framing lives here rather than in `x`/`y`/`zoom`,
        // so every writer that neutralises it - a view pick or a Settings
        // default that moved - now changes THIS and often nothing
        // else. Compared by value, not by identity: these writers build a
        // fresh object each time, and an identity compare would call every
        // one of them a change even when the numbers are the ones already
        // stored.
        sameOfficeCamera(ref.view.officeCamera, view.officeCamera) &&
        // Preserve equality for legacy metadata still present in stored tiles.
        ref.view.officeAutoGeneration === view.officeAutoGeneration
      ) {
        return ref;
      }
      return { ...ref, view };
    },
  );
}

/**
 * The OFFICE's camera write: the numbers, plus the view they are about.
 *
 * Deliberately a second entry point rather than a flag on
 * {@link updateCommGraphTileCamera} below. The graph renderer has no idea what
 * an office view is, so it must not be able to say anything about one - not
 * even `null`, which would quietly erase the framing record on every debounced
 * pan. Two writers, two paths, each saying only what it knows.
 *
 * The split put the separation in the DATA and not only in the entry points:
 * this one writes `officeCamera` and `officeCameraView`, and the graph's
 * writes `x`, `y`, `zoom`. Neither can reach the other's fields, so a Graph
 * detour cannot move the office's framing and a pan on the floor cannot move
 * the graph's - which is the whole of what the mode switch used to destroy by
 * resetting the one camera they shared.
 */
export function updateCommGraphTileOfficeCamera(
  state: EpicCanvasState,
  tileId: string,
  camera: CommGraphTileCamera,
  framedView: OfficeViewId | null,
): EpicCanvasState {
  // The NEUTRAL camera is the armed/auto-fit state, and `officeCamera: null` is
  // its one canonical spelling - the value every `officeCamera !== null` check,
  // and the camera witness already read as "nobody has framed
  // this, fit it". The office canvas re-arms auto-fit by persisting the neutral
  // camera (its `onCameraChange` patch has no vocabulary for `null`), so it is
  // collapsed to that one sentinel here rather than becoming a SECOND neutral
  // value the rest of the office logic would have to learn to recognise.
  const nextCamera = isNeutralCamera(camera) ? null : camera;
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isCommGraphTileRef(ref),
    (ref) => {
      if (!isCommGraphTileRef(ref)) return ref;
      if (
        sameOfficeCamera(ref.view.officeCamera, nextCamera) &&
        ref.view.officeCameraView === framedView
      ) {
        return ref;
      }
      return {
        ...ref,
        view: {
          ...ref.view,
          officeCamera: nextCamera,
          officeCameraView: framedView,
        },
      };
    },
  );
}

/**
 * Persist a comm-graph tile's viewport, and ONLY its viewport. Called on
 * gesture END (React Flow's `onMoveEnd`, the office's debounced persist),
 * never per animation frame - the canvas snapshot is serialized on every
 * write, so a per-frame pan would churn the whole persistence path.
 *
 * A PATCH, where the renderers used to build a whole view value and hand it
 * over. Both of them know the camera and nothing else; a whole-value write
 * from either would carry the mode and the view choice as they were when that
 * renderer last rendered, so a pan landing after a pick - which is exactly
 * what a debounced pan does - would put the old view back.
 *
 * Since the split this is the GRAPH's camera alone. It already wrote only these
 * three fields, so the split cost it no change - but that is now load-bearing
 * rather than incidental: a graph pan during a detour must leave the office's
 * framing exactly where the office left it.
 */
export function updateCommGraphTileCamera(
  state: EpicCanvasState,
  tileId: string,
  camera: CommGraphTileCamera,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isCommGraphTileRef(ref),
    (ref) => {
      if (!isCommGraphTileRef(ref)) return ref;
      if (
        ref.view.x === camera.x &&
        ref.view.y === camera.y &&
        ref.view.zoom === camera.zoom
      ) {
        return ref;
      }
      return {
        ...ref,
        view: {
          ...ref.view,
          x: camera.x,
          y: camera.y,
          zoom: camera.zoom,
        },
      };
    },
  );
}

export function toggleGitDiffBundleFileCollapsed(
  state: EpicCanvasState,
  tileId: string,
  filePath: string,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.id === tileId && isGitDiffTileRef(ref) && ref.diff.kind === "bundle",
    (ref) => toggleCollapsedFilePath(ref, filePath),
  );
}

export function toggleSnapshotDiffBundleFileCollapsed(
  state: EpicCanvasState,
  tileId: string,
  filePath: string,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) =>
      ref.id === tileId &&
      isSnapshotDiffTileRef(ref) &&
      ref.diff.kind === "snapshot-cumulative-bundle",
    (ref) => toggleCollapsedFilePath(ref, filePath),
  );
}

export function updatePrDiffTileView(
  state: EpicCanvasState,
  tileId: string,
  view: PrDiffTileViewState,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isPrDiffTileRef(ref),
    // Re-narrowed here for the same reason as `updateGitDiffTileView`: `view`
    // is per-kind now that the comm-graph tile carries a viewport-shaped one,
    // so a bare spread over the union would type-check against the wrong kind.
    (ref) => (isPrDiffTileRef(ref) ? { ...ref, view } : ref),
  );
}

/**
 * No `ref.diff.kind` gate, unlike the git and snapshot pairs: a PR diff tile
 * is ALWAYS the multi-file view (there is no single-file PR diff tile), so
 * there is no non-bundle variant to exclude.
 *
 * `fileKey` is a tagged canonical key (`prLocalDiffFileKey`), toggled in the
 * PR tile's own `collapsedFileKeys` - deliberately NOT the shared
 * `toggleCollapsedFilePath`, whose bare-path field the PR tile no longer
 * reads or writes.
 */
export function togglePrDiffFileCollapsed(
  state: EpicCanvasState,
  tileId: string,
  fileKey: string,
): EpicCanvasState {
  return updateTilesWhere(
    state,
    (ref) => ref.id === tileId && isPrDiffTileRef(ref),
    (ref) => {
      if (!isPrDiffTileRef(ref)) return ref;
      const collapsed = new Set(ref.view.collapsedFileKeys);
      if (collapsed.has(fileKey)) {
        collapsed.delete(fileKey);
      } else {
        collapsed.add(fileKey);
      }
      return {
        ...ref,
        view: { ...ref.view, collapsedFileKeys: [...collapsed] },
      };
    },
  );
}

function toggleCollapsedFilePath(
  ref: EpicCanvasTileRef,
  filePath: string,
): EpicCanvasTileRef {
  if (!isGitDiffTileRef(ref) && !isSnapshotDiffTileRef(ref)) {
    return ref;
  }
  const collapsed = new Set(ref.view.collapsedFilePaths);
  if (collapsed.has(filePath)) {
    collapsed.delete(filePath);
  } else {
    collapsed.add(filePath);
  }
  return { ...ref, view: { ...ref.view, collapsedFilePaths: [...collapsed] } };
}

export { sizesForGroup } from "./tile-tree";
export type { TabStripSource };
