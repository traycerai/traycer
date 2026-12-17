import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import type {
  ArtifactSelectionLayout,
  ArtifactSelectionLevel,
} from "./artifact-index-selection";
/**
 * A reader's tree over the index lane's levels, flattened into one list of
 * rows a windowed list can draw: the root level's offsets in order, with each
 * expanded row's level spliced in under it.
 *
 * The list is laid out from what the store holds, never from the whole index.
 * A level counts every offset it has, loaded or not, so the list's length and
 * every row's index are right before the rows arrive: an offset no held range
 * has yet is a `loading` row. An expanded row's level is spliced in only where
 * the row itself is loaded, since its offset is where it goes; until then it
 * draws collapsed.
 *
 * Expansion is the reader's: artifact ids and {@link artifactIndexFolderKey}
 * keys, so one surface can keep it per panel and another per screen.
 *
 * Every level is read through {@link drawnIndexLevel}, the one place a held
 * level becomes what the tree draws. Offsets in the layout, the rows and the
 * windows are drawn offsets; the lane's own offsets meet them only there.
 */
import type {
  EpicIndexFolderParent,
  EpicIndexLevelKey,
  EpicIndexLevelRow,
  EpicIndexPosition,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  canonicalIndexLevelKey,
  indexLevelRowAt,
  isHeldRangeCurrent,
  type ArtifactIndexState,
  type IndexLevel,
  type IndexLevelRowAt,
} from "./artifact-index-store";

/** The store's levels, by canonical key: all the layout reads. */
type HeldLevels = ArtifactIndexState["levels"];

function heldLevelOf(
  levels: HeldLevels,
  canonicalKey: string,
): IndexLevel | null {
  return Object.hasOwn(levels, canonicalKey) ? levels[canonicalKey] : null;
}

/** Offsets of a level, end exclusive. */
interface LevelSpan {
  readonly start: number;
  readonly end: number;
}

interface DrawnLoadedRow {
  readonly offset: number;
  readonly at: IndexLevelRowAt;
}

/** A held level as the tree draws it. */
interface DrawnIndexLevel {
  /** The level's total as drawn, `null` until the lane states one. */
  readonly total: number | null;
  readonly folders: number | null;
  readonly reportedTotal: number | null;
  readonly confirmed: boolean;
  /** The row drawn at a drawn offset, `null` where nothing loaded is drawn. */
  rowAt(offset: number): IndexLevelRowAt | null;
  /** The loaded rows drawn, ascending by drawn offset. */
  loadedRows(): readonly DrawnLoadedRow[];
  /** The level's own offsets a drawn window needs covered. */
  levelWindow(drawn: LevelSpan): LevelSpan | null;
  /** Where the lane's offset is drawn, `null` where that row is not drawn. */
  drawnOffset(levelOffset: number): number | null;
}

/** Remove only loaded rows named by an in-flight delete. All watches use
 * wire offsets, so the rest of a large level stays sparse. */
function drawnIndexLevel(
  level: IndexLevel,
  deleted: ReadonlySet<string> | undefined,
): DrawnIndexLevel {
  const removed = new Set<number>();
  const pendingDelete = (row: EpicIndexLevelRow): boolean =>
    row.row === "artifact" && deleted?.has(row.artifact.id) === true;
  if (deleted !== undefined && deleted.size > 0) {
    for (const range of level.ranges) {
      if (!isHeldRangeCurrent(level, range)) continue;
      range.rows.forEach((row, index) => {
        const offset = range.start + index;
        if (
          pendingDelete(row) &&
          (level.total === null || offset < level.total)
        ) {
          removed.add(offset);
        }
      });
    }
  }

  const wireOffset = (drawn: number): number => {
    let offset = drawn;
    for (const cut of removed) {
      if (cut > offset) break;
      offset += 1;
    }
    return offset;
  };
  const drawnOffset = (wire: number): number | null => {
    if (removed.has(wire)) return null;
    let offset = wire;
    for (const cut of removed) {
      if (cut >= wire) break;
      offset -= 1;
    }
    return offset;
  };
  let loaded: readonly DrawnLoadedRow[] | null = null;
  return {
    total: level.total === null ? null : level.total - removed.size,
    reportedTotal: level.total,
    confirmed: level.revision !== null,
    folders: level.folders,
    rowAt: (offset) => {
      const at = indexLevelRowAt(level, wireOffset(offset));
      return at !== null && pendingDelete(at.row) ? null : at;
    },
    loadedRows: () => {
      loaded ??= level.ranges.flatMap((range) => {
        const current = isHeldRangeCurrent(level, range);
        return range.rows.flatMap((row, index) => {
          if (pendingDelete(row)) return [];
          const offset = drawnOffset(range.start + index);
          return offset === null ? [] : [{ offset, at: { row, current } }];
        });
      });
      return loaded;
    },
    levelWindow: ({ start, end }) => ({
      start: wireOffset(start),
      end: wireOffset(end - 1) + 1,
    }),
    drawnOffset,
  };
}

