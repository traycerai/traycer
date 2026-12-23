import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
/**
 * Artifact tree body for the sidebar. Renders specs, tickets, stories, and
 * their child artifacts with full tree navigation and management.
 */
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { v4 as uuidv4 } from "uuid";
import { useEpicCreateArtifact } from "@/hooks/epic/use-epic-node-mutations";
import {
  DEFAULT_EPIC_NODE_NAMES,
  EPIC_NODE_ICONS,
  FILE_ARTIFACT_VIEWER_ICONS,
  isCreatableArtifactKind,
  isEpicArtifactKind,
  isMarkdownArtifactKind,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveDisabledPresentation,
} from "@/lib/disabled-presentation";
import { ARTIFACT_PANEL_EXCLUDED_TYPES } from "@/components/epic-canvas/add-node-options";
import type { TreeDeleteDisclosure } from "@/lib/epic-tree-cascade";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import { useWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { requestArtifactEditorFocus } from "@/lib/artifacts/pending-editor-focus";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  modifiersFromMouseEvent,
  tileIntent,
} from "@/lib/canvas/tile-open/intent";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/format-count";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { ArtifactPanelSearchShell } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-search";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { LazySidebarConfirmDialog } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { ContextMenuContent } from "@/components/ui/context-menu";
import {
  useMenuAnchorHold,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import { TreeChevronSpacer } from "@/components/ui/tree-chevron";
import {
  TaskPanelVirtualList,
  type PanelMountedRow,
  type PanelVirtualRow,
} from "@/components/task-bots/task-panel/task-panel-virtual-list";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { LazySidebarTooltipWrapper } from "@/components/epic-canvas/sidebar/lazy-sidebar-hover";
import {
  isArtifactFilterActive,
  useAcknowledgedRootCreatePending,
  useArtifactFilter,
  useArtifactSort,
  useLocalRootCreatePending,
  useEpicLeftPanelStore,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import {
  isDefaultSort,
  makeNodeComparator,
  SORT_DIRECTION,
  SORT_FIELD,
  sortNodeIds,
  type NodeComparator,
} from "@/lib/epic-sort";
import {
  useActiveEpicArtifactId,
  useEpicCanvasStore,
  useIsActiveEpicArtifact,
} from "@/stores/epics/canvas/store";
import {
  useSidebarNodeRevealRequest,
  useVisibleSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";
import {
  usePanelHeaderSearchOpen,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import {
  isOpenableEpicNodeKind,
  type EpicNodeRef,
  type OpenableEpicNodeKind,
} from "@/stores/epics/canvas/types";
import {
  useEpicSidebarEffectiveExpanded,
  useEpicSidebarExpansionStore,
} from "@/stores/epics/epic-sidebar-expansion-store";
import {
  isArtifactUnread,
  useArtifactReadStateStore,
} from "@/stores/epics/artifact-read-state-store";
import {
  useAncestorIds,
  useEpicArtifactStatus,
  useEpicConnectionStatus,
  useEpicFileArtifactViewer,
  useEpicPermissionRole,
  useEpicTreeIndex,
} from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  Check,
  FileText,
  Folder,
  FolderOpen,
  Plus,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  BASE_PAD_LEFT,
  EMPTY_PENDING_LIST,
  EMPTY_PRE_ACK_LIST,
  INDENT_PX,
  SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
  computeArtifactNodeAddChildPending,
  computeArtifactNodeStatusDot,
  artifactRowClassName,
  nodePadRightClass,
  rowAddControlRevealClass,
  rowControlSize,
  rowSecondControlClass,
} from "./epic-sidebar-tree-shared";
import { TreeRowGuides } from "./epic-sidebar-tree-guide";
import {
  ArtifactNodeIcon,
  ArtifactRowChevron,
  ArtifactRowView,
  ArtifactUnreadMarker,
  type ArtifactUnreadMarkerVariant,
} from "./artifact-row-view";
import { useArtifactTreeSurface } from "./artifact-tree-surface";
import {
  applyVisibleFilter,
  collectWithAncestors,
  isFilteredTreeEmpty,
  mergeForcedExpanded,
  SidebarFilterVisibilityContext,
  useSidebarVisibleIds,
} from "./epic-sidebar-filter";
import { useMaybeSidebarBulkSelection } from "./epic-sidebar-selection";
import {
  artifactPendingRowKey,
  isArtifactPendingRowKey,
  useArtifactFolderKeysOf,
  useArtifactRootGrouping,
  useArtifactTreeRows,
  useRootArtifactFolderPaths,
  type ArtifactPendingRootRow,
  type ArtifactTreeRow,
  type ArtifactTreeRowsInput,
} from "./artifact-tree-rows";
import { useArtifactFilterMatchIds } from "./epic-sidebar-panel-filters";
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
import { arrayShallowEq } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  getSidebarNodeDragId,
  getSidebarReparentFolderDropId,
  getPaneScopedDndId,
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDropTargetData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { SidebarReparentRowDropWrapper } from "@/components/epic-canvas/sidebar/sidebar-reparent-row-drop-wrapper";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import type {
  ArtifactsSlice,
  EpicTreeNodeType,
  TreeSlice,
} from "@/stores/epics/open-epic/types";
import {
  SidebarContextMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import { useArtifactRowMenuEntries } from "@/components/epic-canvas/sidebar/use-artifact-row-menu-entries";

interface ArtifactTreePanelBodyProps {
  readonly epicId: string;
  readonly tabId: string;
}

type TreeFilterFn = (type: string | null | undefined) => boolean;

const ARTIFACTS_TREE_FILTER: TreeFilterFn = (type) =>
  type !== null && type !== undefined && type !== "chat" && type !== "terminal";

const EMPTY_SELECTED_IDS: ReadonlySet<string> = new Set<string>();
const noopToggleSelection = (_id: string): void => undefined;
const noopRowAction = (): void => undefined;
const EMPTY_DESCENDANT_ENTRIES: ReadonlyArray<ArtifactDescendantEntry> = [];
const NO_PENDING_CHILDREN: ReadonlyMap<string, string> = new Map();

/**
 * A row's seed height before it is measured, in rem: `h-7`, and the
 * `0.125rem` gap above a row that is not its group's first. Every mounted row
 * is measured, so this only places rows not drawn yet; scaled by the root
 * font size, it is their drawn height at every UI font size, and a jump into
 * them lands where they are painted.
 */
const ARTIFACT_ROW_HEIGHT_REM = 1.75;
const ARTIFACT_ROW_GAP_REM = 0.125;

interface ArtifactReadSeedEntry {
  readonly id: string;
  readonly updatedAt: number;
}

interface ArtifactDescendantEntry {
  readonly id: string;
  readonly updatedAt: number;
}

interface PanelRootsAnswer {
  readonly nodeById: TreeSlice["nodeById"];
  readonly roots: readonly string[];
}

/**
 * The latest answer per root id list. The projector keeps the list while the
 * set of roots is unchanged.
 */
const panelRootsByRootIds = new WeakMap<readonly string[], PanelRootsAnswer>();

function isPanelRoot(nodeById: TreeSlice["nodeById"], rootId: string): boolean {
  return (
    Object.hasOwn(nodeById, rootId) &&
    ARTIFACTS_TREE_FILTER(nodeById[rootId].type)
  );
}

/** Whether exactly `roots`, in order, are the panel's among `rootIds`. */
function samePanelRoots(
  rootIds: readonly string[],
  nodeById: TreeSlice["nodeById"],
  roots: readonly string[],
): boolean {
  let at = 0;
  for (const rootId of rootIds) {
    if (!isPanelRoot(nodeById, rootId)) continue;
    if (roots[at] !== rootId) return false;
    at += 1;
  }
  return at === roots.length;
}

/**
 * The tree's roots the artifacts panel draws, in the projector's order. A
 * write that changes no root's kind hands back the previous list, so a task
 * with thousands of roots pays a walk of them per write, not a new list and
 * an element-by-element compare.
 */
function artifactPanelRoots(tree: TreeSlice): readonly string[] {
  const previous = panelRootsByRootIds.get(tree.rootIds);
  if (previous !== undefined) {
    if (previous.nodeById === tree.nodeById) return previous.roots;
    if (samePanelRoots(tree.rootIds, tree.nodeById, previous.roots)) {
      panelRootsByRootIds.set(tree.rootIds, {
        nodeById: tree.nodeById,
        roots: previous.roots,
      });
      return previous.roots;
    }
  }
  const roots = tree.rootIds.filter((rootId) =>
    isPanelRoot(tree.nodeById, rootId),
  );
  panelRootsByRootIds.set(tree.rootIds, { nodeById: tree.nodeById, roots });
  return roots;
}

interface SortedPanelRoots {
  readonly roots: readonly string[];
  readonly nodeById: TreeSlice["nodeById"];
  readonly members: ReadonlySet<string>;
  readonly sorted: readonly string[];
}

/** Each non-default sort's last answer, keyed by the panel's comparator. */
const sortedPanelRootsByComparator = new WeakMap<
  NodeComparator,
  SortedPanelRoots
>();

function sameMembers(
  members: ReadonlySet<string>,
  roots: readonly string[],
): boolean {
  return (
    members.size === roots.length && roots.every((root) => members.has(root))
  );
}

/**
 * Whether `sorted`, in order under `before`, is still in order under `after`.
 * Only a pair holding a node the write replaced is compared again.
 */
function stillInSortOrder(
  sorted: readonly string[],
  before: TreeSlice["nodeById"],
  after: TreeSlice["nodeById"],
  comparator: NodeComparator,
): boolean {
  for (let index = 1; index < sorted.length; index += 1) {
    const a = after[sorted[index - 1]];
    const b = after[sorted[index]];
    if (a === before[sorted[index - 1]] && b === before[sorted[index]]) {
      continue;
    }
    if (comparator(a, b) > 0) return false;
  }
  return true;
}

/**
 * The panel's roots in a non-default sort. The previous order is handed back
 * while it holds the same roots and is still in order (the sort is total, so
 * it is then the only order), so a store notification costs at most a pass
 * over the roots, not a copy and a sort. The projector's own order moving
 * under a stamp does not count: the roots are the same.
 */
function sortPanelRoots(
  roots: readonly string[],
  nodeById: TreeSlice["nodeById"],
  comparator: NodeComparator | null,
): readonly string[] {
  if (comparator === null) return roots;
  const previous = sortedPanelRootsByComparator.get(comparator);
  if (previous !== undefined) {
    if (previous.roots === roots && previous.nodeById === nodeById) {
      return previous.sorted;
    }
    if (
      (previous.roots === roots || sameMembers(previous.members, roots)) &&
      stillInSortOrder(previous.sorted, previous.nodeById, nodeById, comparator)
    ) {
      sortedPanelRootsByComparator.set(comparator, {
        ...previous,
        roots,
        nodeById,
      });
      return previous.sorted;
    }
  }
  const sorted = sortNodeIds(roots, nodeById, comparator);
  sortedPanelRootsByComparator.set(comparator, {
    roots,
    nodeById,
    members: new Set(roots),
    sorted,
  });
  return sorted;
}

function usePanelRootIds(
  comparator: NodeComparator | null,
): ReadonlyArray<string> {
  // Filter roots by the TREE node's type, not the projected artifact records.
  // `useEpicArtifactRecords()` rebuilds a fresh record array (and fresh record
  // objects) on every store tick, so during chat streaming the active chat's
  // record changes identity each token and `liveRecords` churns - which used to
  // recompute this memo, churn `rootIds` -> `expandedIds` -> the `expansion`
  // controller, and re-render every memoized `ArtifactNode`. Its `nodeById[id]
  // .type` is the same value space this `treeFilter` already uses for CHILD
  // nodes (`usePanelChildIds`), so the result is identical.
  //
  // ## Subscribed to the ANSWER
  //
  // That earlier fix read `useEpicTreeIndex()` and derived in a `useMemo`, on
  // the stated premise that "the tree index does NOT change on chat tokens".
  // True for chat tokens - and false for body writes, which move `updatedAt`,
  // which `TreeNode` carries. So the memo recomputed on every body write, and
  // `.filter()` ALWAYS allocates, which walked the chain the comment above
  // describes all the way to re-rendering every memoized row. The guard rail
  // was correct; it was keyed on something that had started to move.
  //
  // Comparing the ANSWER shallowly closes it at the source: the root id list is
  // what actually has to change before anything downstream should move, and it
  // does not move when one row's `updatedAt` is stamped. `useRootIds()`'s own
  // subscription is already identity-stable (`stabilizeTree` preserves
  // `rootIds` when the id set is unchanged); `artifactPanelRoots` and
  // `sortPanelRoots` keep this hook's list stable the same way.
  return useEpicStore(
    useShallow((state: OpenEpicState): ReadonlyArray<string> =>
      // `rootIds` arrive in projector (default) order; re-sort only for a
      // non-default mode (`comparator !== null`).
      sortPanelRoots(
        artifactPanelRoots(state.tree),
        state.tree.nodeById,
        comparator,
      ),
    ),
  );
}

/**
 * Visible-id set for an active artifact filter (status / kind / read): the
 * filter's matches, expanded to include ancestors so a matched ticket nested
 * under a spec stays reachable in the rendered tree. `null` when no filter is
 * active.
 *
 * The two halves are separate because only the first is about the FILTER. The
 * ancestor pass is what a tree owes its own render path - a flat surface
 * filtering the same epic wants the matches and nothing else - so the match
 * producer lives in `epic-sidebar-panel-filters` and is shared, while the
 * expansion stays here with the tree that needs it.
 */
function useArtifactVisibleIds(epicId: string): ReadonlySet<string> | null {
  const matchIds = useArtifactFilterMatchIds(epicId);
  const tree = useEpicTreeIndex();
  return useStableIdSet(
    useMemo(
      () =>
        matchIds === null
          ? null
          : collectWithAncestors([...matchIds], tree.nodeById),
      [matchIds, tree],
    ),
  );
}

function sameIdSet(
  a: ReadonlySet<string> | null,
  b: ReadonlySet<string> | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

/**
 * The pending rows as last returned, while each derivation draws the same
 * ones. They are filtered against the roots, so every reorder of the roots
 * derives them again, usually as an empty list.
 */
function useStablePendingRoots(
  next: ReadonlyArray<ArtifactPendingRootRow>,
): ReadonlyArray<ArtifactPendingRootRow> {
  const [held, setHeld] = useState(next);
  if (
    held === next ||
    (held.length === next.length &&
      held.every(
        (row, index) =>
          row.key === next[index].key && row.name === next[index].name,
      ))
  ) {
    return held;
  }
  setHeld(next);
  return next;
}

/**
 * The list as last returned, while each write produces the same ids in the
 * same order. A filter drops roots from the panel's list, so a write that
 * reorders only roots it hides hands back an equal list.
 */
function useStableIdList(next: readonly string[]): readonly string[] {
  const [held, setHeld] = useState(next);
  if (held === next || arrayShallowEq(held, next)) return held;
  setHeld(next);
  return next;
}

/**
 * The set as last returned, while each write produces the same ids. The
 * filter recomputes its matches on every write to the task; its readers (the
 * panel's grouping, every mounted row's unread answer) compare by identity.
 */
function useStableIdSet(
  next: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  const [held, setHeld] = useState(next);
  if (held === next || sameIdSet(held, next)) return held;
  setHeld(next);
  return next;
}

/**
 * Collect the artifact-kind descendants of `nodeId` (id + version) so a
 * collapsed parent can roll up "contains unread artifacts" without mounting its
 * children. When a filter is active (`visibleIds !== null`), descendants hidden
 * by the filter are skipped along with their subtree - the rollup must never
 * point at a child the user cannot reach by expanding. Cycle-guarded via
 * `visited`.
 */
function collectDescendantArtifactEntries(
  nodeId: string,
  tree: TreeSlice,
  visibleIds: ReadonlySet<string> | null,
): ReadonlyArray<ArtifactDescendantEntry> {
  const rootChildren = Object.hasOwn(tree.childrenByParent, nodeId)
    ? tree.childrenByParent[nodeId]
    : null;
  if (rootChildren === null || rootChildren.length === 0) {
    return EMPTY_DESCENDANT_ENTRIES;
  }
  const entries: ArtifactDescendantEntry[] = [];
  const visited = new Set<string>([nodeId]);
  const stack = [...rootChildren];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || visited.has(id)) continue;
    visited.add(id);
    // A filtered-out node has no visible descendants (the visible set is
    // matches plus their ancestors), so skip its whole subtree.
    if (visibleIds !== null && !visibleIds.has(id)) continue;
    if (!Object.hasOwn(tree.nodeById, id)) continue;
    const node = tree.nodeById[id];
    if (isEpicArtifactKind(node.type)) {
      entries.push({ id, updatedAt: node.updatedAt });
    }
    if (Object.hasOwn(tree.childrenByParent, id)) {
      for (const childId of tree.childrenByParent[id]) stack.push(childId);
    }
  }
  return entries;
}

/** The read-state fields the variant is computed from. */
interface ArtifactReadStateFacts {
  readonly seedAtByEpic: Readonly<Record<string, number>>;
  readonly lastSeenByArtifact: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
}

/**
 * The marker's answer, as a pure function of both stores. Shared by the two
 * subscriptions below so they cannot drift into computing different rules.
 */
function computeArtifactUnreadMarkerVariant(args: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly isArtifactKind: boolean;
  readonly expanded: boolean;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly tree: TreeSlice;
  readonly readState: ArtifactReadStateFacts;
}): ArtifactUnreadMarkerVariant | null {
  const { epicId, nodeId, isArtifactKind, expanded, tree, readState } = args;
  if (!isArtifactKind) return null;
  // Read `updatedAt` HERE rather than taking it as an argument. Taking it meant
  // the caller had to subscribe to the whole node to supply it, so every body
  // write re-rendered the row to recompute a variant that almost never flips.
  const selfUpdatedAt = Object.hasOwn(tree.nodeById, nodeId)
    ? tree.nodeById[nodeId].updatedAt
    : 0;
  if (
    isArtifactUnread({
      epicId,
      artifactId: nodeId,
      updatedAt: selfUpdatedAt,
      seedAtByEpic: readState.seedAtByEpic,
      lastSeenByArtifact: readState.lastSeenByArtifact,
    })
  ) {
    return "self";
  }
  if (expanded) return null;
  for (const entry of collectDescendantArtifactEntries(
    nodeId,
    tree,
    args.visibleIds,
  )) {
    if (
      isArtifactUnread({
        epicId,
        artifactId: entry.id,
        updatedAt: entry.updatedAt,
        seedAtByEpic: readState.seedAtByEpic,
        lastSeenByArtifact: readState.lastSeenByArtifact,
      })
    ) {
      return "descendant";
    }
  }
  return null;
}

/**
 * The parts of a row's tree node that the row RENDERS. Deliberately not the
 * whole `TreeNode`: that carries `updatedAt`, which the host stamps on every
 * body write, so `useEpicTreeNode` handed the row a new object ~4/s and
 * re-rendered it (and its whole unmemoized chrome subtree) for a field it does
 * not display. The unread marker still tracks `updatedAt` - it reads it itself,
 * and returns a variant rather than the timestamp.
 */
interface ArtifactRowNodeFacts {
  readonly type: EpicTreeNodeType;
  readonly title: string;
}

function useArtifactRowNode(nodeId: string): ArtifactRowNodeFacts | null {
  return useEpicStore(
    useShallow((state: OpenEpicState): ArtifactRowNodeFacts | null => {
      if (!Object.hasOwn(state.tree.nodeById, nodeId)) return null;
      const node = state.tree.nodeById[nodeId];
      return { type: node.type, title: node.title };
    }),
  );
}

/**
 * Per-node unread marker variant, subscribed narrowly so marking one artifact
 * read re-renders only the affected row and its collapsed ancestors - never the
 * whole tree. The read-state selector returns a scalar variant, so Zustand
 * bails the render for any node whose variant did not flip. Returns:
 *   - "self": this artifact itself has unread changes.
 *   - "descendant": this collapsed parent hides unread artifacts.
 *   - null: nothing to show (non-artifact row, or expanded parent with no self
 *     unread).
 * This mirrors the per-entity `useIsActive...` pattern instead of threading a
 * tab-wide map through the recursive node tree.
 */
function useArtifactUnreadMarkerVariant(args: {
  readonly epicId: string;
  readonly nodeId: string;
  readonly isArtifactKind: boolean;
  readonly expanded: boolean;
}): ArtifactUnreadMarkerVariant | null {
  const { epicId, nodeId, isArtifactKind, expanded } = args;
  const visibleIds = useSidebarVisibleIds();
  const epicStoreHandle = useOpenEpicHandle();
  // ## Two subscriptions, one answer
  //
  // The variant is a function of BOTH stores - the tree (an artifact's
  // `updatedAt`) and the read state (when it was last seen) - so subscribing to
  // one and reading the other non-reactively would go stale on changes to the
  // other. Subscribing to a raw input from either (the node, or `updatedAt`)
  // would re-render the row on every body write, which is the whole defect.
  //
  // So both stores are subscribed, and BOTH selectors return the ANSWER: each
  // reads its own store reactively and the other via `getState()` at selection
  // time, which is current because the selector re-runs on its own store's
  // change and on every render. Zustand bails a subscriber whose selector
  // output is unchanged, so the row re-renders only when the variant actually
  // flips - not on the ~4/s stamps that leave it alone.
  //
  // The two values are equal by construction (same pure function, same two
  // stores); `??` simply consumes both.
  const byTree = useEpicStore((state: OpenEpicState) =>
    computeArtifactUnreadMarkerVariant({
      epicId,
      nodeId,
      isArtifactKind,
      expanded,
      visibleIds,
      tree: state.tree,
      readState: useArtifactReadStateStore.getState(),
    }),
  );
  const byReadState = useArtifactReadStateStore((state) =>
    computeArtifactUnreadMarkerVariant({
      epicId,
      nodeId,
      isArtifactKind,
      expanded,
      visibleIds,
      tree: epicStoreHandle.store.getState().tree,
      readState: state,
    }),
  );
  return byTree ?? byReadState;
}

interface FolderUnreadAnswer extends ArtifactReadStateFacts {
  readonly epicId: string;
  readonly tree: TreeSlice;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly variant: ArtifactUnreadMarkerVariant | null;
}

/**
 * Last answer per folder, keyed by the folder's member list, which keeps its
 * identity while the folder's membership holds. A folder can hold thousands
 * of artifacts and its marker is asked on every store notification, most of
 * which (a chat streaming) change neither the tree nor the read state.
 */
const folderUnreadAnswers = new WeakMap<
  readonly string[],
  FolderUnreadAnswer
>();

/**
 * A collapsed folder is marked "descendant" when any artifact in it would be
 * marked on a collapsed row of its own: unread itself, or holding an unread
 * artifact. An open folder shows its rows' markers instead, as an expanded
 * parent artifact does.
 */
function computeArtifactFolderUnreadMarkerVariant(args: {
  readonly epicId: string;
  readonly memberIds: readonly string[];
  readonly expanded: boolean;
  readonly visibleIds: ReadonlySet<string> | null;
  readonly tree: TreeSlice;
  readonly readState: ArtifactReadStateFacts;
}): ArtifactUnreadMarkerVariant | null {
  const { epicId, memberIds, visibleIds, tree, readState } = args;
  if (args.expanded) return null;
  const answer = folderUnreadAnswers.get(memberIds);
  if (
    answer?.epicId === epicId &&
    answer.tree === tree &&
    answer.visibleIds === visibleIds &&
    answer.seedAtByEpic === readState.seedAtByEpic &&
    answer.lastSeenByArtifact === readState.lastSeenByArtifact
  ) {
    return answer.variant;
  }
  const marked = memberIds.some(
    (nodeId) =>
      Object.hasOwn(tree.nodeById, nodeId) &&
      computeArtifactUnreadMarkerVariant({
        epicId,
        nodeId,
        isArtifactKind: isEpicArtifactKind(tree.nodeById[nodeId].type),
        expanded: false,
        visibleIds,
        tree,
        readState,
      }) !== null,
  );
  const variant = marked ? "descendant" : null;
  folderUnreadAnswers.set(memberIds, {
    epicId,
    tree,
    visibleIds,
    seedAtByEpic: readState.seedAtByEpic,
    lastSeenByArtifact: readState.lastSeenByArtifact,
    variant,
  });
  return variant;
}

/** A folder row's marker, subscribed the way an artifact row's is (above). */
function useArtifactFolderUnreadMarkerVariant(args: {
  readonly epicId: string;
  readonly memberIds: readonly string[];
  readonly expanded: boolean;
}): ArtifactUnreadMarkerVariant | null {
  const { epicId, memberIds, expanded } = args;
  const visibleIds = useSidebarVisibleIds();
  const epicStoreHandle = useOpenEpicHandle();
  const byTree = useEpicStore((state: OpenEpicState) =>
    computeArtifactFolderUnreadMarkerVariant({
      epicId,
      memberIds,
      expanded,
      visibleIds,
      tree: state.tree,
      readState: useArtifactReadStateStore.getState(),
    }),
  );
  const byReadState = useArtifactReadStateStore((state) =>
    computeArtifactFolderUnreadMarkerVariant({
      epicId,
      memberIds,
      expanded,
      visibleIds,
      tree: epicStoreHandle.store.getState().tree,
      readState: state,
    }),
  );
  return byTree ?? byReadState;
}

function artifactsForReadSeed(
  artifacts: ArtifactsSlice,
): ReadonlyArray<ArtifactReadSeedEntry> {
  if (artifacts.allIds.length === 0) return [];
  return artifacts.allIds.flatMap((artifactId) => {
    if (!Object.hasOwn(artifacts.byId, artifactId)) return [];
    const artifact = artifacts.byId[artifactId];
    return [{ id: artifact.id, updatedAt: artifact.updatedAt }];
  });
}

export function ArtifactReadLifecycleBridge(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const snapshotLoaded = useEpicStore((s) => s.snapshotLoaded);
  const artifacts = useEpicStore((s) => s.artifacts);
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  // Only real artifacts may clear unread state. `useActiveEpicArtifactId` can
  // return any active tile id (chat/terminal too); `byId` already excludes
  // those, and the kind guard keeps the invariant explicit if ids ever unify.
  const activeArtifact = useEpicStore((s) => {
    if (activeArtifactId === null) return null;
    if (!Object.hasOwn(s.artifacts.byId, activeArtifactId)) return null;
    const artifact = s.artifacts.byId[activeArtifactId];
    return isEpicArtifactKind(artifact.kind) ? artifact : null;
  });

  useEffect(() => {
    if (!snapshotLoaded) return;
    // Seed exactly once per epic per device. The store action is itself
    // idempotent, but checking the guard here avoids rebuilding the full seed
    // array (O(artifacts)) on every later projection for the epic's lifetime.
    if (
      Object.hasOwn(useArtifactReadStateStore.getState().seedAtByEpic, epicId)
    ) {
      return;
    }
    useArtifactReadStateStore
      .getState()
      .seedEpicArtifacts(epicId, artifactsForReadSeed(artifacts));
  }, [artifacts, epicId, snapshotLoaded]);

  useEffect(() => {
    if (activeArtifact === null) return;
    useArtifactReadStateStore
      .getState()
      .markRead(epicId, activeArtifact.id, activeArtifact.updatedAt);
  }, [activeArtifact, epicId]);

  return null;
}

/**
 * Opens the folders above the active artifact when it changes: a folder the
 * person closed earlier drops that collapse, so it does not hide the artifact
 * the task shows them now. Mounted once per task view for as long as the view
 * is kept, not with whatever shows the tree (the desktop sidebar, a phone's
 * drawer, neither in a phone's landscape layout), so a change made while the
 * tree is not shown still counts. The store does this once per activation, so
 * closing the folder again holds until the next change, a remount included.
 */
export function ArtifactFolderActivationBridge(props: {
  readonly tabId: string;
}) {
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  return sessionReady ? (
    <ActiveArtifactFolderReset tabId={props.tabId} />
  ) : null;
}

function ActiveArtifactFolderReset(props: { readonly tabId: string }) {
  const { tabId } = props;
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const folderKeysOfActive = useArtifactFolderKeysOf(activeArtifactId);
  const forgetCollapsed = useEpicSidebarExpansionStore(
    (s) => s.forgetCollapsed,
  );
  useEffect(() => {
    // Where the artifact sits is part of the occasion: moved, it opens again.
    const occasion =
      activeArtifactId === null
        ? ""
        : [activeArtifactId, ...folderKeysOfActive].join("\n");
    forgetCollapsed(tabId, "artifacts", {
      reason: "active",
      occasion,
      nodeIds: folderKeysOfActive,
    });
  }, [activeArtifactId, folderKeysOfActive, forgetCollapsed, tabId]);
  return null;
}

/** What every row element is drawn with, beside its own row. */
interface ArtifactTreeRowContext {
  readonly epicId: string;
  readonly tabId: string;
  readonly canEdit: boolean;
  readonly canMutate: boolean;
  readonly isDisconnected: boolean;
  readonly selectionMode: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly onToggleSelection: (id: string) => void;
  readonly onToggleExpanded: (id: string, expanded: boolean) => void;
  readonly onEnsureExpanded: (id: string) => void;
  readonly onPendingChildChange: (
    parentId: string,
    name: string | null,
  ) => void;
}

function renderArtifactTreeRow(
  row: ArtifactTreeRow,
  context: ArtifactTreeRowContext,
): ReactNode {
  switch (row.kind) {
    case "pending":
      return (
        <PendingCreateRow
          depth={row.depth}
          gapAbove={row.gapAbove}
          name={row.name}
        />
      );
    case "folder":
      return (
        <ArtifactFolderRow
          epicId={context.epicId}
          tabId={context.tabId}
          folderKey={row.key}
          path={row.path}
          name={row.name}
          depth={row.depth}
          posInSet={row.posInSet}
          setSize={row.setSize}
          gapAbove={row.gapAbove}
          expanded={row.expanded}
          memberIds={row.memberIds}
          onToggleExpanded={context.onToggleExpanded}
        />
      );
    case "artifact":
      return (
        <ArtifactNode
          epicId={context.epicId}
          tabId={context.tabId}
          nodeId={row.nodeId}
          depth={row.depth}
          posInSet={row.posInSet}
          setSize={row.setSize}
          gapAbove={row.gapAbove}
          hasChildren={row.hasChildren}
          expanded={row.expanded}
          pendingChildName={row.pendingChildName}
          canEdit={context.canEdit}
          canMutate={context.canMutate}
          isDisconnected={context.isDisconnected}
          selectionMode={context.selectionMode}
          isSelected={context.selectedIds.has(row.nodeId)}
          onToggleSelection={context.onToggleSelection}
          onToggleExpanded={context.onToggleExpanded}
          onEnsureExpanded={context.onEnsureExpanded}
          onPendingChildChange={context.onPendingChildChange}
        />
      );
  }
}

/** Every row but a create in flight takes focus. */
function canFocusArtifactTreeRow(key: string): boolean {
  return !isArtifactPendingRowKey(key);
}

/**
 * The mounted rows are siblings, so the tree's nesting is said per row
 * (`aria-level`, `aria-posinset`, `aria-setsize`) rather than by `role="group"`
 * containment, as the phone's switcher list does.
 */
function arrangeArtifactTree(rows: ReadonlyArray<PanelMountedRow>): ReactNode {
  return (
    <div role="tree" aria-label="Task artifacts tree" className="text-ui-sm">
      {rows.map((row) => row.node)}
    </div>
  );
}

export function EmptyArtifacts(props: { readonly action: ReactNode }) {
  return (
    <SidebarPanelEmptyState
      icon={FileText}
      title="No artifacts yet"
      description={null}
      action={props.action}
      testId="epic-artifact-sidebar-empty"
    />
  );
}

/** The header mounts its create menu only outside selection and search. */
function canShowEmptyArtifactCreate(props: {
  readonly mobile: boolean;
  readonly canMutate: boolean;
  readonly selectionMode: boolean;
  readonly searchOpen: boolean;
}): boolean {
  return (
    !props.mobile &&
    props.canMutate &&
    !props.selectionMode &&
    !props.searchOpen
  );
}

// Panel body composes sort/filter/expansion/selection/pending-create hooks in
// a stable order; child row complexity is isolated below.
// eslint-disable-next-line complexity
export function ArtifactTreePanelBody(props: ArtifactTreePanelBodyProps) {
  const { epicId, tabId } = props;
  const mobile = useIsMobileViewport();
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const clearArtifactFilter = useEpicLeftPanelStore(
    (state) => state.clearArtifactFilter,
  );
  const panelId: RootCreatePanelId = "artifacts";
  const sort = useArtifactSort(epicId);
  const comparator = useMemo<NodeComparator | null>(
    () => (isDefaultSort(sort) ? null : makeNodeComparator(sort)),
    [sort],
  );
  const allRootIds = usePanelRootIds(comparator);
  const filteredVisibleIds = useArtifactVisibleIds(epicId);
  const tree = useEpicTreeIndex();
  const rootFolderPaths = useRootArtifactFolderPaths();
  const revealRequest = useSidebarNodeRevealRequest(tabId);
  const visibleRevealRequest = useVisibleSidebarNodeRevealRequest(tabId);
  const ancestorIdsOfReveal = useAncestorIds(revealRequest?.nodeId ?? null);
  const folderKeysOfReveal = useArtifactFolderKeysOf(
    revealRequest?.nodeId ?? null,
  );
  // Held by its ids: the union with a reveal's chain is built again on every
  // write to the task while the reveal is up.
  const visibleIds = useStableIdSet(
    useMemo(() => {
      if (
        visibleRevealRequest === null ||
        filteredVisibleIds === null ||
        !Object.hasOwn(tree.nodeById, visibleRevealRequest.nodeId)
      ) {
        return filteredVisibleIds;
      }
      return new Set([
        ...filteredVisibleIds,
        ...collectWithAncestors([visibleRevealRequest.nodeId], tree.nodeById),
      ]);
    }, [filteredVisibleIds, tree, visibleRevealRequest]),
  );
  const rootIds = useStableIdList(
    useMemo(
      () => applyVisibleFilter(allRootIds, visibleIds),
      [allRootIds, visibleIds],
    ),
  );
  const grouping = useArtifactRootGrouping(rootIds, rootFolderPaths);
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const canEdit = isEditableRole(permissionRole);
  const canMutate = canEdit && !isDisconnected;
  const localRootPending = useLocalRootCreatePending(epicId, panelId);
  const acknowledgedRootPending = useAcknowledgedRootCreatePending(
    epicId,
    panelId,
  );
  const pendingRootCreates = useEpicCanvasStore(
    (s) => s.pendingRootCreatesByEpic[epicId] ?? EMPTY_PENDING_LIST,
  );
  const preAckRootCreates = useEpicCanvasStore(
    (s) => s.preAckRootCreatesByEpic[epicId] ?? EMPTY_PRE_ACK_LIST,
  );
  const visiblePendingRootCreates = useMemo(
    () => pendingRootCreates.filter((entry) => !rootIds.includes(entry.id)),
    [pendingRootCreates, rootIds],
  );

  const ancestorIdsOfActive = useAncestorIds(activeArtifactId);
  const folderKeysOfActive = useArtifactFolderKeysOf(activeArtifactId);
  const forcedExpandedIds = useMemo(() => {
    const ancestors = mergeForcedExpanded(
      mergeForcedExpanded(ancestorIdsOfActive, ancestorIdsOfReveal),
      visibleIds,
    );
    // Folders open for the same reasons artifacts do: above the active
    // artifact, above a reveal, and above every match while a filter is on.
    const folderKeys = [
      ...folderKeysOfActive,
      ...folderKeysOfReveal,
      ...(visibleIds === null ? [] : grouping.folderKeys),
    ];
    if (folderKeys.length === 0) return ancestors;
    return new Set([...ancestors, ...folderKeys]);
  }, [
    ancestorIdsOfActive,
    ancestorIdsOfReveal,
    folderKeysOfActive,
    folderKeysOfReveal,
    grouping.folderKeys,
    visibleIds,
  ]);
  const expandedIds = useEpicSidebarEffectiveExpanded(
    tabId,
    panelId,
    rootIds,
    forcedExpandedIds,
  );
  const expandAction = useEpicSidebarExpansionStore((s) => s.expand);
  const closeSearch = usePanelHeaderSearchStore((s) => s.closeSearch);
  const collapseAction = useEpicSidebarExpansionStore((s) => s.collapse);
  const toggleExpanded = useCallback(
    (id: string, expanded: boolean) => {
      if (expanded) collapseAction(tabId, panelId, id);
      else expandAction(tabId, panelId, id);
    },
    [tabId, panelId, expandAction, collapseAction],
  );
  const ensureExpanded = useCallback(
    (id: string) => {
      expandAction(tabId, panelId, id);
    },
    [tabId, panelId, expandAction],
  );

  // Folders start closed, so a folder the person closed earlier must not keep
  // hiding what a filter shows them: when a filter is set or changed, the
  // folders above its matches drop that collapse and open as forced. The
  // store does this once per filter, so closing one again holds until the
  // next change, a remount of the panel included. The active artifact's
  // folders are opened the same way by `ArtifactFolderActivationBridge`.
  const forgetCollapsed = useEpicSidebarExpansionStore(
    (s) => s.forgetCollapsed,
  );
  const artifactFilter = useArtifactFilter(epicId);
  const forgetFolderCollapsesAboveMatches = useEffectEvent(
    (occasion: string) => {
      forgetCollapsed(tabId, panelId, {
        reason: "filter",
        occasion,
        nodeIds: occasion === "" ? [] : grouping.folderKeys,
      });
    },
  );
  useEffect(() => {
    forgetFolderCollapsesAboveMatches(
      isArtifactFilterActive(artifactFilter)
        ? JSON.stringify(artifactFilter)
        : "",
    );
  }, [artifactFilter]);

  // Opens the way to a revealed row. The list scrolls to it, highlights it
  // and clears the request once the row is drawn.
  useLayoutEffect(() => {
    if (revealRequest === null) return;
    closeSearch(tabId, panelId);
    for (const ancestorId of ancestorIdsOfReveal) {
      expandAction(tabId, panelId, ancestorId);
    }
    for (const folderKey of folderKeysOfReveal) {
      expandAction(tabId, panelId, folderKey);
    }
  }, [
    ancestorIdsOfReveal,
    closeSearch,
    expandAction,
    folderKeysOfReveal,
    panelId,
    revealRequest,
    tabId,
  ]);

  // A child create is drawn under its parent's row, so its name lives here
  // with the rows rather than in the parent row, which the list may unmount.
  const [pendingChildNames, setPendingChildNames] =
    useState<ReadonlyMap<string, string>>(NO_PENDING_CHILDREN);
  const setPendingChild = useCallback(
    (parentId: string, name: string | null) => {
      setPendingChildNames((current) => {
        if (name === null) {
          if (!current.has(parentId)) return current;
          const next = new Map(current);
          next.delete(parentId);
          return next;
        }
        if (current.get(parentId) === name) return current;
        return new Map(current).set(parentId, name);
      });
    },
    [],
  );
  const pendingRoots = useStablePendingRoots(
    useMemo(
      (): ReadonlyArray<ArtifactPendingRootRow> => [
        ...(localRootPending === null
          ? []
          : [
              {
                key: artifactPendingRowKey("local"),
                name: localRootPending.name,
              },
            ]),
        ...(acknowledgedRootPending === null
          ? []
          : [
              {
                key: artifactPendingRowKey("acknowledged"),
                name: acknowledgedRootPending.name,
              },
            ]),
        ...preAckRootCreates.map((entry) => ({
          key: artifactPendingRowKey(`pre-ack:${entry.tempId}`),
          name: entry.name,
        })),
        ...visiblePendingRootCreates.map((entry) => ({
          key: artifactPendingRowKey(`root:${entry.id}`),
          name: entry.name,
        })),
      ],
      [
        acknowledgedRootPending,
        localRootPending,
        preAckRootCreates,
        visiblePendingRootCreates,
      ],
    ),
  );
  const rows = useArtifactTreeRows(
    useMemo(
      (): ArtifactTreeRowsInput => ({
        pendingRoots,
        rootIds,
        grouping,
        nodeById: tree.nodeById,
        childrenByParent: tree.childrenByParent,
        expandedIds,
        visibleIds,
        comparator,
        sortField: sort.field,
        // Folders come first in a level, by name in either direction under
        // a name sort and ascending under any other.
        folderDirection:
          sort.field === SORT_FIELD.Name ? sort.direction : SORT_DIRECTION.Asc,
        treeFilter: ARTIFACTS_TREE_FILTER,
        pendingChildNames,
      }),
      [
        comparator,
        expandedIds,
        grouping,
        pendingChildNames,
        pendingRoots,
        rootIds,
        sort.direction,
        sort.field,
        tree.childrenByParent,
        tree.nodeById,
        visibleIds,
      ],
    ),
  );

  const bulkSelection = useMaybeSidebarBulkSelection();
  // The artifact rows in the order they are drawn, which is what "select all"
  // selects: an artifact inside a collapsed row or folder is not drawn.
  const selectableIds = useMemo(
    () => rows.flatMap((row) => (row.kind === "artifact" ? [row.nodeId] : [])),
    [rows],
  );
  const setSelectableIds = bulkSelection?.setSelectableIds ?? null;
  useEffect(() => {
    setSelectableIds?.(selectableIds);
  }, [setSelectableIds, selectableIds]);
  const resetSelection = bulkSelection?.resetSelection ?? null;
  useEffect(
    () => () => {
      resetSelection?.();
    },
    [resetSelection],
  );
  const selectionMode = bulkSelection?.selectionMode ?? false;
  const searchOpen = usePanelHeaderSearchOpen(tabId, panelId);
  const showEmptyCreate = canShowEmptyArtifactCreate({
    mobile,
    canMutate,
    selectionMode,
    searchOpen,
  });
  const selectedIds = bulkSelection?.selectedIds ?? EMPTY_SELECTED_IDS;
  const toggleSelection = bulkSelection?.toggleSelection ?? noopToggleSelection;
  const rowContext = useMemo(
    (): ArtifactTreeRowContext => ({
      epicId,
      tabId,
      canEdit,
      canMutate,
      isDisconnected,
      selectionMode,
      selectedIds,
      onToggleSelection: toggleSelection,
      onToggleExpanded: toggleExpanded,
      onEnsureExpanded: ensureExpanded,
      onPendingChildChange: setPendingChild,
    }),
    [
      canEdit,
      canMutate,
      ensureExpanded,
      epicId,
      isDisconnected,
      selectedIds,
      selectionMode,
      setPendingChild,
      tabId,
      toggleExpanded,
      toggleSelection,
    ],
  );
  // The root font size is the UI font size setting: `ThemeProvider` writes it
  // to `<html>`.
  const remPx = useSettingsStore((state) => state.uiFontSize);
  const virtualRows = useMemo(
    () =>
      rows.map((row): PanelVirtualRow => ({
        key: row.key,
        nodeId: row.kind === "artifact" ? row.nodeId : null,
        estimate:
          (ARTIFACT_ROW_HEIGHT_REM +
            (row.gapAbove ? ARTIFACT_ROW_GAP_REM : 0)) *
          remPx,
        content: renderArtifactTreeRow(row, rowContext),
      })),
    [remPx, rowContext, rows],
  );
  const filteredTreeEmpty = isFilteredTreeEmpty({
    visibleIds,
    rootIds,
    localRootPending,
    acknowledgedRootPending,
    preAckRootCreates,
    visiblePendingRootCreates,
  });
  const showEmptyState =
    visibleIds === null && allRootIds.length === 0 && pendingRoots.length === 0;

  let panelContent: ReactNode;
  if (showEmptyState) {
    panelContent = (
      <div className="flex h-full flex-col">
        <EmptyArtifacts
          action={
            showEmptyCreate ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="epic-artifacts-empty-add"
                onClick={() => setMenuOpen(tabId, panelId, "create", true)}
              >
                Add artifact
              </Button>
            ) : null
          }
        />
      </div>
    );
  } else if (filteredTreeEmpty) {
    panelContent = (
      <div className="flex h-full flex-col">
        <SidebarPanelEmptyState
          icon={FileText}
          title="No artifacts match"
          description={null}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => clearArtifactFilter(epicId)}
            >
              Clear filters
            </Button>
          }
          testId="epic-artifact-sidebar-filter-empty"
        />
      </div>
    );
  } else {
    // The list is the scroll region's direct child, and windows its rows
    // against it: only the rows in and near view are mounted, plus the ones
    // that must stay (focused, being renamed or dragged, with a menu or
    // dialog open). It reveals rows for this panel's own view tab.
    panelContent = (
      <EpicViewTabContext value={tabId}>
        <TaskPanelVirtualList
          rows={virtualRows}
          testId="epic-artifact-tree-list"
          canFocusRow={canFocusArtifactTreeRow}
          revealActive
          arrange={arrangeArtifactTree}
          regionRef={null}
        />
      </EpicViewTabContext>
    );
  }

  return (
    <SidebarFilterVisibilityContext.Provider value={visibleIds}>
      <ArtifactPanelSearchShell epicId={epicId} tabId={tabId}>
        {panelContent}
      </ArtifactPanelSearchShell>
    </SidebarFilterVisibilityContext.Provider>
  );
}

