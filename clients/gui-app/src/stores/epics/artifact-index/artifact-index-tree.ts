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

/** A held level as the tree draws it. */
interface DrawnIndexLevel {
  /** The level's total as drawn, `null` until the lane states one. */
  readonly total: number | null;
  /** The row drawn at a drawn offset, `null` where nothing loaded is drawn. */
  rowAt(offset: number): IndexLevelRowAt | null;
  /** The loaded rows drawn, ascending by drawn offset. */
  loadedRows(): readonly {
    readonly offset: number;
    readonly at: IndexLevelRowAt;
  }[];
  /** The level's own offsets a drawn window needs covered. */
  levelWindow(drawn: LevelSpan): LevelSpan | null;
  /** Where the lane's offset is drawn, `null` where that row is not drawn. */
  drawnOffset(levelOffset: number): number | null;
}

/**
 * A held level as the tree draws it: today exactly as held. This device's
 * writes in flight are drawn here and nowhere else, by the write overlay that
 * takes this function's place (a condition of switching the sidebar to the
 * index lane).
 */
function drawnIndexLevel(level: IndexLevel): DrawnIndexLevel {
  return {
    total: level.total,
    rowAt: (offset) => indexLevelRowAt(level, offset),
    loadedRows: () =>
      level.ranges.flatMap((range) => {
        const current = isHeldRangeCurrent(level, range);
        return range.rows.map((row, index) => ({
          offset: range.start + index,
          at: { row, current },
        }));
      }),
    levelWindow: (drawn) => drawn,
    drawnOffset: (levelOffset) => levelOffset,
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
  | (TreeRowPlace & { readonly kind: "loading" });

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
  /** Ascending by offset. */
  readonly anchors: readonly TreeAnchor[];
  /** The level's rows and every spliced level's, laid out. */
  readonly flatSize: number;
}

/** A laid-out level, where its rows begin in the list. */
interface LaidOutLevel {
  readonly level: TreeLevel;
  readonly start: number;
}

/** The laid-out tree. */
export interface ArtifactIndexTreeLayout {
  readonly root: TreeLevel;
  /** The root level's total as the lane stated it, `null` before it states one. */
  readonly rootTotal: number | null;
  /** Every laid-out level, by canonical key. Each is laid out once. */
  readonly levels: ReadonlyMap<string, LaidOutLevel>;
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

/** The tree has no filter: every level is read unfiltered. */
const UNFILTERED: EpicIndexLevelKey["filter"] = { statuses: [], kinds: [] };

function levelKeyAt(
  position: EpicIndexPosition,
  view: ArtifactIndexTreeView,
): EpicIndexLevelKey {
  return { position, sort: view.sort, filter: UNFILTERED };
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
      const level = held === null ? null : drawnIndexLevel(held);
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
      if (!opensLevel(at.row, source.drawnLevel(childCanonicalKey))) continue;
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
    anchors,
    flatSize: size + spliced,
  };
}

function indexLevels(
  level: TreeLevel,
  start: number,
  into: Map<string, LaidOutLevel>,
): void {
  into.set(level.canonicalKey, { level, start });
  for (const anchor of level.anchors) {
    indexLevels(anchor.child, start + anchor.flatOffset + 1, into);
  }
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
  indexLevels(root, 0, laidOut);
  return { root, rootTotal: root.drawn?.total ?? null, levels: laidOut };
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
  const at = level.drawn === null ? null : level.drawn.rowAt(offset);
  const where = { depth: level.depth, level: level.canonicalKey, offset };
  if (at === null) {
    return { kind: "loading", key: rowKey([where.level, offset]), ...where };
  }
  const opened = openedBy(at.row, level.key.position);
  const opening = {
    key: rowKey(
      at.current
        ? [where.level, opened.key]
        : [where.level, opened.key, offset],
    ),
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

/**
 * A drawn row's key from its level and what names it there: its expansion
 * key, its offset as well when read at an older revision, or its offset alone
 * while it loads. Each part is its own JSON value, so no two keys collide.
 */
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
