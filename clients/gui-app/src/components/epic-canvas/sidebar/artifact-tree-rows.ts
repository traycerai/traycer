/**
 * The artifact panel's tree as one ordered list of rows, which the panel
 * windows: only the rows in and near the viewport are mounted.
 *
 * Two things are decided here and nowhere else:
 *
 * - Which rows exist. A row exists for every root, and for every child of an
 *   expanded row, in the panel's sort and filter. Nothing below a collapsed
 *   row is turned into rows.
 * - Folder rows. A root artifact whose own path runs through plain folders
 *   (`relativePath` `scratch/notes/a.txt` on an entry with no parent) is drawn
 *   under one row per folder (`scratch`, then `notes`) instead of at the top
 *   level. Folder rows are presentation only: they are not in the store, have
 *   no artifact id, and every other reader of the tree (the phone's switcher,
 *   mention pickers, ancestor lookups, reparenting) keeps seeing the artifact
 *   as a root. An artifact with a parent keeps its place under that parent,
 *   whatever its path.
 */
import { useMemo, useState } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  SORT_DIRECTION,
  SORT_FIELD,
  type NodeComparator,
  type SortDirection,
  type SortField,
} from "@/lib/epic-sort";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  TreeNode,
} from "@/stores/epics/open-epic/types";
import { filterPanelChildIds } from "./epic-sidebar-filter";

type PanelTreeFilter = (type: string | null | undefined) => boolean;

/**
 * Folder rows share the expansion store with artifact rows. Artifact ids are
 * uuid-shaped and never contain `:`, so this prefix cannot name an artifact.
 */
const FOLDER_KEY_PREFIX = "artifact-folder:";
const PENDING_KEY_PREFIX = "artifact-pending:";

function artifactFolderKey(path: string): string {
  return `${FOLDER_KEY_PREFIX}${path}`;
}

export function artifactPendingRowKey(id: string): string {
  return `${PENDING_KEY_PREFIX}${id}`;
}

export function isArtifactPendingRowKey(key: string): boolean {
  return key.startsWith(PENDING_KEY_PREFIX);
}

/**
 * The plain folders above a root artifact, as a `/`-joined path, or `null`
 * for an artifact that sits at the top level or under another artifact.
 * `relativePath` is relative to the parent artifact's folder, or to the
 * tree root when there is no parent, so only a parentless entry's path names
 * folders at the top of the tree.
 */
function rootArtifactFolderPath(artifact: ArtifactProjection): string | null {
  if (artifact.parentId !== null || artifact.relativePath === undefined) {
    return null;
  }
  const segments = artifact.relativePath
    .split("/")
    .filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;
  return segments.slice(0, -1).join("/");
}

const NO_FOLDER_PATHS: Readonly<Record<string, string>> = Object.freeze({});
const NO_CHILD_IDS: readonly string[] = Object.freeze([]);

/**
 * The projector keeps an unchanged record's object across writes, so a
 * record's path is parsed once, not on every write to the task.
 */
const folderPathByRecord = new WeakMap<ArtifactProjection, string | null>();

function recordFolderPath(artifact: ArtifactProjection): string | null {
  const cached = folderPathByRecord.get(artifact);
  if (cached !== undefined) return cached;
  const path = rootArtifactFolderPath(artifact);
  folderPathByRecord.set(artifact, path);
  return path;
}

interface FolderPathsAnswer {
  readonly artifacts: ArtifactsSlice;
  readonly paths: Readonly<Record<string, string>>;
}

/**
 * The latest answer per artifact id list. The projector keeps the list while
 * no artifact is added or removed.
 */
const folderPathsByIdList = new WeakMap<readonly string[], FolderPathsAnswer>();

/**
 * Whether `next` gives every root the folder `previous` did. Same id list, so
 * only the records the write replaced are checked.
 */
function sameFolderPaths(
  previous: FolderPathsAnswer,
  next: ArtifactsSlice,
): boolean {
  for (const id of next.allIds) {
    if (!Object.hasOwn(next.byId, id)) continue;
    const record = next.byId[id];
    if (
      Object.hasOwn(previous.artifacts.byId, id) &&
      previous.artifacts.byId[id] === record
    ) {
      continue;
    }
    const before = Object.hasOwn(previous.paths, id)
      ? previous.paths[id]
      : null;
    if (recordFolderPath(record) !== before) return false;
  }
  return true;
}