interface ArtifactFolderRowProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly folderKey: string;
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly posInSet: number;
  readonly setSize: number;
  readonly gapAbove: boolean;
  readonly expanded: boolean;
  readonly memberIds: readonly string[];
  readonly onToggleExpanded: (id: string, expanded: boolean) => void;
}

/**
 * A plain folder that loose artifacts sit in. It only opens and closes: it is
 * not an artifact, so it has no tile, menu, rename, delete, drag or selection
 * checkbox, and a drop on it moves nothing (it opens, so a drag can reach the
 * rows inside).
 */
const ArtifactFolderRow = memo(function ArtifactFolderRow(
  props: ArtifactFolderRowProps,
) {
  const { epicId, tabId, folderKey, expanded, onToggleExpanded, depth } = props;
  const dropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "sidebar-reparent-folder",
      epicId,
      viewTabId: tabId,
      folderKey,
      panelId: "artifacts",
    }),
    [epicId, folderKey, tabId],
  );
  const { setNodeRef } = useDroppable({
    id: getPaneScopedDndId(tabId, getSidebarReparentFolderDropId(folderKey)),
    data: dropData,
  });
  const unreadMarkerVariant = useArtifactFolderUnreadMarkerVariant({
    epicId,
    memberIds: props.memberIds,
    expanded,
  });
  const revealed = useArtifactTreeSurface()?.revealRowControls ?? false;
  const toggle = useCallback(() => {
    onToggleExpanded(folderKey, expanded);
  }, [expanded, folderKey, onToggleExpanded]);
  const chevronToggle = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      event.stopPropagation();
      toggle();
    },
    [toggle],
  );
  const count = props.memberIds.length;
  const FolderIcon = expanded ? FolderOpen : Folder;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={props.posInSet}
      aria-setsize={props.setSize}
      aria-selected={false}
      aria-expanded={expanded}
      className={cn("relative", props.gapAbove && "pt-0.5")}
    >
      <TreeRowGuides depth={depth} />
      <div
        ref={setNodeRef}
        className="group/tree-item relative flex items-center gap-1 rounded-md"
      >
        <button
          type="button"
          data-testid={`epic-sidebar-folder-${props.path}`}
          className={artifactRowClassName({
            isDragging: false,
            padRightClass: "pr-2",
            selectionMode: false,
            isActive: false,
          })}
          style={{ paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px` }}
          onClick={toggle}
        >
          <ArtifactRowChevron
            hasChildren
            expanded={expanded}
            onToggle={chevronToggle}
            finger={revealed}
          />
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <ArtifactUnreadMarker
              nodeId={folderKey}
              variant={unreadMarkerVariant}
            />
            <FolderIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground/70"
            />
            <span className="min-w-0 flex-1 truncate">{props.name}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatCount(count)}
              <span className="sr-only">
                {count === 1 ? " item" : " items"}
              </span>
            </span>
          </span>
        </button>
      </div>
    </div>
  );
});

function PendingCreateRow(props: {
  readonly depth: number;
  readonly gapAbove: boolean;
  readonly name: string;
}) {
  const { depth, name } = props;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={false}
      data-testid="epic-sidebar-pending-create"
      className={cn("relative", props.gapAbove && "pt-0.5")}
    >
      <TreeRowGuides depth={depth} />
      <div
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-sm text-muted-foreground"
        style={{ paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px` }}
      >
        <TreeChevronSpacer />
        <AgentSpinningDots
          className="shrink-0"
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
        <span>{name}</span>
      </div>
    </div>
  );
}

