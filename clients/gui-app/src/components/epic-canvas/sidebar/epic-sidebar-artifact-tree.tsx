import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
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
  isMarkdownArtifactKind,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import { ArtifactShareDialog } from "@/components/epic-canvas/artifact-share/artifact-share-dialog";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveMenuDisabledPresentation,
} from "@/lib/disabled-presentation";
import {
  ADDABLE_TYPES,
  ARTIFACT_PANEL_EXCLUDED_TYPES,
} from "@/components/epic-canvas/add-node-options";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import { useWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { requestArtifactEditorFocus } from "@/lib/artifacts/pending-editor-focus";
import {
  holdCreatedArtifact,
  ProjectedOpenCancelRegistry,
  openProjectedSidebarNodeInTabWhenAvailable,
  type CreatedArtifactPublication,
} from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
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
import { SidebarDialogMount } from "@/components/epic-canvas/sidebar/lazy-sidebar-confirm-dialog";
import { LazySidebarTooltipWrapper } from "@/components/epic-canvas/sidebar/lazy-sidebar-hover";
import {
  useAcknowledgedRootCreatePending,
  useArtifactSort,
  useLocalRootCreatePending,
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
import { useSidebarNodeRevealRequest } from "@/stores/epics/sidebar-node-reveal-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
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
  useId,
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
} from "./artifact-row-view";
import {
  useArtifactRowHeight,
  useArtifactTreeSurface,
} from "./artifact-tree-surface";
import { mergeForcedExpanded } from "./epic-sidebar-filter";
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
import { useShallow } from "zustand/react/shallow";
import { useEpicStore } from "@/hooks/use-epic-store";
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
  EpicTreeNodeType,
  TreeSlice,
} from "@/stores/epics/open-epic/types";
import { SidebarRowMoreMenuFrame } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { useSidebarRowDropdownMount } from "@/components/epic-canvas/sidebar/use-sidebar-row-dropdown-mount";
import { useArtifactRenameDelete } from "@/components/epic-canvas/sidebar/use-artifact-rename-delete";
import {
  ArtifactRowMenuItems,
  type ArtifactRowMenuInput,
} from "@/components/epic-canvas/sidebar/artifact-row-menu-items";
import {
  ArtifactRowExport,
  type ArtifactRowExportAction,
} from "@/components/epic-canvas/artifact-row-export";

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
const NO_PENDING_CHILDREN: ReadonlyMap<string, string> = new Map();

/** The gap above a row that is not its group's first, in rem. */
const ARTIFACT_ROW_GAP_REM = 0.125;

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
 * The parts of a row's tree node that the row RENDERS. Deliberately not the
 * whole `TreeNode`: that carries `updatedAt`, which the host stamps on every
 * body write, so `useEpicTreeNode` handed the row a new object ~4/s and
 * re-rendered it (and its whole unmemoized chrome subtree) for a field it does
 * not display.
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
          count={row.memberIds.length}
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

export function EmptyArtifacts() {
  return (
    <SidebarPanelEmptyState
      icon={FileText}
      title="No artifacts yet."
      description={null}
      action={null}
      testId="epic-artifact-sidebar-empty"
    />
  );
}