type ArtifactIndexArtifactRow = Extract<
  EpicIndexLevelRow,
  { readonly row: "artifact" }
>;
type ArtifactIndexFolderRow = Extract<
  EpicIndexLevelRow,
  { readonly row: "folder" }
>;

/** What a reader's tree shows: one sort for every level, and what is expanded. */
export interface ArtifactIndexTreeView {
  readonly sort: EpicIndexSort;
  /** Artifact ids and {@link artifactIndexFolderKey} keys drawn expanded. */
  readonly expanded: ReadonlySet<string>;
  readonly pendingCreates?: ReadonlyMap<string | null, string>;
  readonly acknowledgedCreates?: ReadonlyMap<string | null, string>;
  readonly deleted?: ReadonlySet<string>;
}

interface TreeRowPlace {
  /**
   * The drawn row's identity in the list: no two rows of a layout share it.
   * A row read at its level's latest revision keeps it while it moves within
   * the level; one read at an older revision is keyed by its offset too,
   * since two levels, or two offsets of one, can draw it while they disagree.
   */
  readonly key: string;
  /** Levels above the row's level, 0 at the root. */
  readonly depth: number;
  /** The canonical key of the level the row is in. */
  readonly level: string;
  readonly offset: number;
}

interface OpeningRow {
  /** Read at its level's latest revision. */
  readonly current: boolean;
  /** What the view's expansion holds for it: its artifact id or {@link artifactIndexFolderKey}. */
  readonly expansionKey: string;
  /** Drawn expanded: in the view's expansion, with children to show. */
  readonly expanded: boolean;
}

/** One row of the flattened tree. */
export type ArtifactIndexTreeRow =
  | (TreeRowPlace &
      OpeningRow & {
        readonly kind: "artifact";
        readonly row: ArtifactIndexArtifactRow;
      })
  | (TreeRowPlace &
      OpeningRow & {
        readonly kind: "folder";
        readonly row: ArtifactIndexFolderRow;
        /** The folder's own position, the level it opens. */
        readonly position: EpicIndexPosition;
      })
  | (TreeRowPlace & { readonly kind: "loading" })
  | (TreeRowPlace & { readonly kind: "pending"; readonly name: string });

/** An expanded, loaded row of a level and the level it opens. */
interface TreeAnchor {
  readonly offset: number;
  readonly child: TreeLevel;
  /** The anchor row's index within its level's laid-out rows. */
  readonly flatOffset: number;
}

/** One level as laid out: its offsets, with expanded rows' levels after them. */
interface TreeLevel {
  readonly key: EpicIndexLevelKey;
  readonly canonicalKey: string;
  /** `null` while the store holds nothing of it. */
  readonly drawn: DrawnIndexLevel | null;
  readonly depth: number;
  /** Offsets in the level: its total, or, before the lane states one, the parent row's count. */
  readonly size: number;
  readonly pending: string | null;
  /** Ascending by offset. */
  readonly anchors: readonly TreeAnchor[];
  /** The level's rows and every spliced level's, laid out. */
  readonly flatSize: number;
}

/** A laid-out level, where its rows begin in the list. */
interface LaidOutLevel {
  readonly level: TreeLevel;
  readonly start: number;
  readonly selectionChain: readonly string[];
}