interface ArtifactNodeProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly nodeId: string;
  readonly depth: number;
  readonly posInSet: number;
  readonly setSize: number;
  readonly gapAbove: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly pendingChildName: string | null;
  readonly canEdit: boolean;
  readonly canMutate: boolean;
  readonly isDisconnected: boolean;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
  readonly onToggleExpanded: (id: string, expanded: boolean) => void;
  readonly onEnsureExpanded: (id: string) => void;
  readonly onPendingChildChange: (
    parentId: string,
    name: string | null,
  ) => void;
}

// Tree node renders many independent artifact states (kind / selection /
// expand / drag / status); branches are independent, not reducible nesting.
// eslint-disable-next-line complexity
const ArtifactNode = memo(function ArtifactNode(props: ArtifactNodeProps) {
  const {
    epicId,
    tabId,
    nodeId,
    depth,
    posInSet,
    setSize,
    gapAbove,
    hasChildren,
    expanded,
    pendingChildName,
    canEdit,
    canMutate,
    isDisconnected,
    selectionMode,
    isSelected,
    onToggleSelection,
    onToggleExpanded,
    onEnsureExpanded,
    onPendingChildChange,
  } = props;
  const node = useArtifactRowNode(nodeId);
  const { openTile } = useEpicTileNavigation();
  const epicHandle = useOpenEpicHandle();
  const surface = useArtifactTreeSurface();

  const createArtifact = useEpicCreateArtifact();

  const pendingProjectedOpenCancelRef = useRef<(() => void) | null>(null);
  // Read only what this node needs from the tree projection, NOT the full
  // `useEpicArtifactRecords()` array: that array gets a new identity whenever
  // ANY record changes (e.g. the active chat streaming a token), which used to
  // re-render every memoized node. `status` is a per-id scalar.
  //
  // This used to read the whole `tree` slice, on the premise - stated here in
  // as many words - that "the tree index is stable while streaming". True of
  // chat tokens, which never touch an artifact node. It was falsified silently
  // by body writes: the host stamps the artifact's `updatedAt` per write batch
  // and `TreeNode` carries that field, so the slice re-minted ~4 times a second
  // and every row re-rendered with it. The optimization outlived its premise.
  //
  // `memo` on this component is not a defence and never was - it blocks a
  // re-render pushed down by a parent, not one this component's own
  // subscription triggers. So the reads below subscribe to their ANSWERS.
  const statusValue = useEpicArtifactStatus(nodeId);
  const isFileLayout = useEpicStore(
    (state) => state.artifacts.byId[nodeId]?.layout === "file",
  );

  // The row is held mounted while its child create is pending, so it leaves
  // only when it leaves the tree; the create's row goes with it.
  useEffect(() => {
    const pendingProjectedOpenCancel = pendingProjectedOpenCancelRef;
    return () => {
      pendingProjectedOpenCancel.current?.();
      pendingProjectedOpenCancel.current = null;
      onPendingChildChange(nodeId, null);
    };
  }, [nodeId, onPendingChildChange]);

  const artifactType = node?.type ?? "spec";
  const nodeName = node?.title ?? "";
  const {
    isRenaming,
    renameValue,
    setRenameValue,
    renameInputRef,
    startRename,
    commitRename,
    handleRenameKeyDown,
    performDelete,
    confirmDelete,
    confirmDeleteOpen,
    renderDeleteDialog,
    changeConfirmDeleteOpen,
    deleteDisclosure,
    deletePending,
    renameBusy,
  } = useArtifactRenameDelete({ epicId, tabId, nodeId, nodeName, canMutate });
  const openableType: OpenableEpicNodeKind | null = isOpenableEpicNodeKind(
    artifactType,
  )
    ? artifactType
    : null;
  // Record items 38/66: loose files must become folders before they can have children.
  const showAdd = canEdit && !isFileLayout;
  // Per-node boolean subscription: re-renders this node only when ITS active
  // state flips, instead of receiving the tab-wide `activeArtifactId` (which
  // re-rendered the whole tree on every selection).
  const isActive = useIsActiveEpicArtifact(tabId, nodeId);
  const isArtifactKind = isEpicArtifactKind(artifactType);
  // Per-node read-state subscription (mirrors `useIsActiveEpicArtifact`): only
  // the rows whose marker actually flips re-render, not the whole tree.
  const unreadMarkerVariant = useArtifactUnreadMarkerVariant({
    epicId,
    nodeId,
    isArtifactKind,
    expanded,
  });

  const fileViewer = useEpicFileArtifactViewer(nodeId);
  const Icon =
    fileViewer === null
      ? EPIC_NODE_ICONS[artifactType]
      : FILE_ARTIFACT_VIEWER_ICONS[fileViewer];
  const artifactIconColorMode = useSettingsStore(
    (state) => state.artifactIconColorMode,
  );
  const iconColor = useSettingsStore(
    (state) => state.artifactIconColors[artifactType],
  );
  const iconStyle =
    artifactIconColorMode === "byType" ? { color: iconColor } : undefined;

  // The Epic SESSION's host, not the app-wide pointer: this tree projects the
  // session's artifacts, and the refs built below stamp a tile with this id
  // for life (`hostId` on the ref) and name the fallback host a created child
  // is opened against. Read app-wide, an A-bound Epic that stays rendered
  // through an A→B re-point (establishing, or failed) opened A's artifacts
  // against B. `null` only outside a session, where this row never renders.
  const activeHostId = useEpicSessionHostId() ?? "unknown-host";

  const openProjectedChildInTab = useCallback(
    (
      projectedNodeId: string,
      onBeforeOpen: ((node: EpicNodeRef) => void) | null,
    ) => {
      pendingProjectedOpenCancelRef.current?.();
      pendingProjectedOpenCancelRef.current =
        openProjectedSidebarNodeInTabWhenAvailable({
          epicHandle,
          nodeId: projectedNodeId,
          fallbackHostId: activeHostId,
          openNode: (nodeRef) => {
            openTile(
              tileIntent(nodeRef, { tabId }, "explicit", "direct_ui"),
              "user",
            );
          },
          onBeforeOpen,
          onOpened: () => {
            pendingProjectedOpenCancelRef.current = null;
            startTransition(() => {
              onPendingChildChange(nodeId, null);
            });
          },
          onUnavailable: () => {
            pendingProjectedOpenCancelRef.current = null;
            startTransition(() => {
              onPendingChildChange(nodeId, null);
            });
          },
          onCleanup: null,
        });
    },
    [activeHostId, epicHandle, nodeId, onPendingChildChange, openTile, tabId],
  );

  const clearPendingChildCreate = useCallback(() => {
    pendingProjectedOpenCancelRef.current?.();
    pendingProjectedOpenCancelRef.current = null;
    startTransition(() => {
      onPendingChildChange(nodeId, null);
    });
  }, [nodeId, onPendingChildChange]);

  const openRowTile = useCallback(
    (
      event: React.MouseEvent<HTMLButtonElement>,
      gesture: "single" | "double",
    ) => {
      if (isRenaming) return;
      if (openableType === null) return;
      openTile(
        {
          node: {
            id: nodeId,
            instanceId: uuidv4(),
            type: openableType,
            name: nodeName,
            hostId: activeHostId,
          },
          target: { tabId },
          gesture,
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
      // The opening is the tree's; a mounting surface only gets out of the
      // way, even when the artifact was already in front.
      surface?.onRowActivated();
    },
    [
      activeHostId,
      isRenaming,
      nodeId,
      nodeName,
      openTile,
      openableType,
      surface,
      tabId,
    ],
  );

  const selectArtifactNode = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      openRowTile(event, "single");
    },
    [openRowTile],
  );

  const handleDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      openRowTile(event, "double");
    },
    [openRowTile],
  );

  const handleToggle = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      event.stopPropagation();
      onToggleExpanded(nodeId, expanded);
    },
    [expanded, nodeId, onToggleExpanded],
  );

  const performAddChild = useCallback(
    (type: EpicNodeKind) => {
      if (!canMutate || isFileLayout) return;
      if (!isCreatableArtifactKind(type)) {
        return;
      }
      onEnsureExpanded(nodeId);
      onPendingChildChange(nodeId, DEFAULT_EPIC_NODE_NAMES[type]);
      createArtifact.mutate(
        {
          epicId,
          parentId: nodeId,
          artifactType: type,
          title: DEFAULT_EPIC_NODE_NAMES[type],
        },
        {
          onSuccess: (result) => {
            openProjectedChildInTab(result.artifactId, (node) => {
              // Only a markdown tile mounts the editor that consumes the mark.
              if (isMarkdownArtifactKind(type))
                requestArtifactEditorFocus(node.id, node.instanceId);
            });
          },
          onError: () => {
            clearPendingChildCreate();
          },
        },
      );
    },
    [
      canMutate,
      isFileLayout,
      clearPendingChildCreate,
      createArtifact,
      epicId,
      nodeId,
      onEnsureExpanded,
      onPendingChildChange,
      openProjectedChildInTab,
    ],
  );

  const addChildIsPending = computeArtifactNodeAddChildPending({
    pendingChildName,
    pendingChildRealId: null,
    createArtifactPending: createArtifact.isPending,
  });
  // The list unmounts a row scrolled out of view. A rename draft, an open or
  // running delete and a child create in flight all live in this row, so the
  // row stays mounted while any of them lasts.
  useOverlayAnchorHold(
    isRenaming || confirmDeleteOpen || deletePending || addChildIsPending,
  );

  if (node === null) return null;

  const showStatusDot = computeArtifactNodeStatusDot(artifactType, statusValue);

  const rowClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (selectionMode || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      onToggleSelection(nodeId);
      return;
    }
    selectArtifactNode(event);
  };
  const rowDoubleClick = selectionMode ? noopRowAction : handleDoubleClick;

  return (
    <ArtifactNodeShell
      epicId={epicId}
      tabId={tabId}
      nodeId={nodeId}
      nodeName={nodeName}
      artifactType={artifactType}
      depth={depth}
      posInSet={posInSet}
      setSize={setSize}
      gapAbove={gapAbove}
      hasChildren={hasChildren}
      expanded={expanded}
      isActive={isActive}
      canEdit={canEdit}
      canMutate={canMutate}
      renameBusy={renameBusy}
      isDisconnected={isDisconnected}
      showAdd={showAdd}
      openableType={openableType}
      Icon={Icon}
      artifactIconColorMode={artifactIconColorMode}
      iconStyle={iconStyle}
      isRenaming={isRenaming}
      renameInputRef={renameInputRef}
      renameValue={renameValue}
      onRenameValueChange={setRenameValue}
      onCommitRename={commitRename}
      onRenameKeyDown={handleRenameKeyDown}
      onToggle={handleToggle}
      onClick={rowClick}
      onDoubleClick={rowDoubleClick}
      statusValue={statusValue}
      showStatusDot={showStatusDot}
      unreadMarkerVariant={unreadMarkerVariant}
      addChildIsPending={addChildIsPending}
      onAddChild={performAddChild}
      onStartRename={startRename}
      onPerformDelete={performDelete}
      confirmDeleteOpen={confirmDeleteOpen}
      renderDeleteDialog={renderDeleteDialog}
      onConfirmDeleteOpenChange={changeConfirmDeleteOpen}
      deleteDisclosure={deleteDisclosure}
      deletePending={deletePending}
      onConfirmDelete={confirmDelete}
      selectionMode={selectionMode}
      isSelected={isSelected}
      onToggleSelection={onToggleSelection}
    />
  );
});