/**
 * Root artifact id to the folder path it is grouped under, for every root
 * artifact that has one. A write that moves no root into or out of a folder
 * (a body edit, a status, a timestamp) hands back the previous map, so the
 * panel's grouping does not move.
 */
function rootArtifactFolderPaths(
  artifacts: ArtifactsSlice,
): Readonly<Record<string, string>> {
  const previous = folderPathsByIdList.get(artifacts.allIds);
  if (previous !== undefined) {
    if (previous.artifacts === artifacts) return previous.paths;
    if (sameFolderPaths(previous, artifacts)) {
      folderPathsByIdList.set(artifacts.allIds, {
        artifacts,
        paths: previous.paths,
      });
      return previous.paths;
    }
  }
  let paths: Record<string, string> | null = null;
  for (const id of artifacts.allIds) {
    if (!Object.hasOwn(artifacts.byId, id)) continue;
    const path = recordFolderPath(artifacts.byId[id]);
    if (path === null) continue;
    paths ??= {};
    paths[id] = path;
  }
  const result = paths ?? NO_FOLDER_PATHS;
  folderPathsByIdList.set(artifacts.allIds, { artifacts, paths: result });
  return result;
}

/** Root artifact id to the plain-folder path it is drawn under. */
export function useRootArtifactFolderPaths(): Readonly<Record<string, string>> {
  return useEpicStore((state: OpenEpicState) =>
    rootArtifactFolderPaths(state.artifacts),
  );
}

/**
 * The keys of the folder rows above `nodeId`, outermost first: the folders
 * that must open to show it, as its ancestor artifacts must.
 */
export function useArtifactFolderKeysOf(
  nodeId: string | null,
): readonly string[] {
  const path = useEpicStore((state: OpenEpicState) =>
    nodeId === null
      ? null
      : artifactNodeFolderPath(nodeId, state.tree.nodeById, state.artifacts),
  );
  return useMemo(() => artifactFolderKeysForPath(path), [path]);
}

/**
 * The folder path a node is drawn under: its root's, or `null`. Reads the one
 * root's record, so a reader with the panel hidden pays a walk up the node's
 * ancestors per write, not a pass over every artifact.
 */
function artifactNodeFolderPath(
  nodeId: string,
  nodeById: Readonly<Record<string, TreeNode>>,
  artifacts: ArtifactsSlice,
): string | null {
  const visited = new Set<string>();
  let current = nodeId;
  while (Object.hasOwn(nodeById, current) && !visited.has(current)) {
    visited.add(current);
    const parentId = nodeById[current].parentId;
    if (parentId === null) break;
    current = parentId;
  }
  return Object.hasOwn(artifacts.byId, current)
    ? recordFolderPath(artifacts.byId[current])
    : null;
}

/** The keys of the folder at `path` and every folder above it. */
function artifactFolderKeysForPath(path: string | null): readonly string[] {
  if (path === null) return [];
  const segments = path.split("/");
  return segments.map((_segment, index) =>
    artifactFolderKey(segments.slice(0, index + 1).join("/")),
  );
}

/**
 * The key of every folder the task's root artifacts sit in, whatever a
 * filter keeps.
 */
export function artifactFolderKeysIn(
  artifacts: ArtifactsSlice,
): readonly string[] {
  const keys = new Set<string>();
  for (const path of Object.values(rootArtifactFolderPaths(artifacts))) {
    for (const key of artifactFolderKeysForPath(path)) keys.add(key);
  }
  return [...keys];
}

interface FolderGroup {
  readonly key: string;
  readonly path: string;
  readonly name: string;
  /** Sub-folders, in no particular order: a level sorts its folders. */
  readonly folders: FolderGroup[];
  /** Every record in this folder or below it, in no particular order. */
  readonly memberIds: string[];
}

/**
 * Which folders the panel's roots sit in. It says nothing of their order,
 * which the rows take from the roots themselves, so a write that only
 * reorders roots keeps it.
 */
interface ArtifactRootGrouping {
  /** The folder a root sits directly in, for each root that has one. */
  readonly folderPaths: Readonly<Record<string, string>>;
  readonly folders: readonly FolderGroup[];
  /** The key of every folder row the grouping draws. */
  readonly folderKeys: readonly string[];
}