interface LoadedRowPlace {
  readonly level: string;
  readonly offset: number;
  readonly current: boolean;
}

/** The laid-out tree. */
export interface ArtifactIndexTreeLayout {
  readonly root: TreeLevel;
  /** The root level's total as the lane stated it, `null` before it states one. */
  readonly rootTotal: number | null;
  /** Every laid-out level, by canonical key. Each is laid out once. */
  readonly levels: ReadonlyMap<string, LaidOutLevel>;
  readonly emptyPositions: ReadonlySet<string>;
  readonly loadedByKey: ReadonlyMap<string, LoadedRowPlace>;
  readonly currentArtifacts: ReadonlyMap<
    string,
    { readonly level: string; readonly offset: number }
  >;
}

const FOLDER_KEY_PREFIX = "artifact-index-folder:";

/**
 * A folder row's key in a reader's expansion: the folder's owner and path,
 * which is what names it, since a folder is not an artifact and has no id.
 * Distinct from the whole-tree sidebar's folder keys, which name a path alone.
 */
export function artifactIndexFolderKey(
  parent: EpicIndexFolderParent,
  path: string,
): string {
  return `${FOLDER_KEY_PREFIX}${JSON.stringify(
    parent.kind === "root"
      ? ["root", path]
      : ["artifact", parent.artifactId, path],
  )}`;
}

/** Where a folder row in a level at `position` belongs: the root or artifact its path is relative to. */
function folderParentOf(position: EpicIndexPosition): EpicIndexFolderParent {
  switch (position.kind) {
    case "root":
      return { kind: "root" };
    case "artifact":
      return { kind: "artifact", artifactId: position.artifactId };
    case "folder":
      return position.parent;
  }
}

/** The position a row opens, and its key in the reader's expansion. */
function openedBy(
  row: EpicIndexLevelRow,
  position: EpicIndexPosition,
): { readonly key: string; readonly position: EpicIndexPosition } {
  if (row.row === "artifact") {
    return {
      key: row.artifact.id,
      position: { kind: "artifact", artifactId: row.artifact.id },
    };
  }
  const parent = folderParentOf(position);
  return {
    key: artifactIndexFolderKey(parent, row.path),
    position: { kind: "folder", parent, path: row.path },
  };
}

function levelKeyAt(
  position: EpicIndexPosition,
  view: ArtifactIndexTreeView,
): EpicIndexLevelKey {
  return { position, sort: view.sort };
}

/** Where a row that opens a level is drawn. */
interface Placement {
  readonly level: string;
  readonly offset: number;
}

interface LayoutSource {
  readonly view: ArtifactIndexTreeView;
  /** The held level at a canonical key as drawn, `null` while the store holds nothing of it; one per layout. */
  drawnLevel(canonicalKey: string): DrawnIndexLevel | null;
}

function layoutSource(
  levels: HeldLevels,
  view: ArtifactIndexTreeView,
): LayoutSource {
  const drawn = new Map<string, DrawnIndexLevel | null>();
  return {
    view,
    drawnLevel(canonicalKey) {
      const cached = drawn.get(canonicalKey);
      if (cached !== undefined) return cached;
      const held = heldLevelOf(levels, canonicalKey);
      const level = held === null ? null : drawnIndexLevel(held, view.deleted);
      drawn.set(canonicalKey, level);
      return level;
    },
  };
}

/** The offsets a level draws: its total, or, before the lane states one, the opening row's count. */
function levelSize(drawn: DrawnIndexLevel | null, rowCount: number): number {
  return drawn?.total ?? rowCount;
}

/**
 * Whether a loaded row the view expands opens its level: it has children to
 * show, or its level, held, says it has. A row that still counts children
 * keeps its level held when the level's cached total says none, so a total
 * gone stale while it was not covered is read again rather than believed.
 */
function opensLevel(
  row: EpicIndexLevelRow,
  child: DrawnIndexLevel | null,
): boolean {
  return levelSize(child, row.childCount) > 0 || row.childCount > 0;
}