interface ArtifactNodeShellProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly artifactType: EpicNodeKind;
  readonly depth: number;
  readonly posInSet: number;
  readonly setSize: number;
  readonly gapAbove: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly isActive: boolean;
  readonly canEdit: boolean;
  readonly canMutate: boolean;
  readonly renameBusy: boolean;
  readonly isDisconnected: boolean;
  readonly showAdd: boolean;
  readonly openableType: OpenableEpicNodeKind | null;
  readonly Icon: LucideIcon;
  readonly artifactIconColorMode: "byType" | "none";
  readonly iconStyle: { color: string | undefined } | undefined;
  readonly isRenaming: boolean;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly renameValue: string;
  readonly onRenameValueChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onRenameKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly statusValue: number | null;
  readonly showStatusDot: boolean;
  readonly unreadMarkerVariant: ArtifactUnreadMarkerVariant | null;
  readonly addChildIsPending: boolean;
  readonly onAddChild: (type: EpicNodeKind) => void;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
  readonly confirmDeleteOpen: boolean;
  /** First-open latch: see the note beside `deleteDialogEverOpened`. */
  readonly renderDeleteDialog: boolean;
  readonly onConfirmDeleteOpenChange: (open: boolean) => void;
  readonly deleteDisclosure: TreeDeleteDisclosure;
  readonly deletePending: boolean;
  readonly onConfirmDelete: () => void;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}