const NO_GROUPING: ArtifactRootGrouping = Object.freeze({
  folderPaths: NO_FOLDER_PATHS,
  folders: [],
  folderKeys: [],
});

/**
 * Sort the panel's roots into folders. Takes the roots the panel shows (its
 * kinds, its filter), so a folder holds only what the filter keeps and a
 * folder holding nothing visible does not exist.
 */
export function groupArtifactRootsByFolder(
  rootIds: readonly string[],
  rootFolderPaths: Readonly<Record<string, string>>,
): ArtifactRootGrouping {
  if (rootFolderPaths === NO_FOLDER_PATHS) return NO_GROUPING;
  const topFolders: FolderGroup[] = [];
  const byPath = new Map<string, FolderGroup>();
  const ensureFolder = (path: string): FolderGroup => {
    const existing = byPath.get(path);
    if (existing !== undefined) return existing;
    const slash = path.lastIndexOf("/");
    const folder: FolderGroup = {
      key: artifactFolderKey(path),
      path,
      name: slash < 0 ? path : path.slice(slash + 1),
      folders: [],
      memberIds: [],
    };
    byPath.set(path, folder);
    if (slash < 0) topFolders.push(folder);
    else ensureFolder(path.slice(0, slash)).folders.push(folder);
    return folder;
  };
  for (const id of rootIds) {
    if (!Object.hasOwn(rootFolderPaths, id)) continue;
    const path = rootFolderPaths[id];
    ensureFolder(path);
    for (let at: string | null = path; at !== null;) {
      byPath.get(at)?.memberIds.push(id);
      const slash = at.lastIndexOf("/");
      at = slash < 0 ? null : at.slice(0, slash);
    }
  }
  if (byPath.size === 0) return NO_GROUPING;
  return {
    folderPaths: rootFolderPaths,
    folders: topFolders,
    folderKeys: [...byPath.values()].map((folder) => folder.key),
  };
}

/**
 * The grouping for `rootIds`, held while the same roots sit in the same
 * folders. The projector orders roots by recency, so a write inside a folder
 * can reorder them without moving anything drawn; the held grouping keeps
 * each folder's member list, and every answer keyed on one, unchanged.
 */
export function useArtifactRootGrouping(
  rootIds: readonly string[],
  rootFolderPaths: Readonly<Record<string, string>>,
): ArtifactRootGrouping {
  const [held, setHeld] = useState(() => ({
    rootIds,
    rootFolderPaths,
    grouping: groupArtifactRootsByFolder(rootIds, rootFolderPaths),
  }));
  if (held.rootIds === rootIds && held.rootFolderPaths === rootFolderPaths) {
    return held.grouping;
  }
  const grouping =
    held.rootFolderPaths === rootFolderPaths &&
    sameMembers(held.rootIds, rootIds)
      ? held.grouping
      : groupArtifactRootsByFolder(rootIds, rootFolderPaths);
  setHeld({ rootIds, rootFolderPaths, grouping });
  return grouping;
}

/** The top level's key in a map of levels; a folder's path is never empty. */
const TOP_LEVEL = "";

/**
 * The panel's roots by the level they are drawn directly in (the top level,
 * or a folder's path), each in the panel's root order.
 */
function rootsByLevel(
  rootIds: readonly string[],
  grouping: ArtifactRootGrouping,
): ReadonlyMap<string, readonly string[]> {
  if (grouping.folders.length === 0) return new Map([[TOP_LEVEL, rootIds]]);
  const levels = new Map<string, string[]>([[TOP_LEVEL, []]]);
  for (const id of rootIds) {
    const level = Object.hasOwn(grouping.folderPaths, id)
      ? grouping.folderPaths[id]
      : TOP_LEVEL;
    const ids = levels.get(level);
    if (ids === undefined) levels.set(level, [id]);
    else ids.push(id);
  }
  return levels;
}

/**
 * The gap between rows: a row sits `0.125rem` below an earlier row of its own
 * group (a create in flight counts), and flush under its parent when it is
 * the group's first.
 */
interface TreeRowGap {
  readonly gapAbove: boolean;
}

interface TreeRowPlace extends TreeRowGap {
  readonly key: string;
  readonly depth: number;
  /** 1-based position among its siblings. */
  readonly posInSet: number;
  readonly setSize: number;
}