function pendingName(
  view: ArtifactIndexTreeView,
  position: EpicIndexPosition,
): string | null {
  if (position.kind === "folder") return null;
  return (
    view.pendingCreates?.get(
      position.kind === "root" ? null : position.artifactId,
    ) ?? null
  );
}

/** A drawn row the view expands, and the level it opens. */
interface Opening extends Placement {
  readonly expansionKey: string;
  readonly child: EpicIndexLevelKey;
  readonly childCanonicalKey: string;
  readonly rowCount: number;
  readonly current: boolean;
  /** The offsets from the root down to the row: tree order. */
  readonly path: readonly number[];
}

/** Whether `a` is placed before `b`: read at its level's latest revision, then earlier in tree order. */
function placedBefore(a: Opening, b: Opening): boolean {
  if (a.current !== b.current) return a.current;
  const shared = Math.min(a.path.length, b.path.length);
  for (let index = 0; index < shared; index += 1) {
    if (a.path[index] !== b.path[index]) return a.path[index] < b.path[index];
  }
  return a.path.length < b.path.length;
}

/** Add an opening to a queue that keeps the next to place last. */
function enqueue(queue: Opening[], opening: Opening): void {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (placedBefore(queue[middle], opening)) high = middle;
    else low = middle + 1;
  }
  queue.splice(low, 0, opening);
}

/**
 * Where each expanded key's level is spliced: one drawn row per key. Rows
 * read at different revisions can draw one artifact in two places at once (it
 * moved, and a level has not been read again). Levels are placed outward
 * from the root, each once, so every placement is drawn and reachable and no
 * level is placed inside itself: of the rows that open a level under levels
 * already placed, one read at its level's latest revision is taken before any
 * other, then the first in tree order.
 */
function placements(source: LayoutSource): ReadonlyMap<string, Placement> {
  const { view } = source;
  const placed = new Map<string, Placement>();
  const placedLevels = new Set<string>();
  const queue: Opening[] = [];
  const explore = (
    key: EpicIndexLevelKey,
    canonicalKey: string,
    from: { readonly rowCount: number; readonly path: readonly number[] },
  ): void => {
    placedLevels.add(canonicalKey);
    const drawn = source.drawnLevel(canonicalKey);
    const size = levelSize(drawn, from.rowCount);
    for (const { offset, at } of drawn?.loadedRows() ?? []) {
      if (offset >= size) break;
      const opened = openedBy(at.row, key.position);
      if (!view.expanded.has(opened.key)) continue;
      const child = levelKeyAt(opened.position, view);
      const childCanonicalKey = canonicalIndexLevelKey(child);
      if (
        !opensLevel(at.row, source.drawnLevel(childCanonicalKey)) &&
        pendingName(view, opened.position) === null
      )
        continue;
      enqueue(queue, {
        level: canonicalKey,
        offset,
        expansionKey: opened.key,
        child,
        childCanonicalKey,
        rowCount: at.row.childCount,
        current: at.current,
        path: [...from.path, offset],
      });
    }
  };
  const root = levelKeyAt({ kind: "root" }, view);
  explore(root, canonicalIndexLevelKey(root), { rowCount: 0, path: [] });
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (placedLevels.has(next.childCanonicalKey)) continue;
    placed.set(next.expansionKey, { level: next.level, offset: next.offset });
    explore(next.child, next.childCanonicalKey, next);
  }
  return placed;
}

/**
 * Lay out the level at `key` and, under each of its loaded rows that won its
 * key's placement, the level that row opens. `rowCount` is its size until
 * the lane states a total: the opening row's `childCount`.
 */