// Panel body composes sort/expansion/selection/pending-create hooks in
// a stable order; child row complexity is isolated below.
// eslint-disable-next-line complexity
export function ArtifactTreePanelBody(props: ArtifactTreePanelBodyProps) {
  const { epicId, tabId } = props;
  const panelId: RootCreatePanelId = "artifacts";
  const sort = useArtifactSort(epicId);
  const comparator = useMemo<NodeComparator | null>(
    () => (isDefaultSort(sort) ? null : makeNodeComparator(sort)),
    [sort],
  );
  const rootIds = usePanelRootIds(comparator);
  const tree = useEpicTreeIndex();
  const rootFolderPaths = useRootArtifactFolderPaths();
  const revealRequest = useSidebarNodeRevealRequest(tabId);
  const ancestorIdsOfReveal = useAncestorIds(revealRequest?.nodeId ?? null);
  const folderKeysOfReveal = useArtifactFolderKeysOf(
    revealRequest?.nodeId ?? null,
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
      ancestorIdsOfActive,
      ancestorIdsOfReveal,
    );
    const folderKeys = [...folderKeysOfActive, ...folderKeysOfReveal];
    if (folderKeys.length === 0) return ancestors;
    return new Set([...ancestors, ...folderKeys]);
  }, [
    ancestorIdsOfActive,
    ancestorIdsOfReveal,
    folderKeysOfActive,
    folderKeysOfReveal,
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
  const rowHeight = useArtifactRowHeight();
  const virtualRows = useMemo(
    () =>
      rows.map((row): PanelVirtualRow => ({
        key: row.key,
        nodeId: row.kind === "artifact" ? row.nodeId : null,
        // Every mounted row is measured, so this only places rows not drawn
        // yet. It is their drawn height at every UI font size, and a jump into
        // them lands where they are painted.
        estimate:
          (rowHeight.rem + (row.gapAbove ? ARTIFACT_ROW_GAP_REM : 0)) * remPx,
        content: renderArtifactTreeRow(row, rowContext),
      })),
    [remPx, rowContext, rowHeight, rows],
  );
  const showEmptyState = rootIds.length === 0 && pendingRoots.length === 0;

  let panelContent: ReactNode;
  if (showEmptyState) {
    panelContent = (
      <div className="flex h-full flex-col">
        <EmptyArtifacts />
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
          // Its rows mark no title for the list to move focus to.
          ownsFocus={false}
          revealActive
          arrange={arrangeArtifactTree}
          regionRef={null}
        />
      </EpicViewTabContext>
    );
  }

  return (
    <ArtifactPanelSearchShell epicId={epicId} tabId={tabId}>
      {panelContent}
    </ArtifactPanelSearchShell>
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
  readonly count: number;
  readonly onToggleExpanded: (id: string, expanded: boolean) => void;
}

/**
 * A plain folder that loose artifacts sit in. It only opens and closes: it is
 * not an artifact, so it has no tile, menu, rename, delete, drag or selection
 * checkbox, and a drop on it moves nothing (it opens, so a drag can reach the
 * rows inside).
 */
export const ArtifactFolderRow = memo(function ArtifactFolderRow(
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
  const revealed = useArtifactTreeSurface()?.revealRowControls ?? false;
  const rowHeight = useArtifactRowHeight();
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
  const count = props.count;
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
            heightClass: rowHeight.className,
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

export function PendingCreateRow(props: {
  readonly depth: number;
  readonly gapAbove: boolean;
  readonly name: string;
}) {
  const { depth, name } = props;
  const rowHeight = useArtifactRowHeight();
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
        className={cn(
          "flex items-center gap-1.5 rounded-md px-2 text-ui-sm text-muted-foreground",
          rowHeight.className,
        )}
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
  readonly renameAvailable?: boolean;
  readonly isDisconnected: boolean;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
  readonly onToggleExpanded: (id: string, expanded: boolean) => void;
  readonly onEnsureExpanded: (id: string) => void;
  readonly onChildCreated?: (parentId: string, artifactId: string) => void;
  readonly onPendingChildChange: (
    parentId: string,
    name: string | null,
  ) => void;
}

interface ArtifactSidebarRowFacts {
  readonly title: string;
  readonly renameBaseline?: LaneWriteBaseline;
  readonly kind: EpicNodeKind;
  readonly status: number | null;
  readonly fileLayout: boolean;
  readonly fileViewer: ArtifactFileViewer | null;
}

const ArtifactNode = memo(function ArtifactNode(props: ArtifactNodeProps) {
  const node = useArtifactRowNode(props.nodeId);
  const status = useEpicArtifactStatus(props.nodeId);
  const fileLayout = useEpicStore(
    (state) => state.artifacts.byId[props.nodeId]?.layout === "file",
  );
  const fileViewer = useEpicFileArtifactViewer(props.nodeId);
  if (node === null) return null;
  return (
    <ArtifactSidebarRow
      {...props}
      facts={{
        title: node.title,
        kind: node.type,
        status,
        fileLayout,
        fileViewer,
      }}
    />
  );
});

// Tree node renders many independent artifact states (kind / selection /
// expand / drag / status); branches are independent, not reducible nesting.
// eslint-disable-next-line complexity
export const ArtifactSidebarRow = memo(function ArtifactSidebarRow(
  props: ArtifactNodeProps & { readonly facts: ArtifactSidebarRowFacts },
) {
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
    onChildCreated,
    onPendingChildChange,
  } = props;
  const { openTile } = useEpicTileNavigation();
  const epicHandle = useOpenEpicHandle();
  const surface = useArtifactTreeSurface();

  const createArtifact = useEpicCreateArtifact();

  const pendingProjectedOpenCancelRef = useRef<(() => void) | null>(null);
  const [durableOpens] = useState(() => new ProjectedOpenCancelRegistry());
  const [holdForDurableOpen, setHoldForDurableOpen] = useState(false);
  const {
    kind: artifactType,
    title: nodeName,
    status: statusValue,
    fileLayout: isFileLayout,
    fileViewer,
  } = props.facts;

  // The row is held mounted while its child create is pending, so it leaves
  // only when it leaves the tree; the create's row goes with it.
  useEffect(() => {
    const pendingProjectedOpenCancel = pendingProjectedOpenCancelRef;
    return () => {
      pendingProjectedOpenCancel.current?.();
      pendingProjectedOpenCancel.current = null;
      durableOpens.cancelAll();
      onPendingChildChange(nodeId, null);
    };
  }, [durableOpens, nodeId, onPendingChildChange]);

  const {
    isRenaming,
    renameSent,
    renameValue,
    renameHeld,
    setRenameValue,
    renameInputRef,
    startRename,
    commitRename,
    handleRenameKeyDown,
    performDelete,
    deletePending,
    renameBusy,
  } = useArtifactRenameDelete({
    epicId,
    tabId,
    nodeId,
    nodeName,
    canMutate,
    rowBaseline: props.facts.renameBaseline,
  });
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
      publication: CreatedArtifactPublication | null,
      onBeforeOpen: ((node: EpicNodeRef) => void) | null,
    ) => {
      if (publication === null) pendingProjectedOpenCancelRef.current?.();
      const cancel = openProjectedSidebarNodeInTabWhenAvailable({
        epicHandle,
        nodeId: projectedNodeId,
        ...(publication === null ? {} : { publication }),
        fallbackHostId: activeHostId,
        openNode: (nodeRef) => {
          openTile(
            tileIntent(nodeRef, { tabId }, "explicit", "direct_ui"),
            "user",
          );
        },
        onBeforeOpen,
        onOpened: () => {
          if (publication !== null) return;
          pendingProjectedOpenCancelRef.current = null;
          if (onChildCreated !== undefined) return;
          startTransition(() => {
            onPendingChildChange(nodeId, null);
          });
        },
        onUnavailable: () => {
          if (publication !== null) return;
          pendingProjectedOpenCancelRef.current = null;
          startTransition(() => {
            onPendingChildChange(nodeId, null);
          });
        },
        onWaiting: (pending) => {
          if (publication === null) return;
          durableOpens.add(pending);
          setHoldForDurableOpen(true);
        },
        onCleanup: (finished) => {
          durableOpens.delete(finished);
          setHoldForDurableOpen(durableOpens.pending);
        },
      });
      if (publication === null) pendingProjectedOpenCancelRef.current = cancel;
    },
    [
      activeHostId,
      durableOpens,
      epicHandle,
      nodeId,
      onChildCreated,
      onPendingChildChange,
      openTile,
      tabId,
    ],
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
      const mode = epicHandle.store.getState().artifactRecordMode;
      const authority =
        mode?.pair === "state2Read1" ? mode.authorityEpoch : null;
      createArtifact.mutate(
        {
          epicId,
          parentId: nodeId,
          artifactType: type,
          title: DEFAULT_EPIC_NODE_NAMES[type],
        },
        {
          onSuccess: (result) => {
            const publication = holdCreatedArtifact(
              epicHandle,
              authority,
              result.committedSeq,
              {
                artifactId: result.artifactId,
                parentId: nodeId,
                title: DEFAULT_EPIC_NODE_NAMES[type],
              },
            );
            if (publication === null)
              onChildCreated?.(nodeId, result.artifactId);
            else onPendingChildChange(nodeId, null);
            openProjectedChildInTab(result.artifactId, publication, (node) => {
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
      epicHandle,
      epicId,
      nodeId,
      onEnsureExpanded,
      onChildCreated,
      onPendingChildChange,
      openProjectedChildInTab,
    ],
  );

  const addChildIsPending = computeArtifactNodeAddChildPending({
    pendingChildName,
    pendingChildRealId: null,
    createArtifactPending: createArtifact.isPending,
  });
  // The list unmounts a row scrolled out of view. A rename draft, typed or
  // sent, a running delete and a child create in flight all live in
  // this row, so the row stays mounted while any of them lasts.
  useOverlayAnchorHold(
    isRenaming ||
      renameSent ||
      deletePending ||
      addChildIsPending ||
      holdForDurableOpen,
  );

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
      renameBusy={renameBusy || props.renameAvailable === false}
      renameIdentity={props.facts.renameBaseline?.identity ?? null}
      isDisconnected={isDisconnected}
      showAdd={showAdd}
      openableType={openableType}
      Icon={Icon}
      artifactIconColorMode={artifactIconColorMode}
      iconStyle={iconStyle}
      isRenaming={isRenaming}
      renameInputRef={renameInputRef}
      renameValue={renameValue}
      renameHeld={renameHeld}
      onRenameValueChange={setRenameValue}
      onCommitRename={commitRename}
      onRenameKeyDown={handleRenameKeyDown}
      onToggle={handleToggle}
      onClick={rowClick}
      onDoubleClick={rowDoubleClick}
      statusValue={statusValue}
      showStatusDot={showStatusDot}
      addChildIsPending={addChildIsPending}
      deletePending={deletePending}
      onAddChild={performAddChild}
      onStartRename={
        props.renameAvailable === false ? noopRowAction : startRename
      }
      onPerformDelete={performDelete}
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
  readonly renameIdentity: LaneArtifactIdentity | null;
  readonly isDisconnected: boolean;
  readonly showAdd: boolean;
  readonly openableType: OpenableEpicNodeKind | null;
  readonly Icon: LucideIcon;
  readonly artifactIconColorMode: "byType" | "none";
  readonly iconStyle: { color: string | undefined } | undefined;
  readonly isRenaming: boolean;
  readonly renameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly renameValue: string;
  readonly renameHeld: boolean;
  readonly onRenameValueChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onRenameKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onToggle: (event: React.MouseEvent<HTMLSpanElement>) => void;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly statusValue: number | null;
  readonly showStatusDot: boolean;
  readonly addChildIsPending: boolean;
  readonly deletePending: boolean;
  readonly onAddChild: (type: EpicNodeKind) => void;
  readonly onStartRename: () => void;
  readonly onPerformDelete: () => void;
  readonly selectionMode: boolean;
  readonly isSelected: boolean;
  readonly onToggleSelection: (id: string) => void;
}

function ArtifactNodeShell(props: ArtifactNodeShellProps) {
  return (
    <ArtifactRowExport epicId={props.epicId} artifactId={props.nodeId}>
      {(exportArtifacts) => (
        <ArtifactNodeShellContent
          {...props}
          exportArtifacts={exportArtifacts}
        />
      )}
    </ArtifactRowExport>
  );
}

function ArtifactNodeShellContent(
  props: ArtifactNodeShellProps & {
    readonly exportArtifacts: ArtifactRowExportAction;
  },
) {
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
    renameHeld,
    onRenameValueChange,
    onCommitRename,
    onRenameKeyDown,
    onToggle,
    onClick,
    onDoubleClick,
    statusValue,
    showStatusDot,
    addChildIsPending,
    deletePending,
    onAddChild,
    onStartRename,
    onPerformDelete,
    selectionMode,
    isSelected,
    onToggleSelection,
    exportArtifacts,
  } = props;
  const row = useRef<HTMLDivElement | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareOpener, setShareOpener] = useState<HTMLElement | null>(null);
  // The dialog lives in this row, which the list unmounts when it scrolls away.
  useOverlayAnchorHold(shareOpen);
  const menuInput: ArtifactRowMenuInput = {
    epicId,
    nodeId,
    nodeName,
    markdown: isMarkdownArtifactKind(artifactType),
    artifactType,
    canMutate,
    renameBusy,
    renameIdentity: props.renameIdentity,
    exportPending: exportArtifacts.isPending,
    deletePending,
    onExport: exportArtifacts.mutate,
    onShare: () => {
      setShareOpener(
        row.current?.querySelector<HTMLElement>("[data-row-menu-trigger]") ??
          null,
      );
      setShareOpen(true);
    },
    onStartRename,
    onPerformDelete,
  };
  const touch = useArtifactTreeSurface()?.revealRowControls ?? false;
  const showDeleteProgress = deletePending && !addChildIsPending;

  return (
    <div
      ref={row}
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
              <ArtifactRowMenuItems input={menuInput} surface="context" />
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
            readOnly={renameHeld}
            onRenameValueChange={onRenameValueChange}
            onBlur={onCommitRename}
            onKeyDown={onRenameKeyDown}
            nodeName={nodeName}
            nodeId={nodeId}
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
            showDeleteProgress={showDeleteProgress}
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
            selectionMode={selectionMode}
            isSelected={isSelected}
            onToggleSelection={onToggleSelection}
          />
        )}

        {showAdd && !isRenaming && !selectionMode ? (
          <ArtifactAddChildButton
            nodeId={nodeId}
            canMutate={canMutate}
            held={renameHeld}
            addChildIsPending={addChildIsPending}
            isDisconnected={isDisconnected}
            onAdd={onAddChild}
          />
        ) : null}

        {!isRenaming && !selectionMode ? (
          <ArtifactMoreMenu
            nodeId={nodeId}
            nodeName={nodeName}
            menuInput={menuInput}
            drawn={!touch}
            showDeleteProgress={showDeleteProgress}
            showAdd={showAdd}
          />
        ) : null}
      </SidebarReparentRowDropWrapper>
      <SidebarDialogMount open={shareOpen}>
        <ArtifactShareDialog
          epicId={epicId}
          artifactId={nodeId}
          title={nodeName}
          open={shareOpen}
          onOpenChange={setShareOpen}
          returnFocusTo={shareOpener}
        />
      </SidebarDialogMount>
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
          "pointer-events-none flex size-4 items-center justify-center rounded-sm border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50",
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
  readonly readOnly: boolean;
  readonly onRenameValueChange: (value: string) => void;
  readonly onBlur: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly nodeName: string;
  readonly nodeId: string;
}

function ArtifactRenameRow(props: ArtifactRenameRowProps) {
  const {
    depth,
    Icon,
    artifactIconColorMode,
    iconStyle,
    renameInputRef,
    renameValue,
    readOnly,
    onRenameValueChange,
    onBlur,
    onKeyDown,
    nodeName,
    nodeId,
  } = props;
  const rowHeight = useArtifactRowHeight();
  return (
    <div
      data-sidebar-node-id={nodeId}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2",
        rowHeight.className,
        SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
      )}
      style={{
        paddingLeft: `${depth * INDENT_PX + BASE_PAD_LEFT}px`,
      }}
    >
      <TreeChevronSpacer />
      <ArtifactNodeIcon
        Icon={Icon}
        artifactIconColorMode={artifactIconColorMode}
        iconStyle={iconStyle}
      />
      <input
        ref={renameInputRef}
        value={renameValue}
        readOnly={readOnly}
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
  readonly showDeleteProgress: boolean;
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
    showDeleteProgress,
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
  const rowHeight = useArtifactRowHeight();
  const rowClassName = artifactRowClassName({
    heightClass: rowHeight.className,
    isDragging,
    padRightClass:
      !selectionMode && showDeleteProgress
        ? artifactDeleteRowPadding(showAdd, revealed)
        : nodePadRightClass(
            !selectionMode && canEdit,
            !selectionMode && showAdd,
            revealed,
          ),
    selectionMode,
    isActive,
  });
  // Unique per drawn row, not per artifact: two tabs on one task draw the same
  // artifact twice, and a shared id sends one tab's label to the other's box.
  const selectionInputId = useId();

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
      />
    </button>
  );
}