interface ArtifactNodeTreeRow extends TreeRowPlace {
  readonly kind: "artifact";
  readonly nodeId: string;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  /** The child being created under this row, drawn right below it. */
  readonly pendingChildName: string | null;
}

interface ArtifactFolderTreeRow extends TreeRowPlace {
  readonly kind: "folder";
  readonly path: string;
  readonly name: string;
  readonly expanded: boolean;
  /** Every artifact in the folder or below it that the panel shows. */
  readonly memberIds: readonly string[];
}

interface ArtifactPendingTreeRow extends TreeRowGap {
  readonly kind: "pending";
  readonly key: string;
  readonly depth: number;
  readonly name: string;
}

export type ArtifactTreeRow =
  | ArtifactNodeTreeRow
  | ArtifactFolderTreeRow
  | ArtifactPendingTreeRow;

export interface ArtifactPendingRootRow {
  readonly key: string;
  readonly name: string;
}

export interface ArtifactTreeRowsInput {
  /** Root creates still in flight, drawn first. */
  readonly pendingRoots: ReadonlyArray<ArtifactPendingRootRow>;
  /** The panel's roots, in its order. */
  readonly rootIds: readonly string[];
  readonly grouping: ArtifactRootGrouping;
  readonly nodeById: Readonly<Record<string, TreeNode>>;
  readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
  readonly expandedIds: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  /** The panel's sort, `null` for the default one; `sortField` is its key. */
  readonly comparator: NodeComparator | null;
  readonly sortField: SortField;
  /** The folders' name order: the sort's direction under a name sort. */
  readonly folderDirection: SortDirection;
  readonly treeFilter: PanelTreeFilter;
  readonly pendingChildNames: ReadonlyMap<string, string>;
}

/** A tree node as the flattening found it, `undefined` when absent. */
type ReadNode = (id: string) => TreeNode | undefined;

/** An artifact's id, or a folder. */
type LevelEntry = string | FolderGroup;

/**
 * One level's entries in order: its folders first, by name, then its records
 * in the panel's order (the projector's order is the default sort's). A
 * folder's place reads nothing inside it, so activity in a folder never
 * re-sorts the level above it.
 */
function levelEntries(
  recordIds: readonly string[],
  folders: readonly FolderGroup[],
  folderDirection: SortDirection,
): readonly LevelEntry[] {
  if (folders.length === 0) return recordIds;
  const sign = folderDirection === SORT_DIRECTION.Asc ? 1 : -1;
  const sortedFolders = folders.toSorted((a, b) => {
    const byName = sign * a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    // Names that collate equal break by key, in either direction, so their
    // order never comes from which folder saw activity first.
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });
  return [...sortedFolders, ...recordIds];
}

/** The first child the panel shows, or `null`; reads up to that child. */
function firstShownChild(
  childIds: readonly string[],
  read: ReadNode,
  input: ArtifactTreeRowsInput,
): string | null {
  const shown = childIds.find((childId) => {
    const child = read(childId);
    return (
      child !== undefined &&
      input.treeFilter(child.type) &&
      (input.visibleIds === null || input.visibleIds.has(childId))
    );
  });
  return shown ?? null;
}

/** The panel's rows, and what they were derived from beside the inputs. */
interface FlatArtifactTree {
  readonly rows: readonly ArtifactTreeRow[];
  /** Every tree node the rows were derived from. */
  readonly readNodeIds: ReadonlySet<string>;
  /** Each open artifact row's children as drawn, by the row's id. */
  readonly openChildIds: ReadonlyMap<string, readonly string[]>;
  /**
   * Each closed artifact row's first shown child, the one its "has children"
   * answer rests on, or `null` when it has none.
   */
  readonly closedFirstChild: ReadonlyMap<string, string | null>;
  /** The child lists whose order a custom sort decided, as drawn. */
  readonly sortedLevels: ReadonlyArray<readonly string[]>;
  /** The roots drawn directly in each level walked, by level, as drawn. */
  readonly rootLevels: ReadonlyMap<string, readonly string[]>;
}

function nodeOf(
  nodeById: Readonly<Record<string, TreeNode>>,
  id: string,
): TreeNode | undefined {
  return Object.hasOwn(nodeById, id) ? nodeById[id] : undefined;
}

function childIdsOf(
  childrenByParent: Readonly<Record<string, readonly string[]>>,
  parentId: string,
): readonly string[] | undefined {
  return Object.hasOwn(childrenByParent, parentId)
    ? childrenByParent[parentId]
    : undefined;
}