function layoutLevel(
  source: LayoutSource & { readonly placed: ReadonlyMap<string, Placement> },
  place: {
    readonly key: EpicIndexLevelKey;
    readonly depth: number;
    readonly rowCount: number;
  },
): TreeLevel {
  const { key, depth, rowCount } = place;
  const canonicalKey = canonicalIndexLevelKey(key);
  const drawn = source.drawnLevel(canonicalKey);
  const size = levelSize(drawn, rowCount);
  const parent =
    key.position.kind === "artifact" ? key.position.artifactId : null;
  const created =
    key.position.kind === "folder"
      ? undefined
      : source.view.acknowledgedCreates?.get(parent);
  const createDrawn =
    created !== undefined &&
    drawn
      ?.loadedRows()
      .some(
        ({ at, offset }) =>
          at.current &&
          offset < size &&
          at.row.row === "artifact" &&
          at.row.artifact.id === created,
      ) === true;
  const pending = createDrawn ? null : pendingName(source.view, key.position);
  const anchors: TreeAnchor[] = [];
  let spliced = 0;
  for (const { offset, at } of drawn?.loadedRows() ?? []) {
    if (offset >= size) break;
    const opened = openedBy(at.row, key.position);
    const placed = source.placed.get(opened.key);
    if (placed?.level !== canonicalKey || placed.offset !== offset) continue;
    const child = layoutLevel(source, {
      key: levelKeyAt(opened.position, source.view),
      depth: depth + 1,
      rowCount: at.row.childCount,
    });
    anchors.push({ offset, child, flatOffset: offset + spliced });
    spliced += child.flatSize;
  }
  return {
    key,
    canonicalKey,
    drawn,
    depth,
    size,
    pending,
    anchors,
    flatSize: size + spliced + (pending === null ? 0 : 1),
  };
}

function indexLevels(
  level: TreeLevel,
  start: number,
  into: Map<string, LaidOutLevel>,
  parentChain: readonly string[],
): void {
  const selectionChain = [
    ...parentChain,
    epicIndexSelectionPositionKey(level.key.position),
  ];
  into.set(level.canonicalKey, { level, start, selectionChain });
  for (const anchor of level.anchors) {
    indexLevels(
      anchor.child,
      start + anchor.flatOffset + 1,
      into,
      selectionChain,
    );
  }
}

function currentEmptyLevels(
  levels: HeldLevels,
  sort: EpicIndexSort,
): Set<string> {
  const emptyPositions = new Set<string>();
  for (const held of Object.values(levels)) {
    if (
      held.revision !== null &&
      held.total === 0 &&
      held.key.sort.field === sort.field &&
      held.key.sort.direction === sort.direction
    ) {
      emptyPositions.add(epicIndexSelectionPositionKey(held.key.position));
    }
  }
  return emptyPositions;
}

function rememberLoadedRow(
  loadedByKey: Map<string, LoadedRowPlace>,
  key: string,
  place: LoadedRowPlace,
): void {
  const primary = loadedByKey.get(key);
  if (primary !== undefined && (primary.current || !place.current)) {
    loadedByKey.set(duplicateRowKey(key, place), place);
    return;
  }
  if (primary !== undefined)
    loadedByKey.set(duplicateRowKey(key, primary), primary);
  loadedByKey.set(key, place);
}

function indexLoadedRows(
  levels: HeldLevels,
  source: LayoutSource,
  laidOut: ReadonlyMap<string, LaidOutLevel>,
) {
  const currentArtifacts = new Map<string, { level: string; offset: number }>();
  const loadedByKey = new Map<string, LoadedRowPlace>();
  const emptyPositions = currentEmptyLevels(levels, source.view.sort);
  for (const { level } of laidOut.values()) {
    const drawn = level.drawn;
    if (drawn === null) continue;
    for (const { offset, at } of drawn.loadedRows()) {
      if (offset >= level.size) break;
      const opened = openedBy(at.row, level.key.position);
      const wire = drawn.levelWindow({ start: offset, end: offset + 1 });
      if (wire === null) continue;
      const place = {
        level: level.canonicalKey,
        offset: wire.start,
        current: at.current,
      };
      const key = rowKey([at.row.row, opened.key]);
      rememberLoadedRow(loadedByKey, key, place);
      if (!at.current) continue;
      if (at.row.childCount === 0) {
        const position = opened.position;
        const child = source.drawnLevel(
          canonicalIndexLevelKey({ position, sort: source.view.sort }),
        );
        if (child === null || !child.confirmed || child.reportedTotal === 0) {
          emptyPositions.add(epicIndexSelectionPositionKey(position));
        }
      }
      if (at.row.row !== "artifact" || currentArtifacts.has(at.row.artifact.id))
        continue;
      currentArtifacts.set(at.row.artifact.id, place);
    }
  }
  return { emptyPositions, loadedByKey, currentArtifacts };
}