function ArtifactNodeShell(props: ArtifactNodeShellProps) {
  const {
    epicId,
    tabId,
    nodeId,
    nodeName,
    artifactType,
    depth,
    posInSet,
    setSize,
    gapAbove,
    hasChildren,
    expanded,
    isActive,
    canEdit,
    canMutate,
    renameBusy,
    isDisconnected,
    showAdd,
    openableType,
    Icon,
    artifactIconColorMode,
    iconStyle,
    isRenaming,
    renameInputRef,
    renameValue,
    onRenameValueChange,
    onCommitRename,
    onRenameKeyDown,
    onToggle,
    onClick,
    onDoubleClick,
    statusValue,
    showStatusDot,
    unreadMarkerVariant,
    addChildIsPending,
    onAddChild,
    onStartRename,
    onPerformDelete,
    confirmDeleteOpen,
    renderDeleteDialog,
    onConfirmDeleteOpenChange,
    deleteDisclosure,
    deletePending,
    onConfirmDelete,
    selectionMode,
    isSelected,
    onToggleSelection,
  } = props;
  const rowMenuEntries = useArtifactRowMenuEntries({
    nodeId,
    nodeName,
    canMutate,
    renameBusy,
    onStartRename,
    onPerformDelete,
  });
  const touch = useArtifactTreeSurface()?.revealRowControls ?? false;

  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      aria-selected={isActive}
      aria-expanded={hasChildren ? expanded : undefined}
      className={cn("relative", gapAbove && "pt-0.5")}
    >
      <TreeRowGuides depth={depth} />
      <SidebarReparentRowDropWrapper
        epicId={epicId}
        viewTabId={tabId}
        nodeId={nodeId}
        panelId="artifacts"
        contextMenu={
          !isRenaming && !selectionMode ? (
            <ContextMenuContent>
              <SidebarContextMenuItems entries={rowMenuEntries} />
            </ContextMenuContent>
          ) : null
        }
        pressOpensMenu={touch}
      >
        {isRenaming ? (
          <ArtifactRenameRow
            depth={depth}
            Icon={Icon}
            artifactIconColorMode={artifactIconColorMode}
            iconStyle={iconStyle}
            renameInputRef={renameInputRef}
            renameValue={renameValue}
            onRenameValueChange={onRenameValueChange}
            onBlur={onCommitRename}
            onKeyDown={onRenameKeyDown}
            nodeName={nodeName}
            nodeId={nodeId}
            unreadMarkerVariant={unreadMarkerVariant}
          />
        ) : (
          <ArtifactRowButton
            epicId={epicId}
            viewTabId={tabId}
            nodeId={nodeId}
            nodeName={nodeName}
            artifactType={artifactType}
            depth={depth}
            isActive={isActive}
            canEdit={canEdit}
            showAdd={showAdd}
            openableType={openableType}
            hasChildren={hasChildren}
            expanded={expanded}
            onToggle={onToggle}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            Icon={Icon}
            artifactIconColorMode={artifactIconColorMode}
            iconStyle={iconStyle}
            statusValue={statusValue}
            showStatusDot={showStatusDot}
            unreadMarkerVariant={unreadMarkerVariant}
            selectionMode={selectionMode}
            isSelected={isSelected}
            onToggleSelection={onToggleSelection}
          />
        )}

        {showAdd && !isRenaming && !selectionMode ? (
          <ArtifactAddChildButton
            nodeId={nodeId}
            canMutate={canMutate}
            addChildIsPending={addChildIsPending}
            isDisconnected={isDisconnected}
            onAdd={onAddChild}
          />
        ) : null}

        {!isRenaming && !selectionMode ? (
          <ArtifactMoreMenu
            nodeId={nodeId}
            nodeName={nodeName}
            entries={rowMenuEntries}
            drawn={!touch}
          />
        ) : null}
      </SidebarReparentRowDropWrapper>
      {renderDeleteDialog ? (
        <LazySidebarConfirmDialog
          blockedReason={null}
          open={confirmDeleteOpen}
          onOpenChange={onConfirmDeleteOpenChange}
          title={`Delete ${artifactType} “${nodeName}”?`}
          description={deleteDisclosure.description}
          cascadeSummary={deleteDisclosure.cascadeSummary}
          cascadeNestedUnder={deleteDisclosure.cascadeNestedUnder}
          actionLabel="Delete"
          isPending={deletePending}
          onConfirm={onConfirmDelete}
        />
      ) : null}
    </div>
  );
}