/** The panel's rows, top to bottom. */
export function flattenArtifactTree(
  input: ArtifactTreeRowsInput,
): FlatArtifactTree {
  const readNodeIds = new Set<string>();
  const openChildIds = new Map<string, readonly string[]>();
  const closedFirstChild = new Map<string, string | null>();
  const read: ReadNode = (id) => {
    readNodeIds.add(id);
    return nodeOf(input.nodeById, id);
  };
  const sortedLevels: Array<readonly string[]> = [];
  const rootsIn = rootsByLevel(input.rootIds, input.grouping);
  const rootLevels = new Map<string, readonly string[]>();
  const level = (
    levelKey: string,
    folders: readonly FolderGroup[],
  ): readonly LevelEntry[] => {
    const recordIds = rootsIn.get(levelKey) ?? NO_CHILD_IDS;
    rootLevels.set(levelKey, recordIds);
    return levelEntries(recordIds, folders, input.folderDirection);
  };
  const rows: ArtifactTreeRow[] = input.pendingRoots.map(
    (pending, index): ArtifactPendingTreeRow => ({
      kind: "pending",
      key: pending.key,
      depth: 0,
      name: pending.name,
      gapAbove: index > 0,
    }),
  );
  // An open row's children as drawn, or `null` for a closed row, whose first
  // shown child alone decides its "has children".
  const shownChildrenOf = (
    nodeId: string,
    open: boolean,
  ): readonly string[] | null => {
    const childIds = childIdsOf(input.childrenByParent, nodeId) ?? NO_CHILD_IDS;
    if (!open) {
      closedFirstChild.set(nodeId, firstShownChild(childIds, read, input));
      return null;
    }
    // The filter reads every child's kind, and the sort its key.
    for (const childId of childIds) read(childId);
    const shown = filterPanelChildIds(childIds, input.nodeById, {
      treeFilter: input.treeFilter,
      visibleIds: input.visibleIds,
      comparator: input.comparator,
      clock: null,
    });
    openChildIds.set(nodeId, shown);
    if (input.comparator !== null && shown.length > 1) sortedLevels.push(shown);
    return shown;
  };
  // A malformed tree can hold a parent cycle; each node is drawn once.
  const emitted = new Set<string>();
  const walk = (
    entries: readonly LevelEntry[],
    depth: number,
    afterPending: boolean,
  ): void => {
    entries.forEach((entry, index) => {
      const place = {
        depth,
        posInSet: index + 1,
        setSize: entries.length,
        gapAbove: index > 0 || afterPending,
      };
      if (typeof entry !== "string") {
        const expanded = input.expandedIds.has(entry.key);
        rows.push({
          kind: "folder",
          key: entry.key,
          path: entry.path,
          name: entry.name,
          expanded,
          memberIds: entry.memberIds,
          ...place,
        });
        if (expanded) {
          walk(level(entry.path, entry.folders), depth + 1, false);
        }
        return;
      }
      const nodeId = entry;
      if (emitted.has(nodeId) || read(nodeId) === undefined) return;
      emitted.add(nodeId);
      const expanded = input.expandedIds.has(nodeId);
      const pendingChildName = input.pendingChildNames.get(nodeId) ?? null;
      // A child being created is shown with its siblings even under a
      // collapsed row, as the nested tree did.
      const shownChildIds = shownChildrenOf(
        nodeId,
        expanded || pendingChildName !== null,
      );
      rows.push({
        kind: "artifact",
        key: nodeId,
        nodeId,
        hasChildren:
          shownChildIds === null
            ? closedFirstChild.get(nodeId) !== null
            : shownChildIds.length > 0,
        expanded,
        pendingChildName,
        ...place,
      });
      if (pendingChildName !== null) {
        rows.push({
          kind: "pending",
          key: artifactPendingRowKey(`child:${nodeId}`),
          depth: depth + 1,
          name: pendingChildName,
          gapAbove: false,
        });
      }
      if (shownChildIds !== null && shownChildIds.length > 0) {
        walk(shownChildIds, depth + 1, pendingChildName !== null);
      }
    });
  };
  walk(
    level(TOP_LEVEL, input.grouping.folders),
    0,
    input.pendingRoots.length > 0,
  );
  return {
    rows,
    readNodeIds,
    openChildIds,
    closedFirstChild,
    sortedLevels,
    rootLevels,
  };
}

