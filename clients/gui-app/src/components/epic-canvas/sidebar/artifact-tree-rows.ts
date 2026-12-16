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
import { useMemo } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  DEFAULT_SORT_MODE,
  makeNodeComparator,
  type NodeComparator,
  type SortableNode,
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
    artifactNodeFolderPath(
      nodeId,
      state.tree.nodeById,
      rootArtifactFolderPaths(state.artifacts),
    ),
  );
  return useMemo(() => artifactFolderKeysForPath(path), [path]);
}

/** The folder path a node is drawn under: its root's, or `null`. */
function artifactNodeFolderPath(
  nodeId: string | null,
  nodeById: Readonly<Record<string, TreeNode>>,
  rootFolderPaths: Readonly<Record<string, string>>,
): string | null {
  if (nodeId === null) return null;
  const visited = new Set<string>();
  let current = nodeId;
  while (Object.hasOwn(nodeById, current) && !visited.has(current)) {
    visited.add(current);
    const parentId = nodeById[current].parentId;
    if (parentId === null) break;
    current = parentId;
  }
  return Object.hasOwn(rootFolderPaths, current)
    ? rootFolderPaths[current]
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

interface FolderGroup {
  readonly key: string;
  readonly path: string;
  readonly name: string;
  /** Records directly in this folder, in the panel's root order. */
  readonly recordIds: string[];
  /** Sub-folders, in the order their first record appeared. */
  readonly folders: FolderGroup[];
  /** Every record in this folder or below it. */
  readonly memberIds: string[];
}

interface ArtifactRootGrouping {
  /** Roots outside any folder, in the panel's root order. */
  readonly looseRootIds: readonly string[];
  readonly folders: readonly FolderGroup[];
  /** The key of every folder row the grouping draws. */
  readonly folderKeys: readonly string[];
}

/**
 * Sort the panel's roots into folders. Takes the roots the panel shows (its
 * kinds, its filter, its sort), so a folder holds only what the filter keeps
 * and a folder holding nothing visible does not exist.
 */
export function groupArtifactRootsByFolder(
  rootIds: readonly string[],
  rootFolderPaths: Readonly<Record<string, string>>,
): ArtifactRootGrouping {
  if (rootFolderPaths === NO_FOLDER_PATHS) {
    return { looseRootIds: rootIds, folders: [], folderKeys: [] };
  }
  const looseRootIds: string[] = [];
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
      recordIds: [],
      folders: [],
      memberIds: [],
    };
    byPath.set(path, folder);
    if (slash < 0) topFolders.push(folder);
    else ensureFolder(path.slice(0, slash)).folders.push(folder);
    return folder;
  };
  for (const id of rootIds) {
    const path = Object.hasOwn(rootFolderPaths, id)
      ? rootFolderPaths[id]
      : null;
    if (path === null) {
      looseRootIds.push(id);
      continue;
    }
    const folder = ensureFolder(path);
    folder.recordIds.push(id);
    for (let at: string | null = path; at !== null;) {
      byPath.get(at)?.memberIds.push(id);
      const slash = at.lastIndexOf("/");
      at = slash < 0 ? null : at.slice(0, slash);
    }
  }
  if (byPath.size === 0) {
    return { looseRootIds: rootIds, folders: [], folderKeys: [] };
  }
  return {
    looseRootIds,
    folders: topFolders,
    folderKeys: [...byPath.values()].map((folder) => folder.key),
  };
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

interface ArtifactTreeRowsInput {
  /** Root creates still in flight, drawn first. */
  readonly pendingRoots: ReadonlyArray<ArtifactPendingRootRow>;
  readonly grouping: ArtifactRootGrouping;
  readonly nodeById: Readonly<Record<string, TreeNode>>;
  readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
  readonly expandedIds: ReadonlySet<string>;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly comparator: NodeComparator | null;
  readonly treeFilter: PanelTreeFilter;
  readonly pendingChildNames: ReadonlyMap<string, string>;
}

type LevelEntry =
  | { readonly kind: "artifact"; readonly id: string }
  | { readonly kind: "folder"; readonly folder: FolderGroup };

const DEFAULT_COMPARATOR = makeNodeComparator(DEFAULT_SORT_MODE);

/**
 * A folder sorts as a node whose name is its own, whose last update is its
 * newest member's and whose creation is its oldest member's, so the panel's
 * sort places it among artifacts the way the person would expect.
 */
