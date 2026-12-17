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
  EpicIndexFilter,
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

/** What a reader's tree shows: one sort and filter for every level, and what is expanded. */
export interface ArtifactIndexTreeView {
  readonly sort: EpicIndexSort;
  readonly filter: EpicIndexFilter;
  /** Artifact ids and {@link artifactIndexFolderKey} keys drawn expanded. */
  readonly expanded: ReadonlySet<string>;
}

interface TreeRowPlace {
  /** The row's key: an artifact id, a folder key, or a loading slot's. */
  readonly key: string;
  /** Levels above the row's level, 0 at the root. */
  readonly depth: number;
  /** The canonical key of the level the row is in. */
  readonly level: string;
  readonly offset: number;
}

/** One row of the flattened tree. */
export type ArtifactIndexTreeRow =
  | (TreeRowPlace & {
      readonly kind: "artifact";
      readonly row: ArtifactIndexArtifactRow;
      /** Read at its level's latest revision. */
      readonly current: boolean;
      /** Drawn expanded: in the view's expansion, with children to show. */
      readonly expanded: boolean;
    })
  | (TreeRowPlace & {
      readonly kind: "folder";
      readonly row: ArtifactIndexFolderRow;
      readonly current: boolean;
      readonly expanded: boolean;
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

function levelKeyAt(
  position: EpicIndexPosition,
  view: ArtifactIndexTreeView,
): EpicIndexLevelKey {
  return { position, sort: view.sort, filter: view.filter };
}

/** Where a row that opens a level is drawn. */
interface Placement {
  readonly level: string;
  readonly offset: number;
  readonly current: boolean;
}

interface LayoutSource {
  readonly levels: HeldLevels;
  readonly view: ArtifactIndexTreeView;
}

/**
 * Whether a loaded row the view expands opens its level: it has children to
 * show, or its level, held, says it has. A row that still counts children
 * keeps its level held when the level's cached total says none, so a total
 * gone stale while it was not covered is read again rather than believed.
 */
function opensLevel(row: EpicIndexLevelRow, child: TreeLevel): boolean {
  return child.flatSize > 0 || row.childCount > 0;
}

/**
 * Where each expanded key's level is spliced: one row per key. Rows read at
 * different revisions can draw one artifact in two levels at once (it moved,
 * and one level has not been read again); the row read at its level's latest
 * revision wins, else the first in tree order. Every level reachable through
 * an expanded row is visited once.
 */
function placements(source: LayoutSource): ReadonlyMap<string, Placement> {
  const { levels, view } = source;
  const won = new Map<string, Placement>();
  const visited = new Set<string>();
  const visit = (key: EpicIndexLevelKey): void => {
    const canonicalKey = canonicalIndexLevelKey(key);
    if (visited.has(canonicalKey)) return;
    visited.add(canonicalKey);
    const held = heldLevelOf(levels, canonicalKey);
    if (held === null) return;
    for (const { offset, at } of drawnIndexLevel(held).loadedRows()) {
      const opened = openedBy(at.row, key.position);
      if (!view.expanded.has(opened.key)) continue;
      const placed = won.get(opened.key);
      if (placed === undefined || (at.current && !placed.current)) {
        won.set(opened.key, {
          level: canonicalKey,
          offset,
          current: at.current,
        });
      }
      visit(levelKeyAt(opened.position, view));
    }
  };
  visit(levelKeyAt({ kind: "root" }, view));
  return won;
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
  const held = heldLevelOf(source.levels, canonicalKey);
  const drawn = held === null ? null : drawnIndexLevel(held);
  const size = drawn?.total ?? rowCount;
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
    if (!opensLevel(at.row, child)) continue;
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
  const source = { levels, view };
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
    return {
      kind: "loading",
      key: `artifact-index-loading:${level.canonicalKey}:${String(offset)}`,
      ...where,
    };
  }
  const expanded = level.anchors.some((anchor) => anchor.offset === offset);
  const opened = openedBy(at.row, level.key.position);
  if (at.row.row === "artifact") {
    return {
      kind: "artifact",
      key: opened.key,
      ...where,
      row: at.row,
      current: at.current,
      expanded,
    };
  }
  return {
    kind: "folder",
    key: opened.key,
    ...where,
    row: at.row,
    current: at.current,
    expanded,
    position: opened.position,
  };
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