function sortKey(node: TreeNode, sortField: SortField): number | string {
  switch (sortField) {
    case SORT_FIELD.Updated:
      return node.updatedAt;
    case SORT_FIELD.Created:
      return node.createdAt;
    case SORT_FIELD.Name:
      return node.title;
  }
}

/**
 * Whether a child list is still in the sort's order. The sort is total (ties
 * break by id), so a list still in order is the one a new walk would draw.
 */
function stillInSortOrder(
  ids: readonly string[],
  nodeById: Readonly<Record<string, TreeNode>>,
  comparator: NodeComparator,
): boolean {
  let previous: TreeNode | undefined;
  for (const id of ids) {
    const node = nodeOf(nodeById, id);
    if (node === undefined) return false;
    if (previous !== undefined && comparator(previous, node) > 0) return false;
    previous = node;
  }
  return true;
}

/** The input the rows were last derived for, and what they were. */
interface HeldArtifactTreeRows {
  readonly input: ArtifactTreeRowsInput;
  readonly flat: FlatArtifactTree;
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const members = new Set(a);
  return b.every((id) => members.has(id));
}

/**
 * Whether reordered roots still draw the same rows. The grouping is the same,
 * so the same roots sit in the same folders; only the levels the rows walked
 * (the top one, and each open folder) must keep their order. A closed folder's
 * roots may reorder freely.
 */
function rootLevelsHold(
  drawn: ReadonlyMap<string, readonly string[]>,
  input: ArtifactTreeRowsInput,
): boolean {
  const now = rootsByLevel(input.rootIds, input.grouping);
  for (const [levelKey, ids] of drawn) {
    if (!sameIds(ids, now.get(levelKey) ?? NO_CHILD_IDS)) return false;
  }
  return true;
}

/**
 * Whether every child list the rows read still draws them, in a new table.
 * The projector keeps an unchanged list's identity, and it orders a list by
 * recency, so a stamp can hand a list back reordered. An open row's list may
 * come back with the same children: under a custom sort its drawn order is
 * the sort's (its keys are checked with the sorted levels), and under the
 * default one it must filter to the same sequence. A closed row's list may
 * come back with any children that keep its first shown child, or, when it
 * had none, the same children. Any other change is drawn again, because a
 * child the walk never read could not be checked later.
 */