function SidebarRowCheckbox(props: {
  readonly inputId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}) {
  const { inputId, nodeId, nodeName, isSelected, onToggleSelection } = props;
  return (
    <span className="relative flex size-4 shrink-0">
      <input
        id={inputId}
        type="checkbox"
        checked={isSelected}
        aria-label={`Select ${nodeName}`}
        data-testid={`epic-sidebar-select-${nodeId}`}
        className="peer absolute inset-0 m-0 size-4 cursor-pointer opacity-0"
        onChange={() => {
          onToggleSelection(nodeId);
        }}
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none flex size-4 items-center justify-center rounded-sm border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
          isSelected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border bg-background text-transparent peer-hover:border-foreground",
        )}
      >
        <Check className="size-3" />
      </span>
    </span>
  );
}

interface ArtifactRenameRowProps {
  readonly depth: number;
  readonly Icon: LucideIcon;
  readonly artifactIconColorMode: "byType" | "none";
  readonly iconStyle: { color: string | undefined } | undefined;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly renameValue: string;
  readonly onRenameValueChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly nodeName: string;
  readonly nodeId: string;
  readonly unreadMarkerVariant: ArtifactUnreadMarkerVariant | null;
}

function ArtifactRenameRow(props: ArtifactRenameRowProps) {
  const {
    depth,
    Icon,
    artifactIconColorMode,
    iconStyle,
    renameInputRef,
    renameValue,
    onRenameValueChange,
    onBlur,
    onKeyDown,
    nodeName,
    nodeId,
    unreadMarkerVariant,
  } = props;
  return (
    <div
      data-sidebar-node-id={nodeId}
      className={cn(
        "flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2",
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
      )}
      style={{
        paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
      }}
    >
      <TreeChevronSpacer />
      <ArtifactUnreadMarker nodeId={nodeId} variant={unreadMarkerVariant} />
      <ArtifactNodeIcon
        Icon={Icon}
        artifactIconColorMode={artifactIconColorMode}
        iconStyle={iconStyle}
      />
      <input
        ref={renameInputRef}
        value={renameValue}
        onChange={(e) => {
          onRenameValueChange(e.target.value);
        }}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1 border-0 bg-transparent text-ui-sm text-foreground outline-none focus:ring-1 focus:ring-ring rounded px-1"
        aria-label={`Rename ${nodeName}`}
        data-testid={`epic-sidebar-rename-input-${nodeId}`}
      />
    </div>
  );
}

