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
  indexLevelOf,
  indexLevelRowAt,
  isHeldRangeCurrent,
  type ArtifactIndexState,
  type IndexLevel,
  type IndexLevelRowAt,
} from "./artifact-index-store";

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

/** The laid-out tree. */
export interface ArtifactIndexTreeLayout {
  readonly root: TreeLevel;
  /** The root level's total as the lane stated it, `null` before it states one. */
  readonly rootTotal: number | null;
  /** Every laid-out level, by canonical key, with its first row's index. */
  readonly levels: ReadonlyMap<
    string,
    { readonly level: TreeLevel; readonly start: number }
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
  return { position, sort: view.sort, filter: view.filter };
}

/** A level to lay out and where it sits. */
interface LevelPlace {
  readonly key: EpicIndexLevelKey;
  readonly depth: number;
  /** Its size until the lane states a total: the opening row's `childCount`. */
  readonly rowCount: number;
  /**
   * The artifacts above it, so a row read at another revision that names one
   * of them again opens nothing.
   */
  readonly path: ReadonlySet<string>;
}

/**
 * Lay out the level at `place` and, under each of its loaded rows the view
 * expands, the level that row opens.
 */
function layoutLevel(
  from: {
    readonly state: ArtifactIndexState;
    readonly view: ArtifactIndexTreeView;
  },
  place: LevelPlace,
): TreeLevel {
  const { state, view } = from;
  const { key, depth, rowCount, path } = place;
  const canonicalKey = canonicalIndexLevelKey(key);
  const held = indexLevelOf(state, canonicalKey);
  const drawn = held === null ? null : drawnIndexLevel(held);
  const size = drawn?.total ?? rowCount;
  const anchors: TreeAnchor[] = [];
  let spliced = 0;
  for (const { offset, at } of drawn?.loadedRows() ?? []) {
    if (offset >= size) break;
    const opened = openedBy(at.row, key.position);
    if (!view.expanded.has(opened.key) || path.has(opened.key)) continue;
    const child = layoutLevel(from, {
      key: levelKeyAt(opened.position, view),
      depth: depth + 1,
      rowCount: at.row.childCount,
      path: at.row.row === "artifact" ? new Set([...path, opened.key]) : path,
    });
    if (child.flatSize === 0) continue;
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
  into: Map<string, { readonly level: TreeLevel; readonly start: number }>,
): void {
  into.set(level.canonicalKey, { level, start });
  for (const anchor of level.anchors) {
    indexLevels(anchor.child, start + anchor.flatOffset + 1, into);
  }
}

/** Lay out a reader's tree from the store, starting at the task root. */
export function layoutArtifactIndexTree(
  state: ArtifactIndexState,
  view: ArtifactIndexTreeView,
): ArtifactIndexTreeLayout {
  const rootKey = levelKeyAt({ kind: "root" }, view);
  const root = layoutLevel(
    { state, view },
    { key: rootKey, depth: 0, rowCount: 0, path: new Set() },
  );
  const levels = new Map<
    string,
    { readonly level: TreeLevel; readonly start: number }
  >();
  indexLevels(root, 0, levels);
  return { root, rootTotal: root.drawn?.total ?? null, levels };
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