function childListsHold(
  previous: HeldArtifactTreeRows,
  input: ArtifactTreeRowsInput,
): boolean {
  const before = previous.input.childrenByParent;
  for (const [parentId, drawn] of previous.flat.openChildIds) {
    const was = childIdsOf(before, parentId) ?? NO_CHILD_IDS;
    const now = childIdsOf(input.childrenByParent, parentId) ?? NO_CHILD_IDS;
    if (was === now) continue;
    if (!sameMembers(was, now)) return false;
    if (
      input.comparator === null &&
      !sameIds(
        drawn,
        filterPanelChildIds(now, input.nodeById, {
          treeFilter: input.treeFilter,
          visibleIds: input.visibleIds,
          comparator: null,
          clock: null,
        }),
      )
    ) {
      return false;
    }
  }
  for (const [parentId, firstChild] of previous.flat.closedFirstChild) {
    const was = childIdsOf(before, parentId) ?? NO_CHILD_IDS;
    const now = childIdsOf(input.childrenByParent, parentId) ?? NO_CHILD_IDS;
    if (was === now) continue;
    if (
      firstChild === null ? !sameMembers(was, now) : !now.includes(firstChild)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Whether `previous` still draws `input`'s rows. The rows were last confirmed
 * against `previous.input`'s tree; they stand while every other input is the
 * same, every child list they read still draws them (`childListsHold`), and
 * no node they read appeared, went, changed kind or moved in a custom sort. A
 * write that only stamps a node (a body write moves `updatedAt`) re-checks the
 * custom-sorted lists' order, which is linear, instead of walking and sorting
 * the tree again; a write the rows never read (a hidden branch reordering)
 * checks nothing more.
 */
function flatArtifactTreeHolds(
  previous: HeldArtifactTreeRows,
  input: ArtifactTreeRowsInput,
): boolean {
  const before = previous.input;
  return (
    sameSettledInputs(before, input) &&
    (before.rootIds === input.rootIds ||
      rootLevelsHold(previous.flat.rootLevels, input)) &&
    (before.childrenByParent === input.childrenByParent ||
      childListsHold(previous, input)) &&
    (before.nodeById === input.nodeById || readNodesHold(previous, input))
  );
}

/** Whether every input the rows take whole is the same. */
function sameSettledInputs(
  before: ArtifactTreeRowsInput,
  input: ArtifactTreeRowsInput,
): boolean {
  return (
    before.pendingRoots === input.pendingRoots &&
    before.grouping === input.grouping &&
    before.expandedIds === input.expandedIds &&
    before.visibleIds === input.visibleIds &&
    before.comparator === input.comparator &&
    before.sortField === input.sortField &&
    before.folderDirection === input.folderDirection &&
    before.treeFilter === input.treeFilter &&
    before.pendingChildNames === input.pendingChildNames
  );
}

/**
 * Whether no node the rows read appeared, went, changed kind or moved in a
 * custom sort.
 */
function readNodesHold(
  previous: HeldArtifactTreeRows,
  input: ArtifactTreeRowsInput,
): boolean {
  const before = previous.input.nodeById;
  let sortKeyMoved = false;
  for (const id of previous.flat.readNodeIds) {
    const was = nodeOf(before, id);
    const now = nodeOf(input.nodeById, id);
    if (now === was) continue;
    if (now === undefined || was === undefined || now.type !== was.type) {
      return false;
    }
    if (sortKey(now, input.sortField) !== sortKey(was, input.sortField)) {
      sortKeyMoved = true;
    }
  }
  const { comparator } = input;
  return (
    !sortKeyMoved ||
    comparator === null ||
    previous.flat.sortedLevels.every((ids) =>
      stillInSortOrder(ids, input.nodeById, comparator),
    )
  );
}

/**
 * The panel's rows for `input`, walked again only when they could differ.
 *
 * The projector re-mints the tree slice on every body write without moving
 * any row. The rows as last drawn stand while `flatArtifactTreeHolds` says
 * so; a walk that draws the same rows hands back the previous array too, so
 * a write re-renders only the row whose own subscriptions answer differently.
 * Rows that stand take the new input as the one they were confirmed against,
 * so the next write is compared with this one.
 */
export function useArtifactTreeRows(
  input: ArtifactTreeRowsInput,
): readonly ArtifactTreeRow[] {
  const [held, setHeld] = useState((): HeldArtifactTreeRows => ({
    input,
    flat: flattenArtifactTree(input),
  }));
  if (held.input === input) return held.flat.rows;
  if (flatArtifactTreeHolds(held, input)) {
    setHeld({ input, flat: held.flat });
    return held.flat.rows;
  }
  const flat = flattenArtifactTree(input);
  const rows = sameArtifactTreeRows(held.flat.rows, flat.rows)
    ? held.flat.rows
    : flat.rows;
  setHeld({ input, flat: { ...flat, rows } });
  return rows;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function samePlace(a: TreeRowPlace, b: TreeRowPlace): boolean {
  return (
    a.key === b.key &&
    a.depth === b.depth &&
    a.posInSet === b.posInSet &&
    a.setSize === b.setSize &&
    a.gapAbove === b.gapAbove
  );
}

function sameRow(a: ArtifactTreeRow, b: ArtifactTreeRow): boolean {
  switch (a.kind) {
    case "pending":
      return (
        b.kind === "pending" &&
        a.key === b.key &&
        a.depth === b.depth &&
        a.gapAbove === b.gapAbove &&
        a.name === b.name
      );
    case "artifact":
      return (
        b.kind === "artifact" &&
        samePlace(a, b) &&
        a.hasChildren === b.hasChildren &&
        a.expanded === b.expanded &&
        a.pendingChildName === b.pendingChildName
      );
    case "folder":
      return (
        b.kind === "folder" &&
        samePlace(a, b) &&
        a.expanded === b.expanded &&
        a.name === b.name &&
        sameIds(a.memberIds, b.memberIds)
      );
  }
}

/** Whether two row lists would draw the same rows in the same places. */
function sameArtifactTreeRows(
  a: readonly ArtifactTreeRow[],
  b: readonly ArtifactTreeRow[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (!sameRow(a[index], b[index])) return false;
  }
  return true;
}