/** Lay out a reader's tree from the store's levels, starting at the task root. */
export function layoutArtifactIndexTree(
  levels: HeldLevels,
  view: ArtifactIndexTreeView,
): ArtifactIndexTreeLayout {
  const source = layoutSource(levels, view);
  const root = layoutLevel(
    { ...source, placed: placements(source) },
    { key: levelKeyAt({ kind: "root" }, view), depth: 0, rowCount: 0 },
  );
  const laidOut = new Map<string, LaidOutLevel>();
  indexLevels(root, 0, laidOut, []);
  return {
    root,
    rootTotal: root.drawn?.reportedTotal ?? null,
    levels: laidOut,
    ...indexLoadedRows(levels, source, laidOut),
  };
}

/** Selection reads level totals and held rows only, regardless of flattened size. */
export function artifactIndexTreeSelectionLayout(
  layout: ArtifactIndexTreeLayout,
): ArtifactSelectionLayout {
  const levels = new Map<string, ArtifactSelectionLevel>();
  const rows = new Map<string, readonly string[]>();
  for (const { level, selectionChain } of layout.levels.values()) {
    const drawn = level.drawn;
    const artifactCount =
      drawn === null || drawn.reportedTotal === null || drawn.folders === null
        ? null
        : drawn.reportedTotal - drawn.folders;
    let currentArtifacts = 0;
    let currentRows = 0;
    for (const { offset, at } of drawn?.loadedRows() ?? []) {
      if (!at.current || offset >= level.size) continue;
      currentRows += 1;
      if (at.row.row !== "artifact") continue;
      currentArtifacts += 1;
      if (!rows.has(at.row.artifact.id))
        rows.set(at.row.artifact.id, selectionChain);
    }
    levels.set(epicIndexSelectionPositionKey(level.key.position), {
      position: level.key.position,
      chain: selectionChain,
      artifactCount,
      complete: drawn?.confirmed === true && currentArtifacts === artifactCount,
      allRowsCurrent:
        drawn?.confirmed === true && currentRows === drawn.reportedTotal,
    });
  }
  return {
    levels,
    rows,
    emptyPositions: layout.emptyPositions,
    retainMissing: layout.rootTotal === null,
  };
}

/** The level and offset at a laid-out row's index, `null` past the end. */
function artifactIndexTreePlaceAt(
  layout: ArtifactIndexTreeLayout,
  index: number,
): { readonly level: TreeLevel; readonly offset: number } | null {
  if (index < 0 || index >= layout.root.flatSize) return null;
  let level = layout.root;
  let within = index;
  for (;;) {
    let skipped = 0;
    let child: TreeLevel | null = null;
    for (const anchor of level.anchors) {
      if (within <= anchor.flatOffset) break;
      if (within <= anchor.flatOffset + anchor.child.flatSize) {
        child = anchor.child;
        within -= anchor.flatOffset + 1;
        break;
      }
      skipped += anchor.child.flatSize;
    }
    if (child === null) return { level, offset: within - skipped };
    level = child;
  }
}

/**
 * The row index of a level's offset as the lane counts it (a `locate`
 * answer's), `null` where that level is not laid out or the row is not drawn.
 */
export function artifactIndexTreeIndexOf(
  layout: ArtifactIndexTreeLayout,
  canonicalKey: string,
  levelOffset: number,
): number | null {
  const laid = layout.levels.get(canonicalKey);
  if (laid === undefined) return null;
  const offset =
    laid.level.drawn === null
      ? levelOffset
      : laid.level.drawn.drawnOffset(levelOffset);
  if (offset === null || offset < 0 || offset >= laid.level.size) {
    return null;
  }
  let index = laid.start + offset;
  for (const anchor of laid.level.anchors) {
    if (anchor.offset >= offset) break;
    index += anchor.child.flatSize;
  }
  return index;
}