interface ArtifactAddChildButtonProps {
  readonly nodeId: string;
  readonly canMutate: boolean;
  /** The row is read through an index that cannot take a write now. */
  readonly held: boolean;
  readonly addChildIsPending: boolean;
  readonly isDisconnected: boolean;
  readonly onAdd: (type: EpicNodeKind) => void;
}

function ArtifactAddChildButton(props: ArtifactAddChildButtonProps) {
  const { nodeId, canMutate, held, addChildIsPending, isDisconnected, onAdd } =
    props;
  const disabled = !canMutate || addChildIsPending;
  // Held, the button keeps its focus and a menu that is already open, and
  // neither opens nor adds anything.
  const holdsMenu = held && !isDisconnected && !addChildIsPending;
  const disabledTooltip = isDisconnected ? "Reconnect to make changes." : null;
  const revealed = useArtifactTreeSurface()?.revealRowControls ?? false;
  const { closesMenu, ariaDisabled, nativeDisabled } =
    resolveMenuDisabledPresentation(disabled, holdsMenu, disabledTooltip);
  const {
    mounted,
    open,
    setOpen,
    triggerIdProps,
    triggerRef,
    onPointerDown,
    onKeyDown,
    onClick,
  } = useSidebarRowDropdownMount(closesMenu);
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
      size="icon-xs"
      // Its own hit area, not the phone shell's 44px one, which would reach
      // into the rows above and below.
      data-own-hit-area={revealed ? "" : undefined}
      {...dropdownTriggerProps}
      aria-label="Add child artifact"
      aria-disabled={ariaDisabled}
      data-testid={`epic-sidebar-add-${nodeId}`}
      className={cn(
        "absolute",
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
  if (closesMenu) {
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
      onOpenChange={(next) => setOpen(next && !holdsMenu)}
      menuPlacement="row"
      menuTestId={`epic-sidebar-add-menu-${nodeId}`}
      itemTestId={(t) => `epic-sidebar-add-${t}-${nodeId}`}
      onAdd={onAdd}
      excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
      disabledTypes={holdsMenu ? ADDABLE_TYPES : undefined}
      disabled={false}
      disabledTooltip={disabledTooltip}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {trigger}
    </AddNodeDropdown>
  );
}

function artifactDeleteRowPadding(showAdd: boolean, touch: boolean): string {
  if (!showAdd) return "pr-8";
  return touch ? "pr-16" : "pr-14";
}

function ArtifactMoreMenu(props: {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly menuInput: ArtifactRowMenuInput;
  readonly drawn: boolean;
  readonly showDeleteProgress: boolean;
  readonly showAdd: boolean;
}) {
  const { nodeId, nodeName, menuInput, drawn, showDeleteProgress } = props;
  const progress = showDeleteProgress ? (
    <AgentSpinningDots
      className={undefined}
      testId={`epic-sidebar-delete-progress-${nodeId}`}
      variant={undefined}
    />
  ) : undefined;
  return (
    <>
      <SidebarRowMoreMenuFrame
        nodeId={nodeId}
        label={`Artifact actions for ${nodeName}`}
        drawn={
          drawn
            ? {
                size: rowControlSize(false),
                className: cn(
                  "absolute right-1 top-1/2 -translate-y-1/2 transition-opacity",
                  showDeleteProgress
                    ? "opacity-100"
                    : "opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100",
                ),
              }
            : null
        }
        progress={progress}
      >
        <ArtifactRowMenuItems input={menuInput} surface="dropdown" />
      </SidebarRowMoreMenuFrame>
      <span className="sr-only" role="status">
        {showDeleteProgress ? `Deleting ${nodeName}` : null}
      </span>
      {!drawn && showDeleteProgress ? (
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 flex w-6 items-center justify-center",
            props.showAdd ? "right-9" : "right-1",
          )}
        >
          {progress}
        </span>
      ) : null}
    </>
  );
}