interface ArtifactRowButtonProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly artifactType: EpicNodeKind;
  readonly depth: number;
  readonly isActive: boolean;
  readonly canEdit: boolean;
  readonly showAdd: boolean;
  readonly openableType: OpenableEpicNodeKind | null;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly Icon: LucideIcon;
  readonly artifactIconColorMode: "byType" | "none";
  readonly iconStyle: { color: string | undefined } | undefined;
  readonly statusValue: number | null;
  readonly showStatusDot: boolean;
  readonly unreadMarkerVariant: ArtifactUnreadMarkerVariant | null;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}

function ArtifactRowButton(props: ArtifactRowButtonProps) {
  const {
    epicId,
    viewTabId,
    nodeId,
    nodeName,
    artifactType,
    depth,
    isActive,
    canEdit,
    showAdd,
    openableType,
    hasChildren,
    expanded,
    onToggle,
    onClick,
    onDoubleClick,
    Icon,
    artifactIconColorMode,
    iconStyle,
    statusValue,
    showStatusDot,
    unreadMarkerVariant,
    selectionMode,
    isSelected,
    onToggleSelection,
  } = props;
  // Session host, as above: the drag payload names the host the dropped tile
  // binds to.
  const activeHostId = useEpicSessionHostId();
  const dragData = useMemo<EpicCanvasSidebarNodeDragData | null>(
    () =>
      activeHostId === null
        ? null
        : {
            kind: SIDEBAR_NODE_DND_TYPE,
            epicId,
            viewTabId,
            hostId: activeHostId,
            nodeId,
            ownerUserId: null,
            chatRow: false,
            mentionOnly: false,
            rowKind: null,
            title: null,
          },
    [activeHostId, epicId, nodeId, viewTabId],
  );
  const dragDisabled = useDragSourceDisabled();
  const parentBusy = useWriteFieldBusy(useOpenEpicHandle(), "reparent", nodeId);
  const {
    attributes,
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getPaneScopedDndId(viewTabId, getSidebarNodeDragId(nodeId)),
    disabled:
      dragDisabled ||
      parentBusy ||
      selectionMode ||
      openableType === null ||
      dragData === null,
    data: dragData ?? undefined,
  });
  // The drag source stays mounted while the list scrolls under the drag: its
  // pointer listeners are on this button.
  useOverlayAnchorHold(isDragging);
  const selectionChevronToggle = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      event.preventDefault();
      onToggle(event);
    },
    [onToggle],
  );

  const revealed = useArtifactTreeSurface()?.revealRowControls ?? false;
  const rowClassName = artifactRowClassName({
    isDragging,
    padRightClass: nodePadRightClass(
      selectionMode ? false : canEdit,
      selectionMode ? false : showAdd,
      revealed,
    ),
    selectionMode,
    isActive,
  });
  const selectionInputId = `epic-sidebar-select-input-${nodeId}`;

  if (selectionMode) {
    return (
      <label
        htmlFor={selectionInputId}
        ref={dragRef}
        data-testid={`epic-sidebar-item-${nodeId}`}
        data-sidebar-node-id={nodeId}
        data-artifact-type={artifactType}
        className={rowClassName}
        style={{
          paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
        }}
      >
        <ArtifactRowView
          nodeId={nodeId}
          nodeName={nodeName}
          hasChildren={hasChildren}
          expanded={expanded}
          onToggle={selectionChevronToggle}
          fingerChevron={revealed}
          selection={
            <SidebarRowCheckbox
              inputId={selectionInputId}
              nodeId={nodeId}
              nodeName={nodeName}
              isSelected={isSelected}
              onToggleSelection={onToggleSelection}
            />
          }
          Icon={Icon}
          artifactIconColorMode={artifactIconColorMode}
          iconStyle={iconStyle}
          statusValue={statusValue}
          showStatusDot={showStatusDot}
          unreadMarkerVariant={unreadMarkerVariant}
        />
      </label>
    );
  }

  return (
    <button
      ref={dragRef}
      {...attributes}
      {...listeners}
      // dnd-kit marks a row whose drag is off (always, on touch) as
      // aria-disabled, which a screen reader reads as the row's own state;
      // the row still opens.
      aria-disabled={undefined}
      type="button"
      data-testid={`epic-sidebar-item-${nodeId}`}
      data-sidebar-node-id={nodeId}
      data-artifact-type={artifactType}
      className={rowClassName}
      style={{
        paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
      }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <ArtifactRowView
        nodeId={nodeId}
        nodeName={nodeName}
        hasChildren={hasChildren}
        expanded={expanded}
        onToggle={onToggle}
        fingerChevron={revealed}
        selection={null}
        Icon={Icon}
        artifactIconColorMode={artifactIconColorMode}
        iconStyle={iconStyle}
        statusValue={statusValue}
        showStatusDot={showStatusDot}
        unreadMarkerVariant={unreadMarkerVariant}
      />
    </button>
  );
}

