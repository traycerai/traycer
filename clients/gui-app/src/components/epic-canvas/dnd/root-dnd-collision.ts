/**
 * Collision detection for the single root DndContext: pointer/keyboard hit
 * testing, source→target compatibility filtering, the priority ladder for
 * overlapping targets, and the collision-pass pointer stash that the
 * provider's preview/commit math reads. Kept out of the provider component
 * file so the table stays unit-testable and the .tsx file exports only the
 * component.
 */
import {
  pointerWithin,
  rectIntersection,
  type Active,
  type CollisionDetection,
} from "@dnd-kit/core";
import {
  EPIC_CANVAS_DND_SOURCE_TYPES,
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  WORKSPACE_FOLDER_DND_TYPE,
  isBotOrderOnlySource,
  isRecord,
  readComposerAttachmentDropTargetData,
  readEpicCanvasDragSourceData,
  readTaskBotOrderDropTargetData,
  type EpicCanvasDragSourceData,
  type EpicCanvasDropTargetData,
  type EpicCanvasSidebarNodeDragData,
  type PointLike,
} from "@/components/epic-canvas/dnd/dnd";
import {
  getPierreDragHost,
  isPierreHostData,
} from "@/components/epic-canvas/dnd/epic-canvas-pointer-sensor";
import {
  HEADER_TAB_DND_TYPE,
  HEADER_TAB_SLOT_DND_TYPE,
} from "@/components/layout/tabs/header-tab-dnd";
import { TOP_LEVEL_FILLABLE_TARGET } from "@/components/layout/tabs/top-level-tab-dnd";

/**
 * The payload of a task panel row's drag in flight (`rowKind`: a bot, thread
 * or teammate's bot row), under its active id (which embeds the row's
 * occurrence).
 * Written only by the root provider at drag start, and cleared by it at drag
 * end, at drag cancel and when it unmounts, so a later drag never reads an
 * earlier one's payload.
 */
let keptSidebarNodeDrag: {
  readonly activeId: string;
  readonly source: EpicCanvasSidebarNodeDragData;
} | null = null;

export function keepSidebarNodeDragSource(
  activeId: string,
  source: EpicCanvasSidebarNodeDragData,
): void {
  keptSidebarNodeDrag = { activeId, source };
}

export function clearKeptSidebarNodeDragSource(): void {
  keptSidebarNodeDrag = null;
}

/**
 * Resolves the typed canvas source from the active draggable: Pierre hosts
 * carry a stable marker as `data` and their per-press payload in the module
 * registry (resolved by the sensor at pointer-down); every other source
 * attaches its payload directly.
 *
 * A sidebar row's payload is the one kept at drag start, for the whole
 * gesture: a task panel row can unmount during its own drag (archiving it
 * moves it to another list), when dnd-kit answers with empty default data,
 * and an artifact row re-stamps its payload under the same id when its
 * session changes, which must not rebind the gesture (`bindSidebarDrag`).
 */
export function readActiveDragSource(
  active: Active,
): EpicCanvasDragSourceData | null {
  const kept = keptSidebarNodeDrag;
  if (kept !== null && kept.activeId === String(active.id)) {
    return kept.source;
  }
  const data: unknown = active.data.current;
  if (isPierreHostData(data)) {
    return getPierreDragHost(String(active.id))?.payload ?? null;
  }
  return readEpicCanvasDragSourceData(data);
}

function readDndDataKind(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return typeof value.kind === "string" ? value.kind : null;
}

function readActiveDragKind(active: Active): string | null {
  return (
    readActiveDragSource(active)?.kind ?? readDndDataKind(active.data.current)
  );
}

/** Every drop-target kind the root context can resolve a collision against. */
type EpicRootDropTargetKind =
  | EpicCanvasDropTargetData["kind"]
  | typeof COMPOSER_ATTACHMENT_DROP_TARGET_TYPE
  | typeof TASK_BOT_ORDER_DROP_TARGET_TYPE
  | typeof HEADER_TAB_SLOT_DND_TYPE
  | typeof TOP_LEVEL_FILLABLE_TARGET;

const LEFT_PANEL_TARGET_KINDS: ReadonlyArray<EpicRootDropTargetKind> = [
  "left-panel-rail-item",
  "left-panel-rail-list",
  "left-panel-body",
];