/** The row at a laid-out index, `null` past the end. */
export function artifactIndexTreeRowAt(
  layout: ArtifactIndexTreeLayout,
  index: number,
): ArtifactIndexTreeRow | null {
  const place = artifactIndexTreePlaceAt(layout, index);
  if (place === null) return null;
  const { level, offset } = place;
  const drawn = level.drawn;
  const at = drawn?.rowAt(offset) ?? null;
  const wire = drawn?.levelWindow({ start: offset, end: offset + 1 });
  const where = { depth: level.depth, level: level.canonicalKey, offset };
  if (offset === level.size && level.pending !== null) {
    return {
      kind: "pending",
      key: rowKey([where.level, "pending"]),
      name: level.pending,
      ...where,
    };
  }
  if (at === null) {
    return { kind: "loading", key: rowKey([where.level, offset]), ...where };
  }
  const opened = openedBy(at.row, level.key.position);
  const primaryKey = rowKey([at.row.row, opened.key]);
  const primary = layout.loadedByKey.get(primaryKey);
  const wireOffset = wire?.start ?? offset;
  const key =
    primary?.level === level.canonicalKey && primary.offset === wireOffset
      ? primaryKey
      : duplicateRowKey(primaryKey, {
          level: level.canonicalKey,
          offset: wireOffset,
        });
  const opening = {
    key,
    ...where,
    current: at.current,
    expansionKey: opened.key,
    expanded: level.anchors.some((anchor) => anchor.offset === offset),
  };
  if (at.row.row === "artifact") {
    return { kind: "artifact", ...opening, row: at.row };
  }
  return {
    kind: "folder",
    ...opening,
    row: at.row,
    position: opened.position,
  };
}

/** The primary copy keeps its key as its range becomes stale or moves. */
function duplicateRowKey(
  primary: string,
  place: Pick<LoadedRowPlace, "level" | "offset">,
): string {
  return rowKey([primary, place.level, place.offset]);
}

function rowKey(parts: readonly (string | number)[]): string {
  return `artifact-index-row:${JSON.stringify(parts)}`;
}

/**
 * Per laid-out level, the level's own offsets of the rows other levels are
 * spliced under: what keeps those levels in the layout, so the store must
 * keep them.
 */
export function artifactIndexTreeAnchors(
  layout: ArtifactIndexTreeLayout,
): ReadonlyMap<string, readonly number[]> {
  const anchors = new Map<string, readonly number[]>();
  for (const [canonicalKey, { level }] of layout.levels) {
    const { drawn } = level;
    anchors.set(
      canonicalKey,
      level.anchors.flatMap((anchor) => {
        if (drawn === null) return [anchor.offset];
        const own = drawn.levelWindow({
          start: anchor.offset,
          end: anchor.offset + 1,
        });
        return own === null ? [] : [own.start];
      }),
    );
  }
  return anchors;
}

/**
 * The window of its own offsets each laid-out level needs covered for a
 * window of row indexes: per level, from its first drawn row in it to its
 * last. Levels with no row in it are absent.
 */
export function artifactIndexTreeLevelWindows(
  layout: ArtifactIndexTreeLayout,
  start: number,
  end: number,
): ReadonlyMap<string, LevelSpan> {
  const windows = new Map<string, { start: number; end: number }>();
  const last = Math.min(end, layout.root.flatSize);
  for (let index = Math.max(0, start); index < last; index += 1) {
    const place = artifactIndexTreePlaceAt(layout, index);
    if (place === null) break;
    if (place.offset === place.level.size) continue;
    const window = windows.get(place.level.canonicalKey);
    if (window === undefined) {
      windows.set(place.level.canonicalKey, {
        start: place.offset,
        end: place.offset + 1,
      });
    } else {
      window.end = place.offset + 1;
    }
  }
  const levelWindows = new Map<string, LevelSpan>();
  for (const [canonicalKey, window] of windows) {
    const drawn = layout.levels.get(canonicalKey)?.level.drawn ?? null;
    const levelWindow = drawn === null ? window : drawn.levelWindow(window);
    if (levelWindow !== null) levelWindows.set(canonicalKey, levelWindow);
  }
  return levelWindows;
}
