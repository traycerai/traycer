import type { TaskChatTabIdentity } from "@/components/task-bots/task-chat-mark";
import { collectPanes, findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  isPublishedChatTileRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
  type MobileSecondaryTile,
  type TilePane,
  type TilesByInstanceId,
} from "@/stores/epics/canvas/types";

export interface MobileTileSelection {
  readonly paneId: string;
  readonly ref: EpicCanvasTileRef;
}

export interface MobileEpicTile {
  readonly paneId: string;
  readonly instanceId: string;
  readonly ref: EpicCanvasTileRef;
}

const EMPTY_TILES: ReadonlyArray<MobileEpicTile> = [];

/** The chat a tile shows, live or as its published copy, or `null`. */
export function tileChatId(tile: EpicCanvasTileRef): string | null {
  if (isPublishedChatTileRef(tile)) return tile.chatId;
  return tile.type === "chat" ? tile.id : null;
}

/**
 * The host that serves the chat a tile shows, or `null` for a tile that shows
 * no chat: a live chat tile's own host; a published copy's owning host, which
 * is the chat's, not the host reading the copy.
 */
export function tileChatHostId(tile: EpicCanvasTileRef): string | null {
  if (isPublishedChatTileRef(tile)) return tile.ownerHostId;
  return tile.type === "chat" ? tile.hostId : null;
}

/**
 * The chat a tile shows, whose it is and the host that serves it, or `null`:
 * a live chat tile is the viewer's own (`ownerUserId: null`) on its bound
 * host, a published copy names its owner and the owner's host.
 */
export function tileChatIdentity(
  tile: EpicCanvasTileRef,
): TaskChatTabIdentity | null {
  if (isPublishedChatTileRef(tile)) {
    return {
      chatId: tile.chatId,
      ownerUserId: tile.ownerUserId,
      hostId: tile.ownerHostId,
    };
  }
  return tile.type === "chat"
    ? { chatId: tile.id, ownerUserId: null, hostId: tile.hostId }
    : null;
}

/**
 * Every open tile across every pane, in tree order, as
 * `{ paneId, instanceId, ref }`. InstanceIds with no resolved payload are
 * skipped. Read-only - the Phase-2 "Switch tab" sheet and the current-tile bar
 * list from this.
 */
export function flattenMobileTiles(
  canvas: EpicCanvasState,
): ReadonlyArray<MobileEpicTile> {
  const { root, tilesByInstanceId } = canvas;
  if (root === null) return EMPTY_TILES;
  return collectPanes(root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = tilesByInstanceId[instanceId];
      return ref === undefined ? [] : [{ paneId: pane.id, instanceId, ref }];
    }),
  );
}

/**
 * Deterministic "the one tile to show on mobile" rule. Read-only: it inspects
 * `activePaneId` / `root` / `tilesByInstanceId` and NEVER writes `root` or
 * `sizesByGroupId`, so viewing an epic on a phone leaves the persisted desktop
 * split layout untouched.
 *
 * Rule: the active pane's active tab, else the first pane's active tab, else
 * that pane's first tab instance. Panes are walked in tree order (active pane
 * first) and the first one that still resolves a live tile wins, so an emptied
 * active pane still yields a tile instead of a blank screen.
 */
export function selectMobileTile(
  canvas: EpicCanvasState,
): MobileTileSelection | null {
  const { root, activePaneId, tilesByInstanceId } = canvas;
  if (root === null) return null;
  const orderedPanes = collectPanes(root);
  const activePane =
    activePaneId === null ? null : findPaneById(root, activePaneId);
  const candidatePanes =
    activePane === null
      ? orderedPanes
      : [
          activePane,
          ...orderedPanes.filter((pane) => pane.id !== activePane.id),
        ];
  for (const pane of candidatePanes) {
    const instanceId = resolvePaneTileInstanceId(pane, tilesByInstanceId);
    if (instanceId === null) continue;
    const ref = tilesByInstanceId[instanceId];
    if (ref !== undefined) return { paneId: pane.id, ref };
  }
  return null;
}

/**
 * The tile the second slot names, while it is on the canvas and is not the one
 * the first slot already shows. Derived, like the first slot's: a tile closed
 * from anywhere just stops being the second tile.
 */
export function selectMobileSecondaryTile(
  canvas: EpicCanvasState,
  slot: MobileSecondaryTile | undefined,
  primary: MobileTileSelection | null,
): MobileTileSelection | null {
  if (slot === undefined || slot.instanceId === primary?.ref.instanceId) {
    return null;
  }
  return (
    flattenMobileTiles(canvas).find(
      (tile) => tile.instanceId === slot.instanceId,
    ) ?? null
  );
}

function resolvePaneTileInstanceId(
  pane: TilePane,
  tiles: TilesByInstanceId,
): string | null {
  if (pane.activeTabId !== null && tiles[pane.activeTabId] !== undefined) {
    return pane.activeTabId;
  }
  return pane.tabInstanceIds.find((id) => tiles[id] !== undefined) ?? null;
}