const CANVAS_TARGET_KINDS: ReadonlyArray<EpicRootDropTargetKind> = [
  HEADER_TAB_SLOT_DND_TYPE,
  "artifact-tab",
  "artifact-tab-strip-end",
  "artifact-tab-group-body",
];

// Only a `sidebar-node` drag may resolve a reparent target. It keeps every
// canvas open-as-tile target too (disambiguated by drop region: a row/panel
// reparents, canvas/pane/tab/header opens a tile).
const SIDEBAR_NODE_TARGET_KINDS: ReadonlyArray<EpicRootDropTargetKind> = [
  ...CANVAS_TARGET_KINDS,
  "sidebar-reparent-row",
  "sidebar-reparent-folder",
  "sidebar-reparent-panel",
];

function targetKindsForSource(
  sourceKind: string | null,
  source: EpicCanvasDragSourceData | null,
): ReadonlyArray<EpicRootDropTargetKind> {
  if (sourceKind === null) return [];
  // Ahead of every chat row rule: a teammate's bot only reorders its list.
  if (isBotOrderOnlySource(source)) return [TASK_BOT_ORDER_DROP_TARGET_TYPE];
  if (source?.kind === SIDEBAR_NODE_DND_TYPE && source.mentionOnly) {
    return [COMPOSER_ATTACHMENT_DROP_TARGET_TYPE];
  }
  // A task panel chat row opens where an artifact row opens, but has no
  // parent in the artifact tree to change, so no reparent targets. A bot row
  // can also take a gap in its own Bots list, which the list admits.
  if (source?.kind === SIDEBAR_NODE_DND_TYPE && source.chatRow) {
    return [
      ...CANVAS_TARGET_KINDS,
      COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
      TASK_BOT_ORDER_DROP_TARGET_TYPE,
    ];
  }
  if (sourceKind === HEADER_TAB_DND_TYPE) {
    return [HEADER_TAB_SLOT_DND_TYPE, TOP_LEVEL_FILLABLE_TARGET];
  }
  if (sourceKind === LEFT_PANEL_RAIL_ITEM_DND_TYPE) {
    return LEFT_PANEL_TARGET_KINDS;
  }
  if (sourceKind === SIDEBAR_NODE_DND_TYPE) {
    return [...SIDEBAR_NODE_TARGET_KINDS, COMPOSER_ATTACHMENT_DROP_TARGET_TYPE];
  }
  if (EPIC_CANVAS_DND_SOURCE_TYPES.includes(sourceKind)) {
    return [...CANVAS_TARGET_KINDS, COMPOSER_ATTACHMENT_DROP_TARGET_TYPE];
  }
  if (sourceKind === WORKSPACE_FOLDER_DND_TYPE) {
    return [COMPOSER_ATTACHMENT_DROP_TARGET_TYPE];
  }
  return [];
}

/**
 * Priority rank per target kind for overlapping hits (lower wins): tab chips
 * beat their strip's trailing zone, rail icons beat the rail background, and
 * small chrome targets beat the large body surface. `satisfies` keeps the
 * ladder exhaustive over every root drop target kind, so a renamed or newly
 * added kind fails compile here instead of silently dead-zoning its drops.
 */
const TARGET_KIND_PRIORITY = {
  [COMPOSER_ATTACHMENT_DROP_TARGET_TYPE]: 0,
  [HEADER_TAB_SLOT_DND_TYPE]: 0,
  [TOP_LEVEL_FILLABLE_TARGET]: 0,
  "artifact-tab": 1,
  "artifact-tab-strip-end": 2,
  "left-panel-rail-item": 3,
  "left-panel-rail-list": 4,
  "left-panel-body": 5,
  "artifact-tab-group-body": 6,
  // Sidebar reparent targets: a row (or a folder row, which refuses the
  // drop) beats the panel, so hovering a row picks the row and only true
  // empty space picks the panel (root drop). Sidebar and canvas occupy
  // disjoint regions, so ranking below the canvas chrome is moot for
  // cross-group overlaps - only row-vs-panel matters.
  "sidebar-reparent-row": 7,
  "sidebar-reparent-folder": 7,
  "sidebar-reparent-panel": 8,
  // A Bots list lies in the sidebar, where no other target takes a bot row.
  [TASK_BOT_ORDER_DROP_TARGET_TYPE]: 7,
} as const satisfies Record<EpicRootDropTargetKind, number>;