function folderSortNode(
  folder: FolderGroup,
  nodeById: Readonly<Record<string, TreeNode>>,
): SortableNode {
  let createdAt = Number.POSITIVE_INFINITY;
  let updatedAt = Number.NEGATIVE_INFINITY;
  for (const id of folder.memberIds) {
    if (!Object.hasOwn(nodeById, id)) continue;
    const node = nodeById[id];
    if (node.createdAt < createdAt) createdAt = node.createdAt;
    if (node.updatedAt > updatedAt) updatedAt = node.updatedAt;
  }
  return {
    id: folder.key,
    title: folder.name,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

/**
 * One level's entries in order. The records arrive already sorted by the
 * panel (the projector's order is the default sort's), so only the folders
 * are sorted, and then merged in.
 */
function levelEntries(
  recordIds: readonly string[],
  folders: readonly FolderGroup[],
  nodeById: Readonly<Record<string, TreeNode>>,
  comparator: NodeComparator | null,
): readonly LevelEntry[] {
  const records = recordIds.map((id): LevelEntry => ({ kind: "artifact", id }));
  if (folders.length === 0) return records;
  const compare = comparator ?? DEFAULT_COMPARATOR;
  const sortedFolders = folders
    .map((folder) => ({ folder, node: folderSortNode(folder, nodeById) }))
    .sort((a, b) => compare(a.node, b.node));
  const merged: LevelEntry[] = [];
  let recordIndex = 0;
  for (const { folder, node } of sortedFolders) {
    while (
      recordIndex < recordIds.length &&
      Object.hasOwn(nodeById, recordIds[recordIndex]) &&
      compare(nodeById[recordIds[recordIndex]], node) <= 0
    ) {
      merged.push(records[recordIndex]);
      recordIndex += 1;
    }
    merged.push({ kind: "folder", folder });
  }
  for (; recordIndex < records.length; recordIndex += 1) {
    merged.push(records[recordIndex]);
  }
  return merged;
}

function hasShownChild(
  childIds: readonly string[],
  input: ArtifactTreeRowsInput,
): boolean {
  return childIds.some(
    (childId) =>
      Object.hasOwn(input.nodeById, childId) &&
      input.treeFilter(input.nodeById[childId].type) &&
      (input.visibleIds === null || input.visibleIds.has(childId)),
  );
}

/** The panel's rows, top to bottom. */
export function flattenArtifactTree(
  input: ArtifactTreeRowsInput,
): readonly ArtifactTreeRow[] {
  const rows: ArtifactTreeRow[] = input.pendingRoots.map(
    (pending, index): ArtifactPendingTreeRow => ({
      kind: "pending",
      key: pending.key,
      depth: 0,
      name: pending.name,
      gapAbove: index > 0,
    }),
  );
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
      if (entry.kind === "folder") {
        const { folder } = entry;
        const expanded = input.expandedIds.has(folder.key);
        rows.push({
          kind: "folder",
          key: folder.key,
          path: folder.path,
          name: folder.name,
          expanded,
          memberIds: folder.memberIds,
          ...place,
        });
        if (expanded) {
          walk(
            levelEntries(
              folder.recordIds,
              folder.folders,
              input.nodeById,
              input.comparator,
            ),
            depth + 1,
            false,
          );
        }
        return;
      }
      const nodeId = entry.id;
      if (emitted.has(nodeId) || !Object.hasOwn(input.nodeById, nodeId)) {
        return;
      }
      emitted.add(nodeId);
      const childIds = Object.hasOwn(input.childrenByParent, nodeId)
        ? input.childrenByParent[nodeId]
        : [];
      const expanded = input.expandedIds.has(nodeId);
      const pendingChildName = input.pendingChildNames.get(nodeId) ?? null;
      // A child being created is shown with its siblings even under a
      // collapsed row, as the nested tree did.
      const open = expanded || pendingChildName !== null;
      const shownChildIds = open
        ? filterPanelChildIds(childIds, input.nodeById, {
            treeFilter: input.treeFilter,
            visibleIds: input.visibleIds,
            comparator: input.comparator,
            clock: null,
          })
        : null;
      rows.push({
        kind: "artifact",
        key: nodeId,
        nodeId,
        hasChildren:
          shownChildIds === null
            ? hasShownChild(childIds, input)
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
        walk(
          shownChildIds.map((id): LevelEntry => ({ kind: "artifact", id })),
          depth + 1,
          pendingChildName !== null,
        );
      }
    });
  };
  walk(
    levelEntries(
      input.grouping.looseRootIds,
      input.grouping.folders,
      input.nodeById,
      input.comparator,
    ),
    0,
    input.pendingRoots.length > 0,
  );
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
export function sameArtifactTreeRows(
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