interface ArtifactAddChildButtonProps {
  readonly nodeId: string;
  readonly canMutate: boolean;
  readonly addChildIsPending: boolean;
  readonly isDisconnected: boolean;
  readonly onAdd: (type: EpicNodeKind) => void;
}

function ArtifactAddChildButton(props: ArtifactAddChildButtonProps) {
  const { nodeId, canMutate, addChildIsPending, isDisconnected, onAdd } = props;
  const disabled = !canMutate || addChildIsPending;
  const disabledTooltip = isDisconnected ? "Reconnect to make changes." : null;
  const revealed = useArtifactTreeSurface()?.revealRowControls ?? false;
  const { ariaDisabled, nativeDisabled } = resolveDisabledPresentation(
    disabled,
    disabledTooltip,
  );
  const {
    mounted,
    open,
    setOpen,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(disabled);
  const onCloseAutoFocus = useMenuAnchorHold(open);
  const dropdownTriggerProps = disabled
    ? {}
    : {
        ...triggerIdProps,
        "aria-haspopup": "menu" as const,
        "aria-expanded": open,
        "data-state": open ? "open" : "closed",
        "data-slot": "dropdown-menu-trigger",
        onPointerDown,
        onKeyDown,
        onClick,
      };
  const trigger = (
    <Button
      ref={triggerRef}
      type="button"
      variant="ghost"
      size={rowControlSize(revealed)}
      // Its own hit area, not the phone shell's 44px one, which would reach
      // into the rows above and below.
      data-own-hit-area={revealed ? "" : undefined}
      {...dropdownTriggerProps}
      aria-label="Add child artifact"
      aria-disabled={ariaDisabled ? true : undefined}
      data-testid={`epic-sidebar-add-${nodeId}`}
      className={cn(
        "absolute top-1/2 -translate-y-1/2",
        rowSecondControlClass(revealed),
        ARIA_DISABLED_TRIGGER_CLASS,
        rowAddControlRevealClass(addChildIsPending, revealed),
      )}
      disabled={nativeDisabled}
    >
      {addChildIsPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : (
        <Plus className="size-3" />
      )}
    </Button>
  );
  if (disabled) {
    if (disabledTooltip === null) return trigger;
    return (
      <LazySidebarTooltipWrapper
        label={disabledTooltip}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {trigger}
      </LazySidebarTooltipWrapper>
    );
  }
  if (!mounted) return trigger;
  return (
    <AddNodeDropdown
      open={open}
      onOpenChange={setOpen}
      menuPlacement="row"
      menuTestId={`epic-sidebar-add-menu-${nodeId}`}
      itemTestId={(t) => `epic-sidebar-add-${t}-${nodeId}`}
      onAdd={onAdd}
      excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
      disabledTypes={undefined}
      disabled={false}
      disabledTooltip={disabledTooltip}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {trigger}
    </AddNodeDropdown>
  );
}

function ArtifactMoreMenu(props: {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
  readonly drawn: boolean;
}) {
  const { nodeId, nodeName, entries } = props;
  return (
    <SidebarRowMoreMenu
      nodeId={nodeId}
      label={`Artifact actions for ${nodeName}`}
      entries={entries}
      drawn={
        props.drawn
          ? {
              size: rowControlSize(false),
              className:
                "absolute right-1 top-1/2 -translate-y-1/2 transition-opacity opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100",
            }
          : null
      }
    />
  );
}