function isEpicRootDropTargetKind(
  kind: string,
): kind is EpicRootDropTargetKind {
  return Object.hasOwn(TARGET_KIND_PRIORITY, kind);
}

function readDropTargetKind(value: unknown): EpicRootDropTargetKind | null {
  const kind = readDndDataKind(value);
  return kind !== null && isEpicRootDropTargetKind(kind) ? kind : null;
}

/**
 * Interaction point from the most recent collision pass. @dnd-kit/core's event
 * `delta` is scroll-adjusted (it folds in the scroll delta since drag start)
 * while collision detection receives `pointerCoordinates` = activation
 * coordinates + translate, and droppable rects report live viewport
 * coordinates - so with autoScroll enabled, reconstructing the pointer as
 * `activatorEvent.clientX/Y + delta` drifts by the scroll amount once
 * anything scrolls mid-drag. The collision pass's pointer is the exact point
 * that picked `over`, so every preview/commit computation reads it from here
 * and can never disagree with the hit test. Cleared on drag end/cancel.
 */
let lastCollisionPointerPoint: PointLike | null = null;

export function getLastCollisionPointerPoint(): PointLike | null {
  return lastCollisionPointerPoint;
}

export function clearLastCollisionPointerPoint(): void {
  lastCollisionPointerPoint = null;
}

/**
 * Whether a Bots list takes the drag at `point`: it admits the dragged row,
 * and the point is where its rows are seen. The list's box runs on under its
 * search bar and past its scroller's edges, where none of it shows.
 */
function botOrderListTakes(
  data: unknown,
  source: EpicCanvasDragSourceData | null,
  point: PointLike | null,
): boolean {
  const target = readTaskBotOrderDropTargetData(data);
  if (target === null || source === null || point === null) return false;
  const viewport = target.viewport();
  return (
    viewport !== null &&
    point.x >= viewport.left &&
    point.x < viewport.left + viewport.width &&
    point.y >= viewport.top &&
    point.y < viewport.top + viewport.height &&
    target.accepts(source)
  );
}

/**
 * Pointer or keyboard hit testing with a priority ladder for overlapping targets
 * (see `TARGET_KIND_PRIORITY`). Targets incompatible with the active source
 * kind are dropped up front so e.g. a rail drag never lights up a pane body.
 */
export const epicRootCollisionDetection: CollisionDetection = (args) => {
  lastCollisionPointerPoint = args.pointerCoordinates ?? {
    x: args.collisionRect.left + args.collisionRect.width / 2,
    y: args.collisionRect.top + args.collisionRect.height / 2,
  };
  const activeKind = readActiveDragKind(args.active);
  const activeSource = readActiveDragSource(args.active);
  const compatibleKinds = targetKindsForSource(activeKind, activeSource);
  if (compatibleKinds.length === 0) return [];
  const kindByContainerId = new Map<
    string | number,
    EpicRootDropTargetKind | null
  >(
    args.droppableContainers.map((container) => [
      container.id,
      readDropTargetKind(container.data.current),
    ]),
  );
  const hits =
    args.pointerCoordinates === null
      ? rectIntersection(args)
      : pointerWithin(args);
  const rankedHits = hits.flatMap((hit) => {
    const kind = kindByContainerId.get(hit.id) ?? null;
    if (kind === null || !compatibleKinds.includes(kind)) return [];
    if (kind === COMPOSER_ATTACHMENT_DROP_TARGET_TYPE) {
      const container = args.droppableContainers.find(
        (candidate) => candidate.id === hit.id,
      );
      const target = readComposerAttachmentDropTargetData(
        container?.data.current,
      );
      if (
        activeSource === null ||
        target === null ||
        !(target.accepts(activeSource) || target.swallows(activeSource))
      ) {
        return [];
      }
    }
    if (
      kind === TASK_BOT_ORDER_DROP_TARGET_TYPE &&
      !botOrderListTakes(
        args.droppableContainers.find((candidate) => candidate.id === hit.id)
          ?.data.current,
        activeSource,
        lastCollisionPointerPoint,
      )
    ) {
      return [];
    }
    return [{ hit, rank: TARGET_KIND_PRIORITY[kind] }];
  });
  const topRank = rankedHits.reduce(
    (best, entry) => Math.min(best, entry.rank),
    Number.POSITIVE_INFINITY,
  );
  return rankedHits
    .filter((entry) => entry.rank === topRank)
    .map((entry) => entry.hit);
};
