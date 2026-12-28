import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import {
  type ArtifactPageAnswer,
  useFirstArtifactPage,
} from "../first-artifacts";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import {
  canonicalIndexLevelKey,
  indexCanAnswerLanding,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type { SidebarIndexTree } from "./artifact-index-selection-context";
import { useRefreshArtifactMembership } from "@/hooks/epic/use-refresh-artifact-membership";
import { useFirstChatPending } from "@/components/epic-canvas/first-chat-pending";
import {
  useSnapshotLoading,
  useSnapshotShown,
} from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";
import {
  ArtifactIndexAcquiringContext,
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  FirstArtifactPageContext,
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
} from "./artifact-index-selection-context";
import { ArtifactIndexSelectionProvider } from "./artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "./artifact-index-tree-panel";
import { IndexedBulkDeleteRequestContext } from "./indexed-bulk-delete-request";
import { IndexedBulkDeleteScope } from "./indexed-bulk-delete-scope";
import { IndexedBulkExportActions } from "./indexed-bulk-export-actions";
import { ArtifactAttentionCount } from "@/components/task-bots/task-panel/task-attention-scope";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { applyAccountWrite } from "@/lib/persist/preference-storage";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import {
  BotsRailAdd,
  BotsRailBody,
  WaitingBotsRail,
  BotsRailCount,
} from "@/components/task-bots/task-panel/task-rail-bodies";
/**
 * This is the main orchestrator that composes extracted sub-components:
 * - epic-sidebar-header.tsx: header with collapse/drag
 * - epic-sidebar-chat-tree.tsx: chat panel tree
 * - epic-sidebar-artifact-tree.tsx: artifact panel tree
 * - epic-sidebar-context-menu.tsx: right-click menu
 * - epic-terminal-sidebar.tsx: raw terminals (pre-extracted)
 * - epic-sidebar-footer.tsx: footer placeholder
 */
import { useDroppable } from "@dnd-kit/core";
import {
  leftPanelIdForRailRegion,
  railRegionForLeftPanelId,
  railStackMembersFor,
  visibleRailPanelIds,
  type RailEntry,
} from "@/lib/layout/rail";
import {
  getLeftPanelBodyDropId,
  getPaneScopedDndId,
  getSidebarReparentPanelDropId,
  LEFT_PANEL_RAIL_ITEM_DND_TYPE,
  railDragCarry,
  type EpicCanvasDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  railStackJoin,
  type RailStackJoin,
} from "@/lib/layout/layout-arrangement";
import {
  useEpicDndStore,
  useSidebarReparentRootActive,
} from "@/components/epic-canvas/dnd/dnd-store";
import {
  isLeftPanelVisible,
  LEFT_PANEL_DEFINITIONS,
  resolveDisplayedPanelId,
  retainDisplayedPrPanel,
  type LeftPanelAvailabilityContext,
  type LeftPanelMetadataDefinition,
  type LeftPanelSlotProps,
} from "@/components/epic-canvas/sidebar/left-panel-registry";
import {
  TerminalsPanelActions,
  TerminalsPanelBody,
} from "@/components/epic-canvas/sidebar/epic-terminal-sidebar";
import { ArtifactSortMenu } from "@/components/epic-canvas/sidebar/epic-sidebar-sort-menu";
import { DeletedArtifactsOpenMenuItem } from "@/components/epic-canvas/deleted-artifacts/deleted-artifacts-open-menu-item";
import { FileTreeWorkspacePicker } from "@/components/epic-canvas/sidebar/file-tree-workspace-picker";
import { FileTreePanelBodyForWorkspace } from "@/components/epic-canvas/sidebar/epic-sidebar-file-tree";
import { WorkspacePickerWithOpener } from "@/components/worktree/workspace-picker-with-opener";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useSurfaceHostClient,
  useSurfaceHostPin,
  useTabSurfaceKey,
  type SurfaceHostPin,
} from "@/hooks/host/use-surface-host-pin";
import { isBrowsable } from "@/lib/worktree/worktree-row-browsable";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useDeletedArtifactsAvailable } from "@/hooks/epic/use-deleted-artifacts-available";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  describeBlockedChatWrites,
  readChatWriteRoute,
  resolveChatWriteRoute,
  useChatsByIdForWriteRoute,
} from "@/hooks/epic/use-chat-write-route";
import { requestArtifactEditorFocus } from "@/lib/artifacts/pending-editor-focus";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { type EpicNodeRef } from "@/stores/epics/canvas/types";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { EMPTY_CANVAS } from "@/stores/epics/canvas/canvas-state";
import { LeftPanelSectionHeader } from "@/components/epic-canvas/sidebar/epic-sidebar-header";
import { BotsRailFilter } from "@/components/task-bots/task-panel/task-panel-bots-filter";
import {
  EmptyArtifacts,
  ArtifactTreePanelBody,
} from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { artifactFolderKeysIn } from "@/components/epic-canvas/sidebar/artifact-tree-rows";
import { SharingPanel } from "@/components/epic-canvas/panels/epic-sharing/panel";
import {
  useNewTaskHandoff,
  useTaskAwaitingFirstSession,
} from "@/stores/epics/use-new-task-handoff";
import { SnapshotGate } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";

import {
  ADDABLE_TYPES,
  ARTIFACT_PANEL_EXCLUDED_TYPES,
} from "@/components/epic-canvas/add-node-options";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import {
  botDeleteBlock,
  describeBotDeleteBlock,
} from "@/lib/task-bots/bot-delete-guard";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { OpeningList } from "@/components/task-bots/task-panel/task-panel-parts";
import { ArtifactsPanelSkeleton } from "@/components/epic-canvas/skeletons/artifacts-panel-skeleton";
import { CommentsPanelSkeleton } from "@/components/epic-canvas/skeletons/comments-panel-skeleton";
import { FileTreePanelSkeleton } from "@/components/epic-canvas/skeletons/file-tree-panel-skeleton";
import { TerminalsPanelSkeleton } from "@/components/epic-canvas/skeletons/terminals-panel-skeleton";
import { CommentSidebarPanel } from "@/components/comments";
import { Sidebar } from "@/components/ui/sidebar";
import { DropLine } from "@/components/ui/drop-line";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DEFAULT_LEFT_PANEL_ID,
  useMainPanelCollapsed,
  useActiveLeftPanelId,
  useAcknowledgedRootCreatePending,
  useArtifactTypeFilter,
  useCommentsPanelRevealed,
  useEpicLeftPanelStore,
  useLocalRootCreatePending,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import { type LeftPanelId, type RailPanelId } from "@/lib/left-panel-ids";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import { useOpenPanelSearch } from "@/components/epic-canvas/sidebar/use-open-panel-search";
import {
  useLayoutRail,
  usePanelVisibilityOverrides,
} from "@/lib/layout/rail-view";
import {
  selectPrScopeHasItems,
  usePrPresenceStore,
} from "@/stores/epics/pr-presence-store";
import {
  useFileTreeStore,
  useSelectedFileTreeWorkspace,
} from "@/stores/file-tree/file-tree-store";
import {
  clearFileTreeRevealRequest,
  useFileTreeRevealRequest,
} from "@/stores/file-tree/file-tree-reveal-store";
import { planFileTreeRevealRouting } from "@/components/epic-canvas/sidebar/file-tree-reveal-routing";
import {
  useEpicSidebarEffectiveExpanded,
  useEpicSidebarExpansionStore,
} from "@/stores/epics/epic-sidebar-expansion-store";
import {
  findOpenArtifactInTab,
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  useAncestorIds,
  useEpicArtifactRecords,
  useEpicConnectionStatus,
  useEpicPermissionRole,
  useEpicSnapshotMeta,
  useEpicTreeIndex,
  useRootIds,
  type EpicTreeRecord,
} from "@/lib/epic-selectors";
import {
  ARTIFACT_DELETE_WAITING_FOR_LIST,
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { useHasOpenCommentThread } from "@/hooks/comments/use-frame-comment-threads";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  projectionDisplaysArtifactRecords,
  projectionHasCurrentArtifactMembership,
} from "@/lib/registries/artifact-index-seam";
import { artifactSubtreeIds } from "@/stores/epics/open-epic/artifact-record";
import { captureDeleteConfirmation } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import { isEditableRole, mutationDisabledHint } from "@/lib/epic-permissions";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveMenuDisabledPresentation,
} from "@/lib/disabled-presentation";
import { displayTitle } from "@/lib/display-title";
import { useEpicDeleteChatInBatch } from "@/hooks/epic/use-epic-chat-mutations";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { sidebarBulkDeleteCopy } from "./sidebar-bulk-delete-copy";

import { subscribeRecordWriteRouting } from "@/lib/host/owner-gone-write-routing";

import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import {
  useEpicCreateArtifact,
  useEpicDeleteArtifactInBatch,
} from "@/hooks/epic/use-epic-node-mutations";
import {
  DEFAULT_EPIC_NODE_NAMES,
  isCreatableArtifactKind,
  isMarkdownArtifactKind,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";
import { usePanelHeaderSearchQuery } from "@/stores/epics/panel-header-search-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import { cn } from "@/lib/utils";
import {
  CopyMinus,
  Download,
  FolderOpen,
  ListChecks,
  MessageSquareText,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { GitDiffPanelBodyLive } from "@/components/epic-canvas/git-diff/git-diff-panel-body-live";
import {
  GitDiffPanelActions,
  GitDiffPanelRefreshProvider,
} from "@/components/epic-canvas/git-diff/git-diff-panel-actions";
import { PrPanelBody } from "@/components/epic-canvas/pr/pr-panel-body";
import { LinkTargetProvider } from "@/lib/links/link-target-provider";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Fragment,
  useRef,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useState,
  useCallback,
  type ComponentType,
  type ReactNode,
} from "react";
import { SplitResizeHandle } from "@/components/epic-canvas/canvas/resize-handle";
import {
  isSidebarBulkSelectionPanelId,
  sidebarBulkDeleteIds,
  sidebarBulkDeleteSelectedRows,
  sidebarBulkDeleteSelectionOrder,
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
  type SidebarBulkSelectionValue,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import { FileTreeWorkspacesUnavailable } from "@/components/epic-canvas/sidebar/file-tree-workspaces-unavailable";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  classifyBindingsFailure,
  type BindingsFailure,
} from "@/lib/worktree/bindings-failure";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  BrowsersPanelActions,
  BrowsersPanelAdd,
  BrowsersPanelBody,
} from "@/components/epic-canvas/sidebar/epic-browser-sidebar";
import {
  SimulatorsPanelActions,
  SimulatorsPanelBody,
} from "@/components/epic-canvas/sidebar/epic-simulators-panel";
import { useSimulatorPanelAvailability } from "@/components/epic-canvas/sidebar/use-simulator-panel-availability";
import {
  useColumnOverlayPlacement,
  useHeaderMenuPlacement,
} from "@/components/layout/column-edge-context";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
const ARTIFACTS_PANEL_SKELETON = <ArtifactsPanelSkeleton />;
const COMMENTS_PANEL_SKELETON = <CommentsPanelSkeleton />;
const FILE_TREE_PANEL_SKELETON = <FileTreePanelSkeleton />;
const TERMINALS_PANEL_SKELETON = <TerminalsPanelSkeleton />;
const GENERIC_PANEL_SKELETON = <GenericPanelSkeleton />;

interface FileTreeWorkspaceSelection {
  readonly hostId: string | null;
  readonly selectedWorkspacePath: string | null;
  readonly setSelectedWorkspacePath: (workspacePath: string) => void;
  /**
   * The browsable roots the picker offers, in picker order. Empty while the
   * bindings read has not answered - `rootsResolved` tells the two apart.
   */
  readonly workspaceRoots: ReadonlyArray<string>;
  /** True once the bindings read has answered (with roots or without). */
  readonly rootsResolved: boolean;
  /**
   * Non-null when the bindings read FAILED, as opposed to answering with no
   * browsable roots. Both leave `selectedWorkspacePath` null, and the panel
   * must not tell the same story about them.
   */
  readonly failure: BindingsFailure | null;
  /**
   * Re-runs the bindings read. The panel's only recovery: host-scoped queries
   * disable retry, polling and focus/reconnect refetch, so an errored read
   * stays errored until something asks again.
   */
  readonly retry: () => Promise<void>;
}

function useFileTreeWorkspaceSelection(
  epicId: string,
  hostId: string | null,
  queryEnabled: boolean,
): FileTreeWorkspaceSelection {
  const client = useSurfaceHostClient(hostId);
  const workspacesQuery = useWorktreeListBindingsForEpicForClient({
    client,
    epicId,
    enabled: queryEnabled,
  });
  const storedWorkspacePath = useSelectedFileTreeWorkspace(epicId, hostId);
  const setSelectedWorkspace = useFileTreeStore((s) => s.setSelectedWorkspace);
  const workspaceRoots = useMemo<ReadonlyArray<string>>(() => {
    if (workspacesQuery.data === undefined) return [];
    const seenPaths = new Set<string>();
    return workspacesQuery.data.rows.flatMap((row) => {
      if (!isBrowsable(row)) return [];
      if (seenPaths.has(row.runningDir)) return [];
      seenPaths.add(row.runningDir);
      return [row.runningDir];
    });
  }, [workspacesQuery.data]);
  const resolvedPath = resolveFileTreeWorkspaceRoot(
    workspaceRoots,
    storedWorkspacePath,
  );
  // Hold the last non-null resolved workspace path so transient refetches
  // (which momentarily empty `workspacesQuery.data`) do not flip the
  // selection to `null` and remount the file-tree state. Uses the
  // React-recommended "adjust state during render" idiom.
  //
  // The sticky value is scoped to `hostId`: on a host swap it is
  // reset to the new host's resolution (never carried over), so the
  // panel can't briefly show the previous host's workspace path. It is
  // also cleared once the query has finished with an explicitly empty
  // result so a removed folder doesn't linger as the selection forever.
  const queryResolved = workspacesQuery.data !== undefined;
  const [previousHostId, setPreviousHostId] = useState<string | null>(hostId);
  const [previousResolved, setPreviousResolved] = useState<string | null>(
    resolvedPath,
  );
  const [stickyResolved, setStickyResolved] = useState<string | null>(
    resolvedPath,
  );
  const hostChanged = hostId !== previousHostId;
  if (hostChanged) {
    setPreviousHostId(hostId);
    setPreviousResolved(resolvedPath);
    setStickyResolved(resolvedPath);
  } else {
    if (resolvedPath !== previousResolved) {
      setPreviousResolved(resolvedPath);
      if (resolvedPath !== null) setStickyResolved(resolvedPath);
    }
    if (queryResolved && resolvedPath === null && stickyResolved !== null) {
      setStickyResolved(null);
    }
  }
  // On the render where `hostId` just changed, `stickyResolved` still
  // holds the *previous* host's path (its setState is not yet applied).
  // Use the freshly-resolved value for that render so the panel never
  // mounts against the old host's workspace, even for one frame.
  const effectiveSticky = hostChanged ? resolvedPath : stickyResolved;
  const selectedWorkspacePath = queryResolved
    ? resolvedPath
    : (resolvedPath ?? effectiveSticky);
  const setSelectedWorkspacePath = useCallback(
    (workspacePath: string) => {
      if (hostId === null) return;
      setSelectedWorkspace(epicId, hostId, workspacePath);
    },
    [epicId, hostId, setSelectedWorkspace],
  );
  const { refetch: refetchWorkspaces } = workspacesQuery;
  const retry = useCallback(async (): Promise<void> => {
    if (hostId !== null) redialHostForRetry(hostId);
    await refetchWorkspaces();
  }, [hostId, refetchWorkspaces]);
  return {
    hostId,
    selectedWorkspacePath,
    setSelectedWorkspacePath,
    workspaceRoots,
    rootsResolved: queryResolved,
    failure: classifyBindingsFailure(workspacesQuery.error),
    retry,
  };
}

function resolveFileTreeWorkspaceRoot(
  workspaceRoots: ReadonlyArray<string>,
  storedWorkspacePath: string | null,
): string | null {
  if (
    storedWorkspacePath !== null &&
    workspaceRoots.includes(storedWorkspacePath)
  ) {
    return storedWorkspacePath;
  }
  return workspaceRoots[0] ?? null;
}

/**
 * Routes a pending "Reveal in Sidebar" request to the panel the file lives
 * in. The request names the file's host and workspace root (a workspace-file
 * tab carries both for life); this panel may be showing another of either, so
 * the gesture re-points it the way the picker would: pin to the file's host,
 * then select its root. The row-level reveal - expand ancestors, select, scroll
 * - is the body's job once it is mounted for that host + workspace
 * (`epic-sidebar-file-tree.tsx`).
 *
 * Two requests cannot be served and are dropped, leaving the panel where it
 * was rather than pointed at something that does not exist:
 * - the file's host is pinned yet the panel still resolves elsewhere - a pin
 *   is a preference, and one whose host cannot serve (dead, or since
 *   deregistered so the fleet guard cleared it) resolves to `effective`;
 * - the file's root is not among the browsable roots this host offers - a
 *   synthesized out-of-root workspace (`workspaceFileRefFromAbsoluteFilePath`)
 *   or a binding since removed.
 *
 * `setSelection` is called without a one-shot guard on purpose: it is
 * idempotent on a same-value write, and the "pinned yet unresolved" check is
 * what terminates the dead-host case - so a StrictMode re-run of the effect,
 * which re-reads the SAME pre-write closure, just repeats the write instead of
 * mistaking the stale read for a refused one.
 */
function useFileTreeRevealRouting(args: {
  readonly tabId: string;
  readonly pin: SurfaceHostPin;
  readonly selection: FileTreeWorkspaceSelection;
}): void {
  const { tabId } = args;
  const request = useFileTreeRevealRequest(tabId);
  const {
    resolvedHostId,
    selection: pinnedHostId,
    setSelection,
    latchOnFirstUse,
  } = args.pin;
  const {
    rootsResolved,
    workspaceRoots,
    selectedWorkspacePath,
    setSelectedWorkspacePath,
  } = args.selection;
  useEffect(() => {
    if (request === null) return;
    const step = planFileTreeRevealRouting({
      request,
      resolvedHostId,
      pinnedHostId,
      rootsResolved,
      workspaceRoots,
      selectedWorkspacePath,
    });
    switch (step.kind) {
      case "pin-host":
        if (
          !applyAccountWrite(request.lifetime, () => setSelection(step.hostId))
        ) {
          clearFileTreeRevealRequest(tabId, request.nonce);
        }
        return;
      case "drop":
        clearFileTreeRevealRequest(tabId, request.nonce);
        return;
      case "select-workspace":
        if (
          !applyAccountWrite(request.lifetime, () => {
            latchOnFirstUse();
            setSelectedWorkspacePath(step.workspacePath);
          })
        ) {
          clearFileTreeRevealRequest(tabId, request.nonce);
        }
        return;
      case "wait":
      case "ready":
        return;
    }
  }, [
    latchOnFirstUse,
    pinnedHostId,
    request,
    resolvedHostId,
    rootsResolved,
    selectedWorkspacePath,
    setSelectedWorkspacePath,
    setSelection,
    tabId,
    workspaceRoots,
  ]);
}

export interface EpicLeftPanelHostProps {
  epicId: string;
  tabId: string;
}

export type LeftPanelBodyProps = LeftPanelSlotProps;
export interface LeftPanelHeaderSlotProps extends LeftPanelSlotProps {
  readonly mode: "normal" | "search" | "selection";
}

export interface LeftPanelDefinition extends LeftPanelMetadataDefinition {
  readonly Body: ComponentType<LeftPanelSlotProps>;
  /** How many rows the panel lists, drawn right after the header's title. */
  readonly Count: ComponentType<LeftPanelSlotProps> | null;
  /** The header's add control, which a heading puts right after its title. */
  readonly Add: ComponentType<LeftPanelHeaderSlotProps> | null;
  /** The header's other controls, at its far end. */
  readonly Actions: ComponentType<LeftPanelHeaderSlotProps> | null;
  readonly Subtitle: ComponentType<LeftPanelSlotProps> | null;
}

type LeftPanelSlots = Pick<
  LeftPanelDefinition,
  "Body" | "Count" | "Add" | "Actions" | "Subtitle"
>;

interface LeftPanelModeSlots {
  readonly live: LeftPanelSlots;
  readonly loading: LeftPanelSlots;
  /** Override live slots for a known new task. Omit to keep the loading panel. */
  readonly opening?: Partial<LeftPanelSlots>;
}

const emptyLoadingSlots = (
  Body: ComponentType<LeftPanelSlotProps>,
): LeftPanelSlots => ({
  Body,
  Count: null,
  Add: null,
  Actions: null,
  Subtitle: null,
});

/**
 * Bots draws the task's bots list, which reads what the column computes for
 * it once (`TaskRailBotsContext`). Its header carries
 * the list's count and add control, so the list draws no heading of its own.
 * Before the session opens they load like any panel.
 */
const botsRailSlots = (
  slots: Pick<LeftPanelSlots, "Body" | "Count" | "Add" | "Actions">,
): LeftPanelModeSlots => ({
  live: { ...slots, Subtitle: null },
  opening: { Add: WaitingBotAdd },
  loading: {
    ...emptyLoadingSlots(WaitingBotsRail),
    Add: WaitingBotAdd,
    Actions: BotsPanelActions,
  },
});

// New bot would queue the action until a session existed. Filtering is local.
function WaitingBotAdd(props: LeftPanelHeaderSlotProps) {
  return <BotsRailAdd {...props} disabled />;
}

/** The Bots header's filter: whose threads, and archived bots. */
function BotsPanelActions(props: LeftPanelHeaderSlotProps) {
  return <BotsRailFilter epicId={props.epicId} tabId={props.tabId} />;
}

const PANEL_SLOTS_BY_ID: Readonly<Record<RailPanelId, LeftPanelModeSlots>> = {
  bots: botsRailSlots({
    Body: BotsRailBody,
    Count: BotsRailCount,
    Add: BotsRailAdd,
    Actions: BotsPanelActions,
  }),
  terminals: {
    live: {
      Body: TerminalsPanelBody,
      Count: null,
      Add: TerminalsPanelActions,
      Actions: null,
      Subtitle: null,
    },
    opening: {},
    loading: emptyLoadingSlots(TerminalsLoadingPanelBody),
  },
  browsers: {
    live: {
      Body: BrowsersPanelBody,
      Count: null,
      Add: BrowsersPanelAdd,
      Actions: BrowsersPanelActions,
      Subtitle: null,
    },
    opening: {},
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  simulators: {
    live: {
      Body: SimulatorsPanelBody,
      Count: null,
      Add: SimulatorsPanelActions,
      Actions: null,
      Subtitle: null,
    },
    opening: {},
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  artifacts: {
    live: {
      Body: ArtifactsPanelBody,
      Count: ArtifactAttentionCount,
      Add: null,
      Actions: ArtifactsPanelActions,
      Subtitle: null,
    },
    opening: {
      ...emptyLoadingSlots(EmptyArtifacts),
      Actions: OpeningArtifactActions,
    },
    loading: {
      ...emptyLoadingSlots(ArtifactsLoadingPanelBody),
      Actions: OpeningArtifactActions,
    },
  },
  "git-diff": {
    live: {
      Body: GitDiffPanelBody,
      Count: null,
      Add: null,
      Actions: GitDiffPanelActions,
      Subtitle: null,
    },
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  "pull-requests": {
    live: {
      Body: PrPanelBody,
      Count: null,
      Add: null,
      Actions: null,
      Subtitle: null,
    },
    opening: {},
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  "file-tree": {
    live: {
      Body: FileTreePanelBody,
      Count: null,
      Add: null,
      Actions: null,
      Subtitle: null,
    },
    loading: emptyLoadingSlots(FileTreeLoadingPanelBody),
  },
  sharing: {
    live: {
      Body: SharingPanelBody,
      Count: null,
      Add: null,
      Actions: null,
      Subtitle: null,
    },
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  comments: {
    live: {
      Body: CommentsPanelBody,
      Count: null,
      Add: null,
      Actions: CommentsPanelActions,
      Subtitle: CommentsPanelSubtitle,
    },
    opening: { Body: EmptyTaskComments },
    loading: emptyLoadingSlots(CommentsLoadingPanelBody),
  },
};

type LeftPanelDefinitionMode = keyof LeftPanelModeSlots;

function buildLeftPanelDefinitionsById(
  mode: LeftPanelDefinitionMode,
): ReadonlyMap<RailPanelId, LeftPanelDefinition> {
  return new Map(
    LEFT_PANEL_DEFINITIONS.map((definition) => {
      const slots = PANEL_SLOTS_BY_ID[definition.id];
      const opening =
        slots.opening === undefined
          ? slots.loading
          : { ...slots.live, ...slots.opening };
      const panel = mode === "opening" ? opening : slots[mode];
      return [definition.id, { ...definition, ...panel }];
    }),
  );
}

const EPIC_LEFT_PANEL_DEFINITIONS_BY_ID: ReadonlyMap<
  RailPanelId,
  LeftPanelDefinition
> = buildLeftPanelDefinitionsById("live");

const EPIC_LEFT_PANEL_LOADING_DEFINITIONS_BY_ID: ReadonlyMap<
  RailPanelId,
  LeftPanelDefinition
> = buildLeftPanelDefinitionsById("loading");

const OPENING_PANEL_DEFINITIONS = buildLeftPanelDefinitionsById("opening");

function usePanelDefinitions(epicId: string) {
  return useTaskAwaitingFirstSession(epicId)
    ? OPENING_PANEL_DEFINITIONS
    : EPIC_LEFT_PANEL_DEFINITIONS_BY_ID;
}

function getLeftPanelDefinition(
  definitionsById: ReadonlyMap<RailPanelId, LeftPanelDefinition>,
  panelId: RailPanelId,
): LeftPanelDefinition {
  const definition = definitionsById.get(panelId);
  if (definition === undefined) {
    throw new Error(`No definition registered for left panel "${panelId}"`);
  }
  return definition;
}

/** Hands a panel's live title, body and header slots to a surface that lays them out without the rail. */
export function EpicLeftPanelSlots(props: {
  readonly epicId: string;
  readonly panelId: RailPanelId;
  readonly children: (panel: LeftPanelDefinition) => ReactNode;
}): ReactNode {
  const definitions = usePanelDefinitions(props.epicId);
  return props.children(getLeftPanelDefinition(definitions, props.panelId));
}

/**
 * What the sidebar body draws: the active panel, and the panels drawn with it.
 *
 * One panel where it stands alone in the rail, and every member where the rail
 * stacks it (L-166, L-181) - top to bottom, sharing the column. Which member
 * is ACTIVE still decides the highlight, the focus and what
 * `data-left-panel-id` says; all are drawn either way.
 *
 * Resolved through the same helpers the rail draws with, so an active panel
 * the user has hidden leaves the two agreeing, and a hidden member leaves the
 * body exactly as it leaves the rail's stack icon.
 */
interface DisplayedPanels {
  readonly active: LeftPanelDefinition;
  readonly panels: ReadonlyArray<LeftPanelDefinition>;
}

function getDisplayedPanels(
  rail: ReadonlyArray<RailEntry>,
  activePanelId: RailPanelId,
  context: LeftPanelAvailabilityContext,
  definitionsById: ReadonlyMap<RailPanelId, LeftPanelDefinition>,
): DisplayedPanels {
  const isVisiblePanel = (panelId: RailPanelId): boolean =>
    isLeftPanelVisible(
      getLeftPanelDefinition(definitionsById, panelId),
      context,
    );
  const displayed = resolveDisplayedPanelId(
    visibleRailPanelIds(rail, isVisiblePanel),
    activePanelId,
  );
  const activeId = displayed ?? DEFAULT_LEFT_PANEL_ID;
  const members = railStackMembersFor(
    rail,
    railRegionForLeftPanelId(activeId),
    (regionId) => isVisiblePanel(leftPanelIdForRailRegion(regionId)),
  );
  return {
    active: getLeftPanelDefinition(definitionsById, activeId),
    panels: members.map((regionId) =>
      getLeftPanelDefinition(
        definitionsById,
        leftPanelIdForRailRegion(regionId),
      ),
    ),
  };
}

export function EpicLeftPanelHost(props: EpicLeftPanelHostProps) {
  const { epicId, tabId } = props;
  const definitions = usePanelDefinitions(epicId);
  const activePanelId = useActiveLeftPanelId(tabId);
  const rail = useLayoutRail();
  const commentsPanelRevealed = useCommentsPanelRevealed(tabId);
  const activeArtifactRef = useActiveEpicArtifactRef(tabId);
  const commentTarget = useArtifactCommentTarget(
    activeArtifactRef?.id ?? null,
    activeArtifactRef?.type ?? null,
  );
  const hasActiveCommentableArtifact = commentTarget?.commentable === true;
  const hasOpenCommentThread = useHasOpenCommentThread(
    epicId,
    activeArtifactRef?.id ?? null,
    commentTarget,
  );
  // The PR panel records presence under the canvas host.
  const canvasHostId = useCanvasHostId();
  const hasPullRequests = usePrPresenceStore(
    selectPrScopeHasItems(canvasHostId, epicId),
  );
  const visibilityOverrideById = usePanelVisibilityOverrides();
  const assistantTask = useIsAssistantTask(epicId);
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  const availabilityContext = useMemo<LeftPanelAvailabilityContext>(
    () =>
      retainDisplayedPrPanel(rail, activePanelId, {
        assistantTask,
        commentsPanelRevealed,
        hasActiveCommentableArtifact,
        hasOpenCommentThread,
        hasPullRequests,
        localHostRunsSimulators,
        hasSimulatorRecords,
        visibilityOverrideById,
      }),
    [
      rail,
      activePanelId,
      assistantTask,
      commentsPanelRevealed,
      hasActiveCommentableArtifact,
      hasOpenCommentThread,
      hasPullRequests,
      localHostRunsSimulators,
      hasSimulatorRecords,
      visibilityOverrideById,
    ],
  );
  const displayed = useMemo(
    () =>
      getDisplayedPanels(rail, activePanelId, availabilityContext, definitions),
    [activePanelId, availabilityContext, definitions, rail],
  );

  return (
    <Sidebar
      collapsible="none"
      className="w-full"
      // The panel body is non-editable chrome and dims while a layout session
      // is live (4.2). The rail beside it is a sibling, not a descendant, so
      // its per-panel regions are untouched by this.
      data-layout-passive
      data-testid="epic-sidebar"
      data-epic-id={epicId}
      data-left-panel-id={displayed.active.id}
    >
      {/* A5a: the sidebar renders GitHub and markdown links (PR rows, comment
          bodies) OUTSIDE `renderTile`, so without this they would have no
          in-app destination and every one of them would open externally. */}
      <LinkTargetProvider epicId={epicId} viewTabId={tabId}>
        <LeftPanelBody
          epicId={epicId}
          tabId={tabId}
          panels={displayed.panels}
        />
      </LinkTargetProvider>
    </Sidebar>
  );
}

export function EpicLeftPanelLoadingHost(props: EpicLeftPanelHostProps) {
  const { epicId, tabId } = props;
  const activePanelId = useActiveLeftPanelId(tabId);
  const rail = useLayoutRail();
  const commentsPanelRevealed = useCommentsPanelRevealed(tabId);
  // The persisted PR baseline is readable before the epic's Y.doc resolves.
  const canvasHostId = useCanvasHostId();
  const hasPullRequests = usePrPresenceStore(
    selectPrScopeHasItems(canvasHostId, epicId),
  );
  const visibilityOverrideById = usePanelVisibilityOverrides();
  const assistantTask = useIsAssistantTask(epicId);
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  const availabilityContext = useMemo<LeftPanelAvailabilityContext>(
    () =>
      retainDisplayedPrPanel(rail, activePanelId, {
        assistantTask,
        commentsPanelRevealed,
        hasActiveCommentableArtifact: false,
        hasOpenCommentThread: false,
        hasPullRequests,
        localHostRunsSimulators,
        hasSimulatorRecords,
        visibilityOverrideById,
      }),
    [
      rail,
      activePanelId,
      assistantTask,
      commentsPanelRevealed,
      hasPullRequests,
      localHostRunsSimulators,
      hasSimulatorRecords,
      visibilityOverrideById,
    ],
  );
  const displayed = useMemo(
    () =>
      getDisplayedPanels(
        rail,
        activePanelId,
        availabilityContext,
        EPIC_LEFT_PANEL_LOADING_DEFINITIONS_BY_ID,
      ),
    [activePanelId, availabilityContext, rail],
  );

  return (
    <Sidebar
      collapsible="none"
      className="w-full"
      data-layout-passive
      data-testid="epic-sidebar"
      data-epic-id={epicId}
      data-left-panel-id={displayed.active.id}
      data-session-ready="false"
    >
      <LeftPanelBody epicId={epicId} tabId={tabId} panels={displayed.panels} />
    </Sidebar>
  );
}

/**
 * One rail panel on its own, its header over its body, exactly as the desktop
 * column draws a panel the rail does not stack. The phone's task drawer shows
 * Artifacts through it, so it reads as it does on desktop, without the
 * collapse: the drawer's tabs already show one panel at a time.
 */
export function EpicLeftPanelLoneSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RailPanelId;
  readonly loading?: boolean;
}): ReactNode {
  const definitions = usePanelDefinitions(props.epicId);
  return (
    <LeftPanelSection
      epicId={props.epicId}
      tabId={props.tabId}
      panel={getLeftPanelDefinition(
        props.loading ? EPIC_LEFT_PANEL_LOADING_DEFINITIONS_BY_ID : definitions,
        props.panelId,
      )}
      collapsible={false}
      collapsed={false}
    />
  );
}

function PanelBodyDropRegion({
  bodyRef,
  covered,
  children,
}: {
  readonly children: ReactNode;
  readonly covered?: boolean;
  readonly bodyRef?: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={bodyRef}
      inert={covered}
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden",
        covered && "invisible",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {children}
      </div>
    </div>
  );
}

/**
 * The sidebar body: the panels the rail says are drawn, and the drop target
 * around them.
 *
 * One section where the displayed panel stands alone, and one per member,
 * with a resize handle between each two, where the rail stacks it (L-166,
 * L-181).
 *
 * The whole body is ONE drop target, and it means INTO this stack (L-182):
 * dropping a rail icon anywhere on the open panel joins the stack exactly as
 * a drop on the middle of its rail icon does. So the droppable names the
 * stack's top panel, the icon that stands for it, and the preview and commit
 * are the rail's own. The frame draws the same answer the icon does: the
 * join, which a stack takes whatever its size (L-181).
 *
 * The one exception is a member's own section header: joining its own stack
 * means nothing, so inside its body it REORDERS the stack instead, landing at
 * the section boundary nearest the pointer, which that section draws (L-181).
 */
export function LeftPanelBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panels: ReadonlyArray<LeftPanelDefinition>;
}) {
  const { epicId, tabId, panels } = props;
  const top = panels[0].id;
  const topCollapsed = useEpicLeftPanelStore(
    (s) => s.panelSectionCollapsedByPanelId[top] === true,
  );
  const bodyDropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "left-panel-body",
      viewTabId: tabId,
      panelId: top,
    }),
    [top, tabId],
  );
  const bodyDropId = getPaneScopedDndId(
    tabId,
    getLeftPanelBodyDropId(epicId, top),
  );
  const { setNodeRef: bodyDropRef } = useDroppable({
    id: bodyDropId,
    data: bodyDropData,
  });
  const dropCue = useLeftPanelBodyDropCue(tabId, top);
  return (
    <div
      ref={bodyDropRef}
      // Found by the drag provider, which measures this stack's sections for
      // a reorder inside it (L-181).
      data-dnd-droppable-id={bodyDropId}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {panels.length >= 2 ? (
        <StackedPanelSections epicId={epicId} tabId={tabId} panels={panels} />
      ) : (
        <LeftPanelSection
          epicId={epicId}
          tabId={tabId}
          panel={panels[0]}
          collapsible
          collapsed={topCollapsed}
        />
      )}
      {dropCue === null ? null : (
        <div
          aria-hidden
          data-body-drop-cue={dropCue}
          className="pointer-events-none absolute inset-0 z-20 bg-primary/5 ring-2 ring-inset ring-primary"
        />
      )}
    </div>
  );
}

/**
 * What a drop on this body would do right now, from the same answer the rail
 * draws on the stack's icon (L-182): the preview is the stack's middle-band
 * join, so `railStackJoin` decides between the join cue and nothing.
 * Re-renders only when a rail drag in this tab aims at this stack.
 */
function useLeftPanelBodyDropCue(
  tabId: string,
  top: RailPanelId,
): Exclude<RailStackJoin, "same"> | null {
  const rail = useLayoutRail();
  const source = useEpicDndStore((s) =>
    s.dropPreview?.kind === "left-panel-rail" &&
    s.dropPreview.position === "combine" &&
    s.dropPreview.panelId === top &&
    s.dropPreview.viewTabId === tabId &&
    s.activeSource?.kind === LEFT_PANEL_RAIL_ITEM_DND_TYPE &&
    s.activeSource.viewTabId === tabId
      ? s.activeSource
      : null,
  );
  if (source === null) return null;
  const join = railStackJoin(rail, source.panelId, top, railDragCarry(source));
  return join === "same" ? null : join;
}

/**
 * The split a stack draws in the body: one section per member and a handle
 * between each two, on the weights the user last dragged them to (L-166,
 * L-181).
 *
 * The stored weights are an arbitrary-sum unit - the shape the shipped build
 * wrote, kept so an upgrading user's split comes back - and the resize engine
 * works on fractions, so they are normalised live: a handle drag mutates DOM
 * only, then commits fractions which map back to weights preserving the
 * stack's current weight sum.
 *
 * A COLLAPSED section hands its space to the open members rather than leaving
 * a gap: it goes `flex-none` at its header height, and the handles and
 * weights are the open members' alone. Every member can collapse, the last
 * open one too: the column is then its headers over empty space, and each
 * header's chevron opens its section again.
 */
const SECTION_SPLIT_GROUP_ID = "epic-left-panel-sections";
/** Old `minSize="2rem"` floor, now enforced by the custom handle. */
const SECTION_MIN_PX = 32;

function StackedPanelSections(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panels: ReadonlyArray<LeftPanelDefinition>;
}) {
  const { epicId, tabId, panels } = props;
  const setPanelSectionWeights = useEpicLeftPanelStore(
    (s) => s.setPanelSectionWeights,
  );
  const weightsByPanelId = useEpicLeftPanelStore(
    (s) => s.panelSectionWeightsByPanelId,
  );
  const collapsedById = useEpicLeftPanelStore(
    (s) => s.panelSectionCollapsedByPanelId,
  );
  const { expanded, fractions, referenceSum } = useMemo(() => {
    const open = panels.filter((panel) => collapsedById[panel.id] !== true);
    const fallback = 100 / open.length;
    const weights = open.map((panel) => {
      const stored = weightsByPanelId[panel.id];
      if (stored === undefined || stored <= 0) return fallback;
      return stored;
    });
    const sum = weights.reduce((acc, weight) => acc + weight, 0);
    return {
      expanded: open,
      fractions: weights.map((weight) => weight / sum),
      referenceSum: sum,
    };
  }, [panels, collapsedById, weightsByPanelId]);
  const handleCommitSizes = useCallback(
    (_groupId: string, sizes: ReadonlyArray<number>) => {
      setPanelSectionWeights(
        expanded.map((panel, panelIndex) => ({
          panelId: panel.id,
          weight: (sizes[panelIndex] ?? 0) * referenceSum,
        })),
      );
    },
    [expanded, referenceSum, setPanelSectionWeights],
  );
  // The open members split the column on their stored weights with a handle
  // between each two; a collapsed member is its header alone, drawn inside
  // the split child of the open member above it (or ahead of the split when
  // it is above them all), so every handle sits between two split children
  // and resizes only open members.
  const leading: ReactNode[] = [];
  const groups: { panel: LeftPanelDefinition; trailing: ReactNode[] }[] = [];
  panels.forEach((panel) => {
    const collapsed = collapsedById[panel.id] === true;
    const section = (
      <LeftPanelSection
        key={panel.id}
        epicId={epicId}
        tabId={tabId}
        panel={panel}
        collapsible
        collapsed={collapsed}
      />
    );
    if (!collapsed) groups.push({ panel, trailing: [section] });
    else if (groups.length === 0) leading.push(section);
    else groups[groups.length - 1].trailing.push(section);
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {leading}
      {groups.map((group, groupIndex) => (
        <Fragment key={group.panel.id}>
          {groupIndex > 0 ? (
            <SplitResizeHandle
              groupId={SECTION_SPLIT_GROUP_ID}
              index={groupIndex - 1}
              direction="vertical"
              sizes={fractions}
              minChildPx={SECTION_MIN_PX}
              className="bg-background before:bg-border/60"
              onCommitSizes={handleCommitSizes}
            />
          ) : null}
          <div
            data-split-child
            className="relative min-h-0 min-w-0"
            style={{
              flexGrow: fractions[groupIndex],
              flexBasis: 0,
              flexShrink: 1,
            }}
          >
            <div className="flex h-full min-h-0 flex-col">{group.trailing}</div>
          </div>
        </Fragment>
      ))}
    </div>
  );
}

// The empty opening belongs to the creating computer's live session without a
// terminal verdict. Another session may already hold artifacts.
function useArtifactOpening(epicId: string) {
  const handoff = useNewTaskHandoff(epicId);
  const handle = useMaybeOpenEpicHandle();
  const showEmptyOpening = useMaybeEpicStore(
    (state) =>
      handoff !== null &&
      handle?.epicId === epicId &&
      handle.hostId === handoff.hostId &&
      state.poolTaskStatus !== "replace" &&
      !state.accessLost &&
      state.epicDeleted === null,
    false,
  );
  return { hasHandoff: handoff !== null, showEmptyOpening };
}

function useDrawsProjectedArtifacts(showEmptyOpening: boolean): boolean {
  return (
    useMaybeEpicStore(
      projectionDisplaysArtifactRecords,
      projectionDisplaysArtifactRecords(null),
    ) || showEmptyOpening
  );
}

function LeftPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panel: LeftPanelDefinition;
  /** False only in the phone's drawer, where a section is a tab of its own. */
  readonly collapsible: boolean;
  readonly collapsed: boolean;
}) {
  const index = useArtifactIndexDisplaySession();
  const { showEmptyOpening } = useArtifactOpening(props.epicId);
  const projected = useDrawsProjectedArtifacts(showEmptyOpening);
  if (index !== null && props.panel.Actions === ArtifactsPanelActions) {
    return (
      <ArtifactIndexSelectionProvider
        key={index.epicId}
        session={index}
        tabId={props.tabId}
      >
        <IndexedBulkDeleteScope tabId={props.tabId}>
          <LeftPanelSectionContent {...props} />
        </IndexedBulkDeleteScope>
      </ArtifactIndexSelectionProvider>
    );
  }
  if (
    projected &&
    isSidebarBulkSelectionPanelId(props.panel.id) &&
    props.panel.Actions === ArtifactsPanelActions
  ) {
    return (
      <SidebarBulkSelectionProvider panelId={props.panel.id}>
        <LeftPanelSectionContent
          epicId={props.epicId}
          tabId={props.tabId}
          panel={props.panel}
          collapsible={props.collapsible}
          collapsed={props.collapsed}
        />
        <SidebarBulkDeleteController
          epicId={props.epicId}
          tabId={props.tabId}
        />
      </SidebarBulkSelectionProvider>
    );
  }
  const section = (
    <LeftPanelSectionContent
      epicId={props.epicId}
      tabId={props.tabId}
      panel={props.panel}
      collapsible={props.collapsible}
      collapsed={props.collapsed}
    />
  );
  return props.panel.id === "git-diff" ? (
    <GitDiffPanelRefreshProvider>{section}</GitDiffPanelRefreshProvider>
  ) : (
    section
  );
}

interface SectionProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly panel: LeftPanelDefinition;
  readonly collapsible: boolean;
  readonly collapsed: boolean;
}

function LeftPanelSectionContent(props: SectionProps) {
  if (props.panel.Body === ArtifactsPanelBody)
    return <ArtifactSection {...props} />;
  if (props.panel.Body === ArtifactsLoadingPanelBody)
    return <PanelSection {...props} page="waiting" />;
  return <PanelSection {...props} />;
}

// Read the section's own outstanding work only. The cover also waits for the
// chat, so using the cover here would leave the two waiting for each other.
function useArtifactPagePending(
  index: SidebarIndexTree | null,
  projected: boolean,
) {
  const active = useArtifactIndexSession();
  const acquiring = use(ArtifactIndexAcquiringContext);
  const unavailable = useMaybeEpicStore(
    (state) => state.accessLost || state.epicDeleted !== null,
    false,
  );
  const selecting = useMaybeEpicStore(
    (state) =>
      !state.snapshotLoaded &&
      !state.reloading &&
      (projected ||
        (state.artifactRecordMode === null &&
          state.artifactRecordDisplayMode === null)) &&
      canAnswer(state.hostTransportStatus) &&
      canAnswer(state.recordsTransportStatus) &&
      canAnswer(state.controlTransportStatus),
    false,
  );
  const canRead = useSyncExternalStore(
    active?.store.subscribe ?? noIndexSubscription,
    () => {
      if (!active || index?.session !== active) return false;
      const state = active.store.getState();
      if (!indexCanAnswerLanding(state)) return false;
      const root = indexLevelOf(
        state,
        canonicalIndexLevelKey({
          position: { kind: "root" },
          sort: index.sort,
        }),
      );
      return (
        !root ||
        root.coverage.state === "covered" ||
        root.coverage.acquiring === true
      );
    },
  );
  if (unavailable) return false;
  if (index) return canRead;
  return acquiring || selecting;
}

function noIndexSubscription() {
  return () => {};
}
function canAnswer(connection: string) {
  return connection === "connecting" || connection === "open";
}

function useFirstPageReport(index: SidebarIndexTree | null) {
  const [presented, setPresented] = useState<
    SidebarIndexTree["session"] | null
  >(null);
  const [unavailable, setUnavailable] = useState<
    SidebarIndexTree["session"] | null
  >(null);
  const report = useCallback(
    (
      session: SidebarIndexTree["session"],
      status: "presented" | "unavailable",
    ) => {
      if (status === "presented") setPresented(session);
      else setUnavailable(session);
    },
    [],
  );
  return {
    report,
    presented: presented === index?.session,
    unavailable: unavailable === index?.session,
  };
}

function pageAnswer(waiting: boolean, canWait: boolean) {
  if (!waiting) return "ready";
  return canWait ? "waiting" : "bypass";
}

function needsFirstRows(index: SidebarIndexTree, showEmptyOpening: boolean) {
  return (
    index.tree.rootTotal !== 0 &&
    !(showEmptyOpening && index.tree.rootTotal === null) &&
    index.pendingCreates.size === 0 &&
    index.outstandingCreateCount === 0
  );
}

function ArtifactSection(props: SectionProps) {
  const chatPending = useFirstChatPending(props.epicId, props.tabId);
  const index = useSidebarArtifactIndexTree();
  const { hasHandoff, showEmptyOpening } = useArtifactOpening(props.epicId);
  const projected = useDrawsProjectedArtifacts(showEmptyOpening);
  const shown = useSnapshotShown();
  const { snapshotFetchError } = useSnapshotLoading();
  const { report, presented, unavailable } = useFirstPageReport(index);
  const canWait =
    useArtifactPagePending(index, projected) &&
    snapshotFetchError === null &&
    !unavailable;
  if (index !== null) {
    const waitingForRows =
      !props.collapsed && !presented && needsFirstRows(index, showEmptyOpening);
    const waiting = waitingForRows && canWait;
    return (
      <FirstArtifactPageContext value={waiting ? report : null}>
        <PanelSection
          {...props}
          waiting={chatPending || waiting}
          page={pageAnswer(waitingForRows, canWait)}
          measure
        />
      </FirstArtifactPageContext>
    );
  }
  const waiting =
    snapshotFetchError === null && (!projected || (!shown && !hasHandoff));
  return (
    <PanelSection
      {...props}
      waiting={chatPending || waiting}
      page={pageAnswer(waiting, canWait)}
    />
  );
}

function PanelSection(
  props: SectionProps & {
    readonly waiting?: boolean;
    readonly measure?: boolean;
    readonly page?: ArtifactPageAnswer;
  },
) {
  const panel = props.waiting
    ? getLeftPanelDefinition(
        EPIC_LEFT_PANEL_LOADING_DEFINITIONS_BY_ID,
        props.panel.id,
      )
    : props.panel;
  const Body = props.measure ? props.panel.Body : panel.Body;
  const collapsed = props.collapsed;
  return (
    <section
      className={cn(
        "group/panel-section relative flex min-h-0 flex-col border-b border-border/60 last:border-b-0",
        collapsed ? "flex-none" : "flex-1",
      )}
      data-testid={`epic-left-panel-section-${props.panel.id}`}
      data-left-panel-section-id={props.panel.id}
    >
      <LeftPanelSectionHeader
        epicId={props.epicId}
        tabId={props.tabId}
        panel={panel}
        collapsible={props.collapsible}
        collapsed={collapsed}
      />
      {!collapsed && <SectionBody {...props} Body={Body} />}
      <PanelSectionDropLine tabId={props.tabId} panelId={props.panel.id} />
    </section>
  );
}

// Only the layout knows which sections it actually draws. A loading
// section expects a reader too. A collapsed or absent section has no body.
function ArtifactBody(
  props: SectionProps & {
    readonly page: ArtifactPageAnswer;
    readonly covered: boolean;
    readonly children: ReactNode;
  },
) {
  const visible = usePaneVisible();
  const collapsed = useMainPanelCollapsed(props.tabId);
  const hidden = useArtifactTreeHidden(props.epicId, props.tabId);
  const [empty, setEmpty] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = area.current;
    if (!node || props.page !== "waiting") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setEmpty(width === 0 || height === 0);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [props.page]);
  useFirstArtifactPage(
    props.epicId,
    props.tabId,
    visible && !collapsed && !hidden && !empty ? props.page : "bypass",
  );
  return (
    <PanelBodyDropRegion bodyRef={area} covered={props.covered}>
      {props.children}
    </PanelBodyDropRegion>
  );
}

// Keep the index reader laid out while covered, so it requests the
// visible page even when the root total arrives before the rows.
function SectionBody(
  props: SectionProps & {
    readonly Body: LeftPanelDefinition["Body"];
    readonly waiting?: boolean;
    readonly measure?: boolean;
    readonly page?: ArtifactPageAnswer;
  },
) {
  const Body = props.Body;
  const content = <Body epicId={props.epicId} tabId={props.tabId} />;
  const body = props.page ? (
    <ArtifactBody
      {...props}
      page={props.page}
      covered={props.measure === true && props.waiting === true}
    >
      {content}
    </ArtifactBody>
  ) : (
    <PanelBodyDropRegion>{content}</PanelBodyDropRegion>
  );
  if (!props.measure) return body;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {body}
      {props.waiting ? (
        <div className="absolute inset-0 flex flex-col">
          <PanelBodyDropRegion>{ARTIFACTS_PANEL_SKELETON}</PanelBodyDropRegion>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Where a stacked section being reordered would land, drawn on the edge of
 * the section it lands beside (L-181). Re-renders only when that preview
 * names this section.
 */
function PanelSectionDropLine(props: {
  readonly tabId: string;
  readonly panelId: RailPanelId;
}) {
  const position = useEpicDndStore((s) =>
    s.dropPreview?.kind === "left-panel-section" &&
    s.dropPreview.viewTabId === props.tabId &&
    s.dropPreview.panelId === props.panelId
      ? s.dropPreview.position
      : null,
  );
  if (position === null) return null;
  return (
    <div
      aria-hidden
      data-section-drop-position={position}
      className={cn(
        "pointer-events-none absolute inset-x-3 z-20",
        position === "before" ? "top-0" : "bottom-0",
      )}
    >
      <DropLine
        orientation="horizontal"
        glow
        className="w-full"
        testId="epic-left-panel-section-drop-preview"
      />
    </div>
  );
}

/**
 * Per-panel empty-space reparent drop target (`sidebar-reparent-panel`). The
 * tree rows sit INSIDE this droppable; the collision ladder picks a row when
 * the pointer is over a row and the panel only when it is over empty space, so
 * a drop here un-nests the dragged node to root (`parentId = null`). Filling
 * the panel's scroll area (`min-h-full`) makes the empty area below the rows
 * droppable. Highlighted (subtle inset ring) when this panel is the active
 * root target.
 */
function SidebarReparentPanelDropZone(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly panelId: RootCreatePanelId;
  readonly children: ReactNode;
}) {
  const { epicId, viewTabId, panelId, children } = props;
  const dropData = useMemo<EpicCanvasDropTargetData>(
    () => ({
      kind: "sidebar-reparent-panel",
      epicId,
      viewTabId,
      panelId,
    }),
    [epicId, viewTabId, panelId],
  );
  const { setNodeRef } = useDroppable({
    id: getPaneScopedDndId(viewTabId, getSidebarReparentPanelDropId(panelId)),
    data: dropData,
  });
  const isRootTarget = useSidebarReparentRootActive(viewTabId, panelId);
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-h-full flex-col rounded-md",
        isRootTarget && "ring-2 ring-inset ring-primary/50",
      )}
    >
      {children}
    </div>
  );
}

function ArtifactsPanelBody(props: LeftPanelBodyProps) {
  const { hasHandoff, showEmptyOpening } = useArtifactOpening(props.epicId);
  const index = useSidebarArtifactIndexTree();
  const projected = useDrawsProjectedArtifacts(showEmptyOpening);
  const { snapshotFetchError } = useSnapshotLoading();
  if (index === null && !projected && snapshotFetchError === null)
    return ARTIFACTS_PANEL_SKELETON;
  const indexAwaitingFirstTotal =
    showEmptyOpening &&
    index !== null &&
    index.tree.rootTotal === null &&
    index.tree.count === 0;
  let treeBody: ReactNode;
  if (index === null) {
    treeBody = (
      <ArtifactTreePanelBody epicId={props.epicId} tabId={props.tabId} />
    );
  } else if (indexAwaitingFirstTotal) {
    treeBody = <EmptyArtifacts />;
  } else {
    treeBody = (
      <ArtifactIndexTreePanelBody epicId={props.epicId} tabId={props.tabId} />
    );
  }
  const tree = (
    <SidebarReparentPanelDropZone
      epicId={props.epicId}
      viewTabId={props.tabId}
      panelId="artifacts"
    >
      {treeBody}
    </SidebarReparentPanelDropZone>
  );
  if (index !== null) return tree;
  return (
    <SnapshotGate skeleton={hasHandoff ? tree : ARTIFACTS_PANEL_SKELETON}>
      {tree}
    </SnapshotGate>
  );
}

function CommentsPanelBody(props: LeftPanelBodyProps) {
  const opening = useNewTaskHandoff(props.epicId);
  return (
    <SnapshotGate
      skeleton={
        opening === null ? COMMENTS_PANEL_SKELETON : <EmptyTaskComments />
      }
    >
      <CommentsPanelBodyLive epicId={props.epicId} tabId={props.tabId} />
    </SnapshotGate>
  );
}

function ArtifactsLoadingPanelBody(): ReactNode {
  return <OpeningList list="artifacts">{ARTIFACTS_PANEL_SKELETON}</OpeningList>;
}

function CommentsLoadingPanelBody(): ReactNode {
  return COMMENTS_PANEL_SKELETON;
}

function FileTreeLoadingPanelBody(): ReactNode {
  return FILE_TREE_PANEL_SKELETON;
}

function TerminalsLoadingPanelBody(): ReactNode {
  return TERMINALS_PANEL_SKELETON;
}

function GenericLoadingPanelBody(): ReactNode {
  return GENERIC_PANEL_SKELETON;
}

function GenericPanelSkeleton(): ReactNode {
  return (
    <div
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col gap-3 px-3 py-2"
    >
      <Skeleton className="h-3 w-2/3 rounded" />
      <Skeleton className="h-3 w-full rounded" />
      <Skeleton className="h-3 w-5/6 rounded" />
      <Skeleton className="h-3 w-3/5 rounded" />
    </div>
  );
}

function EmptyTaskComments() {
  return (
    <SidebarPanelEmptyState
      icon={MessageSquareText}
      title="No artifact open"
      description="Open an artifact to see and add comments on it."
      action={null}
      testId="epic-comments-empty"
    />
  );
}

function CommentsPanelBodyLive(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const activeRef = useActiveEpicArtifactRef(tabId);
  // A pinned Comments panel stays visible when the active tile is a chat.
  const artifact = activeRef?.type === "chat" ? null : activeRef;
  const drawsThreads = artifact !== null;
  const revealCommentsPanel = useEpicLeftPanelStore(
    (s) => s.revealCommentsPanel,
  );
  // An open thread alone puts the panel on the rail. Once drawn it stays, so
  // resolving that thread does not take it away.
  useEffect(() => {
    if (drawsThreads) revealCommentsPanel(tabId);
  }, [drawsThreads, revealCommentsPanel, tabId]);
  if (artifact === null) return <EmptyTaskComments />;
  return (
    <CommentSidebarPanel
      epicId={epicId}
      activeArtifactId={artifact.id}
      activeArtifactType={artifact.type}
    />
  );
}

function GitDiffPanelBody(props: LeftPanelBodyProps): ReactNode {
  return <GitDiffPanelBodyLive epicId={props.epicId} tabId={props.tabId} />;
}

// Exported (export-only, desktop-neutral) so the mobile "Switch tab" sheet can
// embed the same file-tree body the desktop left panel renders, rather than
// forking it. The `SnapshotGate` resolves against the canvas-side
// `SnapshotLoadingProvider` that already wraps the mobile tile view.
export function FileTreePanelBody(props: LeftPanelBodyProps) {
  return (
    <SnapshotGate skeleton={FILE_TREE_PANEL_SKELETON}>
      <FileTreePanelBodyLive epicId={props.epicId} tabId={props.tabId} />
    </SnapshotGate>
  );
}

function FileTreePanelBodyLive(props: LeftPanelBodyProps) {
  const surfaceKey = useTabSurfaceKey("file-tree", props.tabId);
  const pin = useSurfaceHostPin(surfaceKey);
  // No dead arm: a pinned host that dies resolves to `effective`, so this
  // panel always has a host to browse. The workspace selection is stored per
  // (epic, host) and reset on a host change, so the tree it shows is always
  // the resolved host's own - never the dead one's paths against a live box.
  const selection = useFileTreeWorkspaceSelection(
    props.epicId,
    pin.resolvedHostId,
    pin.resolvedHostId !== null,
  );
  // This panel's OWN client, for the "open in editor" opener: the button must
  // dispatch on the host the workspace selection actually names, not the
  // app-wide effective host.
  const hostClient = useSurfaceHostClient(pin.resolvedHostId);
  const resolvedHostEntry = useHostDirectoryEntryForHostId(pin.resolvedHostId);
  useFileTreeRevealRouting({ tabId: props.tabId, pin, selection });
  const handleSelectPath = (workspacePath: string): void => {
    pin.latchOnFirstUse();
    selection.setSelectedWorkspacePath(workspacePath);
  };
  // The picker is OUTSIDE the selection branch, and that is load-bearing
  // rather than cosmetic: its popover carries `WorktreePickerHostSection`, so
  // while it lived in the `else` arm the empty state removed the only control
  // that could change the host - and pinning this panel to a host that cannot
  // answer resolves NO workspace roots, which lands exactly there. The pin is
  // persisted, so that was a dead end that survived reloads. The git-diff
  // panel had the identical shape; `NewTerminalPickerBody` never did, and it
  // is the model here - host section first, unconditionally, whatever the body
  // below it turns out to be.
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-2 pb-1.5 pt-0.5">
        <WorkspacePickerWithOpener
          picker={
            <FileTreeWorkspacePicker
              epicId={props.epicId}
              hostId={selection.hostId}
              selectedPath={selection.selectedWorkspacePath}
              onSelectPath={handleSelectPath}
              surfaceKey={surfaceKey}
            />
          }
          // Nothing to open while no workspace is selected; the opener renders
          // inert rather than aiming at the host that just failed to answer.
          openTarget={
            selection.hostId !== null &&
            selection.selectedWorkspacePath !== null
              ? {
                  workspacePath: selection.selectedWorkspacePath,
                  hostId: selection.hostId,
                }
              : null
          }
          hostClient={hostClient}
        />
      </div>
      {fileTreePanelBody({
        epicId: props.epicId,
        tabId: props.tabId,
        selection,
        resolvedHostId: pin.resolvedHostId,
        resolvedHostName: resolvedHostEntry?.label ?? null,
        onLatchHost: pin.latchOnFirstUse,
        computerNeeded: pin.computerNeeded,
      })}
    </div>
  );
}

/**
 * The three states below the picker, in the order their conditions must be
 * asked - which is not the order they were written in.
 *
 * A FAILED bindings read is checked first, because it also leaves
 * `selectedWorkspacePath` null and would otherwise fall through to "No
 * folder linked." That sentence is a claim about the agent ("you have not
 * linked one"), and here the truth is a fact about the connection ("we could
 * not ask") - the same wrong-remedy conflation the git-diff panel's empty
 * state had. It is also the only branch that offers a way out: host-scoped
 * queries disable every automatic recovery route, so nothing re-reads on its
 * own.
 */
function fileTreePanelBody(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly selection: FileTreeWorkspaceSelection;
  readonly resolvedHostId: string | null;
  readonly resolvedHostName: string | null;
  readonly onLatchHost: () => void;
  readonly computerNeeded: boolean;
}): ReactNode {
  const { selection } = input;
  // Asked first: with no computer serving while Traycer cloud does, nothing
  // was read, and "No folder linked." would be a claim about the agent.
  if (input.computerNeeded) {
    return <ComputerNeededState testId="epic-file-tree-computer-needed" />;
  }
  if (selection.failure !== null) {
    return (
      <FileTreeWorkspacesUnavailable
        failure={selection.failure}
        hostName={input.resolvedHostName}
        onRetry={selection.retry}
      />
    );
  }
  if (selection.selectedWorkspacePath === null) {
    return (
      <SidebarPanelEmptyState
        icon={FolderOpen}
        title="No folder linked."
        description={null}
        action={null}
        testId="epic-file-tree-empty"
      />
    );
  }
  return (
    <FileTreePanelBodyForWorkspace
      key={selection.selectedWorkspacePath}
      epicId={input.epicId}
      tabId={input.tabId}
      workspacePath={selection.selectedWorkspacePath}
      hostId={input.resolvedHostId}
      onLatchHost={input.onLatchHost}
    />
  );
}

function SharingPanelBody(props: LeftPanelBodyProps) {
  return <SharingPanel epicId={props.epicId} />;
}

// The active tile's display title: an artifact's under its kind; a chat falls
// back to its kind's untitled name ("New bot", "New thread", "Untitled worker")
// when its stored title is empty. A sent task's opening slots draw this
// before the task has a session, so every read tolerates none.
function CommentsPanelSubtitle(props: LeftPanelSlotProps) {
  const activeArtifactRef = useActiveEpicArtifactRef(props.tabId);
  const activeId = activeArtifactRef?.id ?? null;
  const artifact = useArtifactCommentTarget(
    activeId,
    activeArtifactRef?.type ?? null,
  );
  const chatId = artifact === null ? activeId : null;
  const chat = useMaybeEpicStore(
    (state) =>
      chatId !== null && Object.hasOwn(state.chats.byId, chatId)
        ? state.chats.byId[chatId]
        : null,
    null,
  );
  const chatKind = useChatTitleKind(chat?.id ?? null);
  const opening = useNewTaskHandoff(props.epicId);
  let title: string | null = null;
  if (artifact !== null) title = displayTitle(artifact.title, artifact.kind);
  else if (chat !== null) title = displayTitle(chat.title, chatKind);
  // A new task's first chat, before its record arrives, reads as a new bot.
  else if (activeId !== null && activeId === opening?.chatId)
    title = displayTitle("", "bot");
  if (title === null) return null;
  return (
    <p className="truncate text-overline text-muted-foreground">{title}</p>
  );
}

// Root-create "+" reuses the same per-panel exclude lists as the row "+"
// (derived from ADDABLE_TYPES in add-node-dropdown), so root and child menus
// can't drift.

type SidebarDeleteTargetKind = "artifact" | "chat";

interface SidebarDeleteTarget {
  readonly id: string;
  readonly kind: SidebarDeleteTargetKind;
}

function SidebarBulkDeleteController(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const selection = useSidebarBulkSelection();
  const liveRecords = useEpicArtifactRecords();
  const tree = useEpicTreeIndex();
  const epicHandle = useOpenEpicHandle();
  const navigateNested = useEpicNestedFocusNavigation();
  const closeCanvasTab = useEpicCanvasStore((s) => s.closeCanvasTab);
  const markArtifactSelfDeleted = useEpicCanvasStore(
    (s) => s.markArtifactSelfDeleted,
  );
  const unmarkArtifactSelfDeleted = useEpicCanvasStore(
    (s) => s.unmarkArtifactSelfDeleted,
  );
  // `null`: this controller deletes EVERY selected row, so there is no one
  // artifact it speaks for. It reads its own `deletePending` off the
  // selection store rather than the hook's flag.
  const deleteArtifact = useEpicDeleteArtifactInBatch();
  // The batch reports its agents' failures once, below, so a selection
  // spanning several unreachable hosts reads as that and not as one host.
  const deleteChat = useEpicDeleteChatInBatch();
  const sessionHostId = useEpicSessionHostId();
  const restoreAvailable = useDeletedArtifactsAvailable(sessionHostId);
  const chatsById = useChatsByIdForWriteRoute();
  const recordById = useMemo(
    () => new Map(liveRecords.map((record) => [record.id, record])),
    [liveRecords],
  );
  const {
    pendingDeleteIds,
    deletePending,
    closeDeleteDialog,
    setDeletePending,
    clearSelectedIds,
    cancelSelection,
  } = selection;
  const { unavailable: deleteUnavailable, readUnavailable } =
    useBulkDeleteUnavailable(pendingDeleteIds, recordById);

  // The bulk path dispatches `epic.deleteChat` per row, so it needs the same
  // gate the per-row menus have. It REFUSES AS A WHOLE rather than deleting
  // what it can: a partial delete of a confirmed multi-select is the worse
  // failure, because that is exactly where a user is least likely to notice
  // the one row that silently remained.
  // A bot the task cannot lose is never in the batch: the whole delete is
  // refused, naming the bot.
  const pendingBulkDeleteIds = useMemo(
    () =>
      pendingDeleteIds === null
        ? null
        : sidebarBulkDeleteIds({
            ids: pendingDeleteIds,
            tree,
            isAgentId: (id) => isAgentRecord(recordById.get(id)),
          }),
    [pendingDeleteIds, recordById, tree],
  );
  const botBlockedReason = useEpicStore((state) => {
    if (pendingBulkDeleteIds === null) return null;
    const block = botDeleteBlock(state, pendingBulkDeleteIds);
    return block === null ? null : describeBotDeleteBlock(state, block);
  });
  const routeBlockedReason = useMemo(() => {
    if (pendingDeleteIds === null) return null;
    const blockedTitles = sidebarBulkDeleteIds({
      ids: pendingDeleteIds,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    }).flatMap((id) => {
      const record = recordById.get(id);
      if (record === undefined || record.type !== "chat") return [];
      const route = resolveChatWriteRoute({
        chatsById,
        isChatRow: true,
        nodeId: id,
      });
      return route === "unavailable" ? [record.name] : [];
    });
    return describeBlockedChatWrites(blockedTitles);
  }, [chatsById, pendingDeleteIds, recordById, tree]);
  const currentList = useEpicStore(projectionHasCurrentArtifactMembership);
  const includesArtifact = pendingBulkDeleteIds?.some(
    (id) =>
      sidebarDeleteTargetForRecord(recordById.get(id))?.kind === "artifact",
  );
  useRefreshArtifactMembership(includesArtifact === true);
  const blockedDeleteReason =
    botBlockedReason ??
    routeBlockedReason ??
    (includesArtifact && !currentList
      ? ARTIFACT_DELETE_WAITING_FOR_LIST
      : null);

  const confirmedArtifacts = useEpicStore((state) =>
    pendingDeleteIds !== null ? state.artifacts : null,
  );
  const handleConfirmDelete = useCallback(() => {
    if (pendingDeleteIds === null || deletePending) return;
    const now = epicHandle.store.getState();
    if (!projectionDisplaysArtifactRecords(now)) {
      closeDeleteDialog();
      return;
    }
    // The dialog's confirm is already disabled while this is non-null; the
    // check is here too because a keyboard submit is not the button.
    if (
      blockedDeleteReason !== null ||
      readUnavailable() ||
      (includesArtifact && !projectionHasCurrentArtifactMembership(now))
    )
      return;
    const deleteIds = sidebarBulkDeleteIds({
      ids: pendingDeleteIds,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    });
    // The bots this deletes are leaving from here on, so no other delete or
    // archive of one of them starts meanwhile.
    const leavingBots = beginBotsDelete(props.epicId, now, deleteIds);
    if (leavingBots === null) return;
    const settleBots = (deletedIds: ReadonlySet<string>): void => {
      for (const botId of leavingBots) {
        settleBotDelete(
          props.epicId,
          botId,
          epicHandle.store,
          deletedIds.has(botId),
        );
      }
    };
    if (botDeleteBlock(now, deleteIds) !== null) {
      settleBots(new Set());
      return;
    }
    const selectedRows = sidebarBulkDeleteSelectedRows({
      ids: pendingDeleteIds,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    });
    const selectionOrder = sidebarBulkDeleteSelectionOrder({
      ids: pendingDeleteIds,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    });
    // The rows the dialog asked about ("Delete N selected ...?").
    const confirmedRows = pendingDeleteIds.length;
    const targets = deleteIds.flatMap((id) => {
      const target = sidebarDeleteTargetForRecord(recordById.get(id));
      return target === null ? [] : [target];
    });
    if (targets.length === 0) {
      settleBots(new Set());
      closeDeleteDialog();
      return;
    }
    const deleteArtifactsSnapshot =
      confirmedArtifacts ?? epicHandle.store.getState().artifacts;
    const markedIdsByTarget = targets.map((target) =>
      target.kind === "artifact"
        ? artifactSubtreeIds(deleteArtifactsSnapshot, target.id)
        : [target.id],
    );
    targets.forEach((target) => {
      if (target.kind !== "artifact") markArtifactSelfDeleted(target.id);
    });
    setDeletePending(true);
    const agentHostId = (target: (typeof targets)[number]): string | null =>
      target.kind === "chat"
        ? (chatsById[target.id]?.hostId ?? sessionHostId)
        : (recordById.get(target.id)?.hostId ?? sessionHostId);
    void Promise.allSettled(
      targets.map((target, index) => {
        switch (target.kind) {
          case "artifact": {
            const cards = beginArtifactDeletionCards(
              props.tabId,
              markedIdsByTarget[index],
              epicHandle,
            );
            return deleteArtifact
              .mutateAsync({
                epicId: props.epicId,
                artifactId: target.id,
                ...captureDeleteConfirmation({
                  taskId: props.epicId,
                  artifactId: target.id,
                  artifacts: confirmedArtifacts,
                }),
              })
              .then(
                (reply) => {
                  if (reply.deleted) {
                    const { markArtifactSelfDeleted } =
                      useEpicCanvasStore.getState();
                    cards.acknowledge().forEach(markArtifactSelfDeleted);
                  } else cards.release();
                  return reply;
                },
                (error: unknown) => {
                  cards.release();
                  throw error;
                },
              );
          }
          case "chat":
            return deleteChat.mutateAsync({
              epicId: props.epicId,
              chatId: target.id,
              hostId: agentHostId(target),
            });
        }
      }),
    )
      .then((settled) => {
        const results = settled.map((result) =>
          result.status === "fulfilled" && !result.value.deleted
            ? {
                status: "rejected" as const,
                reason: new Error("Deletion was refused."),
              }
            : result,
        );
        settleBots(
          new Set(
            targets.flatMap((target, index) =>
              results[index].status === "fulfilled" ? [target.id] : [],
            ),
          ),
        );
        // In selection order, not dispatch order: the notice lists refusal
        // advice in the order it first appears in the selection.
        const selectionPosition = (index: number): number =>
          selectionOrder.get(targets[index].id) ?? index;
        // The dialog asked about every confirmed row. One that vanished
        // before the delete was sent has no request standing for it - nor
        // its cascade's weight - so it stays in that count, unconfirmed:
        // never deleted and never failed.
        const representedRows = targets.reduce(
          (sum, target) => sum + (selectedRows.get(target.id) ?? 1),
          0,
        );
        let unknownRows = 0;
        toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
          targets
            .flatMap((target, index) => {
              const result = results[index];
              const rowCount = selectedRows.get(target.id) ?? 1;
              let error: OwnerHostBatchWriteOutcome["error"] = null;
              if (result.status === "rejected") {
                const reason: unknown = result.reason;
                if (reason instanceof ExpiredEpicWriteOutcomeError) {
                  unknownRows += rowCount;
                  return [];
                }
                error =
                  reason instanceof PoolReplacementAbandonedWriteError
                    ? reason
                    : toHostRpcError(reason, sidebarDeleteMethod(target.kind));
              }
              const isArtifact = target.kind === "artifact";
              const outcome: OwnerHostBatchWriteOutcome = {
                kind: isArtifact ? "artifact" : "agent",
                hostId: isArtifact ? sessionHostId : agentHostId(target),
                selectedRows: rowCount,
                error,
              };
              return [{ position: selectionPosition(index), outcome }];
            })
            .sort((left, right) => left.position - right.position)
            .map(({ outcome }) => outcome),
          {
            beforeDispatch: Math.max(0, confirmedRows - representedRows),
            afterDispatch: unknownRows,
          },
          sidebarBulkDeleteCopy(targets),
        );
        const successfulIds = targets.flatMap((target, index) =>
          results[index].status === "fulfilled" ? [target.id] : [],
        );
        // A row can be restored while a different member of the batch waits.
        const liveArtifacts = epicHandle.store.getState().artifacts.byId;
        const successfulArtifactSubtreeIds = new Set(
          targets.flatMap((target, index) =>
            target.kind === "artifact" && results[index].status === "fulfilled"
              ? markedIdsByTarget[index].filter(
                  (id) => !Object.hasOwn(liveArtifacts, id),
                )
              : [],
          ),
        );
        const hasUnresolvedSelection = results.some(
          (result) => result.status === "rejected",
        );
        // Closing several tabs is one focus-relevant change, not N: closing
        // each through its own `prepareCloseCanvasTabFocusTarget` call would
        // let an intermediate iteration's fallback focus (e.g. the next
        // still-being-deleted tab) get pushed as a route entry. Instead,
        // close every successfully-deleted open tab raw, then compute and
        // commit the post-batch focus target exactly once.
        // Agent mutation hooks already closed the owning host's tiles.
        const openTargets = targets.flatMap((target) => {
          if (
            target.kind !== "artifact" ||
            !successfulArtifactSubtreeIds.has(target.id)
          )
            return [];
          const found = findOpenArtifactInTab(props.tabId, target.id);
          return found === null ? [] : [found];
        });
        if (openTargets.length > 0) {
          navigateNested(
            props.epicId,
            props.tabId,
            () => {
              openTargets.forEach((found) => {
                closeCanvasTab(props.tabId, found.paneId, found.instanceId);
              });
              const canvas =
                useEpicCanvasStore.getState().canvasByTabId[props.tabId] ??
                EMPTY_CANVAS;
              return getCurrentNestedFocusTarget(canvas);
            },
            "user",
          );
        }
        targets.forEach((target, index) => {
          if (
            target.kind !== "artifact" &&
            results[index].status === "rejected"
          )
            unmarkArtifactSelfDeleted(target.id);
        });
        clearSelectedIds(successfulIds);
        if (!hasUnresolvedSelection) {
          cancelSelection();
        } else {
          closeDeleteDialog();
        }
      })
      .finally(() => {
        setDeletePending(false);
      });
  }, [
    blockedDeleteReason,
    chatsById,
    confirmedArtifacts,
    sessionHostId,
    cancelSelection,
    clearSelectedIds,
    closeCanvasTab,
    closeDeleteDialog,
    deleteArtifact,
    deleteChat,
    deletePending,
    epicHandle,
    includesArtifact,
    markArtifactSelfDeleted,
    navigateNested,
    pendingDeleteIds,
    props.epicId,
    props.tabId,
    readUnavailable,
    recordById,
    setDeletePending,
    tree,
    unmarkArtifactSelfDeleted,
  ]);

  // Memoized for the same reason `blockedDeleteReason` above is: this
  // controller subscribes to `useEpicArtifactRecords()`, whose identity moves
  // on every chat-stream token, so an un-memoized walk of the whole
  // selection's subtree would re-run several times a second while the dialog
  // is open during a turn.
  const disclosure = useMemo(() => {
    const nodeIds = pendingDeleteIds ?? [];
    return describeTreeDeleteDisclosure({
      kind: "artifact",
      selectedCount: new Set(nodeIds).size,
      descendantsByKind: selectionDescendantCounts(tree, nodeIds),
      restoreAvailable,
    });
  }, [pendingDeleteIds, restoreAvailable, tree]);

  return (
    <ConfirmDestructiveDialog
      blockedReason={blockedDeleteReason ?? (deleteUnavailable ? "" : null)}
      open={pendingDeleteIds !== null}
      onOpenChange={(open) => {
        if (!open) closeDeleteDialog();
      }}
      title={describeSidebarBulkDeleteTitle(pendingDeleteIds, recordById)}
      description={disclosure.description}
      cascadeSummary={disclosure.cascadeSummary}
      cascadeNestedUnder={disclosure.cascadeNestedUnder}
      actionLabel="Delete"
      isPending={deletePending}
      onConfirm={handleConfirmDelete}
    />
  );
}

function isAgentRecord(record: EpicTreeRecord | undefined): boolean {
  return record !== undefined && record.type === "chat";
}

function sidebarDeleteMethod(
  kind: SidebarDeleteTargetKind,
): "epic.deleteArtifact" | "epic.deleteChat" {
  return kind === "artifact" ? "epic.deleteArtifact" : "epic.deleteChat";
}

function sidebarDeleteTargetForRecord(
  record: EpicTreeRecord | undefined,
): SidebarDeleteTarget | null {
  if (record === undefined) return null;
  if (record.type === "chat") {
    return { id: record.id, kind: "chat" };
  }
  return { id: record.id, kind: "artifact" };
}

function describeSidebarBulkDeleteTitle(
  ids: readonly string[] | null,
  recordById: ReadonlyMap<string, EpicTreeRecord>,
): string {
  if (ids === null || ids.length === 0) return "";
  if (ids.length === 1) {
    const record = recordById.get(ids[0]);
    return record === undefined
      ? "Delete selected item?"
      : `Delete "${record.name}"?`;
  }
  return `Delete ${ids.length} selected ${artifactRowNoun(ids.length)}?`;
}

/**
 * The noun naming selected artifact rows in user-facing copy. `count` selects
 * number: the delete button is enabled from one row, so a plural-only noun
 * would read "Delete 1 selected artifacts".
 */
function artifactRowNoun(count: number): string {
  return count === 1 ? "artifact" : "artifacts";
}

function usePanelRootIds(panelId: LeftPanelId): ReadonlyArray<string> {
  const yDocRootIds = useRootIds();
  const liveRecords = useEpicArtifactRecords();
  return useMemo(() => {
    const treeFilter =
      panelId === "chats"
        ? (type: string | null | undefined) => type === "chat"
        : (type: string | null | undefined) =>
            type !== null &&
            type !== undefined &&
            type !== "chat" &&
            type !== "terminal";
    const recordById = new Map(
      liveRecords.map((record) => [record.id, record]),
    );
    // Both panels derive root order from `yDocRootIds` (the projector's
    // `rootIds`, already sorted). `yDocRootIds` only holds parentless nodes,
    // so nested child agents are excluded for free.
    return yDocRootIds.filter((rootId) =>
      treeFilter(recordById.get(rootId)?.type),
    );
  }, [liveRecords, panelId, yDocRootIds]);
}

interface TreePanelActionsProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RootCreatePanelId;
  readonly addLabel: string;
  readonly menuTestId: string;
  readonly triggerTestId: string;
  readonly itemTestId: (type: EpicNodeKind) => string;
  readonly excludeTypes: ReadonlyArray<EpicNodeKind>;
}

class ProjectedOpenCancelRegistry {
  private readonly cancels = new Set<() => void>();

  add(cancel: () => void): void {
    this.cancels.add(cancel);
  }

  delete(cancel: () => void): void {
    this.cancels.delete(cancel);
  }

  /** Whether any wait was still running. */
  cancelAll(): boolean {
    const pending = this.cancels.size > 0;
    for (const cancel of this.cancels) {
      cancel();
    }
    this.cancels.clear();
    return pending;
  }
}

function useCollapseAllPanelAction(
  tabId: string,
  panelId: RootCreatePanelId,
): () => void {
  const rootIds = usePanelRootIds(panelId);
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const ancestorIdsOfActive = useAncestorIds(activeArtifactId);
  const expandedIds = useEpicSidebarEffectiveExpanded(
    tabId,
    panelId,
    rootIds,
    ancestorIdsOfActive,
  );
  const collapseAll = useEpicSidebarExpansionStore((s) => s.collapseAll);
  const epicHandle = useOpenEpicHandle();
  return useCallback(() => {
    if (panelId !== "artifacts") {
      collapseAll(tabId, panelId, expandedIds);
      return;
    }
    // Every folder closes, as every root does, including one the active
    // artifact or a reveal holds open.
    const folderKeys = artifactFolderKeysIn(
      epicHandle.store.getState().artifacts,
    );
    collapseAll(tabId, panelId, new Set([...expandedIds, ...folderKeys]));
  }, [collapseAll, epicHandle, expandedIds, panelId, tabId]);
}

export function TreePanelActions(props: TreePanelActionsProps) {
  const index = useSidebarArtifactIndexTree();
  const usesArtifactIndex = index !== null;
  const activeIndex = useArtifactIndexSession();
  const selectsIndexPair = useMaybeEpicStore(
    (s) => s.artifactRecordMode?.pair === "state2Index1",
    false,
  );
  const indexHeld =
    (usesArtifactIndex && activeIndex !== index.session) ||
    (!usesArtifactIndex && selectsIndexPair);
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const canEdit = isEditableRole(permissionRole);
  const canMutate = canEdit && !isDisconnected && !indexHeld;
  const epicHandle = useOpenEpicHandle();
  // The SESSION's host, because this id becomes the created artifact's
  // `fallbackHostId` and an ordinary artifact carries no intrinsic host - so it
  // is what binds the opened tile, for life. `useEpicCreateArtifact` sends on
  // the session client, so reading the ambient host here would have created on
  // A and opened a B-bound tile for it: the create succeeds and the tile is
  // wrong, which is the failure mode that looks like nothing went wrong.
  const activeHostId = useEpicSessionHostId() ?? UNKNOWN_HOST_PLACEHOLDER;
  const { openTile } = useEpicTileNavigation();
  const createArtifact = useEpicCreateArtifact();
  const setLocalRootCreatePending = useEpicLeftPanelStore(
    (s) => s.setLocalRootCreatePending,
  );
  const clearLocalRootCreatePending = useEpicLeftPanelStore(
    (s) => s.clearLocalRootCreatePending,
  );
  const setAcknowledgedRootCreatePending = useEpicLeftPanelStore(
    (s) => s.setAcknowledgedRootCreatePending,
  );
  const clearAcknowledgedRootCreatePending = useEpicLeftPanelStore(
    (s) => s.clearAcknowledgedRootCreatePending,
  );
  const projectedOpenCancels = useMemo(
    () => new ProjectedOpenCancelRegistry(),
    [],
  );
  // A cancelled wait never reaches `onOpened` or `onUnavailable`, so the
  // acknowledged create it was holding is released here.
  useEffect(() => {
    return () => {
      if (projectedOpenCancels.cancelAll()) {
        clearAcknowledgedRootCreatePending(props.epicId, props.panelId);
      }
    };
  }, [
    clearAcknowledgedRootCreatePending,
    projectedOpenCancels,
    props.epicId,
    props.panelId,
  ]);
  const openRootWhenProjected = useCallback(
    (nodeId: string, onBeforeOpen: ((node: EpicNodeRef) => void) | null) => {
      const cancel = openProjectedSidebarNodeInTabWhenAvailable({
        epicHandle,
        nodeId,
        fallbackHostId: activeHostId,
        openNode: (nodeRef) => {
          openTile(
            tileIntent(
              nodeRef,
              { tabId: props.tabId },
              "explicit",
              "direct_ui",
            ),
            "user",
          );
        },
        onBeforeOpen,
        onOpened: () => {
          if (!usesArtifactIndex)
            clearAcknowledgedRootCreatePending(props.epicId, props.panelId);
        },
        onUnavailable: () => {
          clearAcknowledgedRootCreatePending(props.epicId, props.panelId);
        },
        onCleanup: (cleanup) => {
          projectedOpenCancels.delete(cleanup);
        },
      });
      projectedOpenCancels.add(cancel);
    },
    [
      activeHostId,
      clearAcknowledgedRootCreatePending,
      epicHandle,
      openTile,
      projectedOpenCancels,
      props.epicId,
      props.panelId,
      props.tabId,
      usesArtifactIndex,
    ],
  );
  const localRootPending = useLocalRootCreatePending(
    props.epicId,
    props.panelId,
  );
  const acknowledgedRootPending = useAcknowledgedRootCreatePending(
    props.epicId,
    props.panelId,
  );
  const artifactMenuOpen = usePanelHeaderMenuOpen(
    props.tabId,
    props.panelId,
    "create",
  );
  const setPanelHeaderMenuOpen = usePanelHeaderMenuStore(
    (state) => state.setMenuOpen,
  );
  const drawnIndexSession = index?.session;
  useLayoutEffect(() => {
    if (drawnIndexSession === undefined) return;
    return () =>
      setPanelHeaderMenuOpen(props.tabId, props.panelId, "create", false);
  }, [drawnIndexSession, props.panelId, props.tabId, setPanelHeaderMenuOpen]);
  const addIsPending =
    localRootPending !== null ||
    acknowledgedRootPending !== null ||
    createArtifact.isPending;
  const addRoot = useCallback(
    (type: EpicNodeKind) => {
      if (!canMutate) return;
      if (!isCreatableArtifactKind(type)) {
        return;
      }
      const pendingName = DEFAULT_EPIC_NODE_NAMES[type];
      setLocalRootCreatePending(props.epicId, props.panelId, pendingName);
      // Settled on the returned promise rather than per-call callbacks, which
      // stop firing once this control unmounts (a task panel tab switch) and
      // would leave the pending flag holding Add disabled.
      void createArtifact
        .mutateAsync({
          epicId: props.epicId,
          parentId: null,
          artifactType: type,
          title: DEFAULT_EPIC_NODE_NAMES[type],
        })
        .then(
          (result) => {
            clearLocalRootCreatePending(props.epicId, props.panelId);
            setAcknowledgedRootCreatePending(
              props.epicId,
              props.panelId,
              result.artifactId,
              pendingName,
            );
            openRootWhenProjected(result.artifactId, (node) => {
              // Only a markdown tile mounts the editor that consumes the mark.
              if (isMarkdownArtifactKind(type))
                requestArtifactEditorFocus(node.id, node.instanceId);
            });
          },
          () => {
            clearLocalRootCreatePending(props.epicId, props.panelId);
          },
        );
    },
    [
      canMutate,
      clearLocalRootCreatePending,
      createArtifact,
      props.epicId,
      props.panelId,
      openRootWhenProjected,
      setAcknowledgedRootCreatePending,
      setLocalRootCreatePending,
    ],
  );

  const artifactsDisabledTooltip = mutationDisabledHint(
    permissionRole,
    isDisconnected,
  );
  const artifactsAddDisabled = !canMutate || addIsPending;
  // Held, Add keeps its focus and a menu that is already open, and neither
  // opens nor adds anything.
  const holdsMenu = indexHeld && canEdit && !isDisconnected && !addIsPending;
  const artifactsPresentation = resolveMenuDisabledPresentation(
    artifactsAddDisabled,
    holdsMenu,
    artifactsDisabledTooltip,
  );

  const handleArtifactMenuOpenChange = useCallback(
    (open: boolean) => {
      setPanelHeaderMenuOpen(
        props.tabId,
        props.panelId,
        "create",
        open && !holdsMenu,
      );
    },
    [holdsMenu, props.panelId, props.tabId, setPanelHeaderMenuOpen],
  );

  return (
    <AddNodeDropdown
      open={artifactMenuOpen}
      onOpenChange={handleArtifactMenuOpenChange}
      menuPlacement="header"
      menuTestId={props.menuTestId}
      itemTestId={props.itemTestId}
      onAdd={addRoot}
      excludeTypes={props.excludeTypes}
      disabledTypes={holdsMenu ? ADDABLE_TYPES : undefined}
      disabled={artifactsPresentation.closesMenu}
      disabledTooltip={artifactsDisabledTooltip}
      onCloseAutoFocus={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label={props.addLabel}
        aria-disabled={artifactsPresentation.ariaDisabled}
        data-testid={props.triggerTestId}
        className={ARIA_DISABLED_TRIGGER_CLASS}
        disabled={artifactsPresentation.nativeDisabled}
      >
        {addIsPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : (
          <Plus className="size-4" />
        )}
      </Button>
    </AddNodeDropdown>
  );
}

function PanelHeaderMoreMenuTrigger(props: {
  readonly label: string;
  readonly testId: string;
}) {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="muted"
          size="icon-sm"
          aria-label={props.label}
          className="shrink-0"
          data-testid={props.testId}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
    </TooltipWrapper>
  );
}

function useHeaderMenu(
  tabId: string,
  panelId: RailPanelId,
): {
  readonly open: boolean;
  readonly handleOpenChange: (open: boolean) => void;
  readonly openPanelSearch: () => void;
} {
  const open = usePanelHeaderMenuOpen(tabId, panelId, "more");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const openSearch = useOpenPanelSearch(tabId, panelId);
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setMenuOpen(tabId, panelId, "more", nextOpen);
    },
    [panelId, setMenuOpen, tabId],
  );
  // Search swaps the header row for the search row, which remounts this menu.
  // Close it first: its open state lives in the store, so the new instance
  // would otherwise mount open, close a moment later and hand focus back to
  // its trigger, taking the caret out of the search input.
  const openPanelSearch = useCallback(() => {
    setMenuOpen(tabId, panelId, "more", false);
    openSearch();
  }, [openSearch, panelId, setMenuOpen, tabId]);
  return { open, handleOpenChange, openPanelSearch };
}

/**
 * Whether a search or a type filter shows its results where the tree was, so
 * the actions on the tree's rows would reach rows nobody can see. The filter is
 * the task's, so another tab can set it while rows are being selected here.
 */
function useArtifactTreeHidden(epicId: string, tabId: string): boolean {
  const typeFiltered = useArtifactTypeFilter(epicId).length > 0;
  const query = usePanelHeaderSearchQuery(tabId, "artifacts");
  return typeFiltered || query.trim().length > 0;
}

function ArtifactHeaderMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly searching: boolean;
  readonly onCollapseAll: () => void;
  readonly canSelect: boolean;
  readonly enterSelection: () => void;
}) {
  const searchAvailable = useArtifactSearchAvailable();
  const treeHidden = useArtifactTreeHidden(props.epicId, props.tabId);
  const menu = useHeaderMenu(props.tabId, "artifacts");
  const placement = useHeaderMenuPlacement();
  // Collapse all and Select act on the tree's rows, which a folded section
  // does not draw.
  const folded = use(PanelSectionFoldedContext);

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.handleOpenChange}>
      <PanelHeaderMoreMenuTrigger
        label="More artifact actions"
        testId="epic-sidebar-more-artifacts"
      />
      <DropdownMenuContent
        side={placement.side}
        align={placement.align}
        sideOffset={8}
        avoidCollisions={placement.avoidCollisions}
        className="w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-52"
      >
        {/* Hidden when the Epic has NO artifacts or is open read-only - see
            `useArtifactSearchAvailable` for why emptiness and write access gate
            this and a size threshold does not. */}
        {searchAvailable && !props.searching ? (
          <DropdownMenuItem
            onSelect={menu.openPanelSearch}
            data-testid="epic-sidebar-more-search-artifacts"
          >
            <Search className="size-4" />
            Search artifacts
          </DropdownMenuItem>
        ) : null}
        <DeletedArtifactsOpenMenuItem epicId={props.epicId} />
        <DropdownMenuItem
          disabled={treeHidden || folded}
          onSelect={props.onCollapseAll}
        >
          <CopyMinus className="size-4" />
          Collapse all
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={treeHidden || folded || !props.canSelect}
          onSelect={props.enterSelection}
        >
          <ListChecks className="size-4" />
          Select artifacts
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OpeningArtifactActions(props: LeftPanelHeaderSlotProps) {
  return (
    <div className="flex items-center gap-0.5">
      <div inert className="flex items-center gap-0.5 opacity-50">
        <Button
          type="button"
          disabled
          variant="muted"
          size="icon-sm"
          retainEnabledAppearance
          aria-label="Add artifact"
        >
          <Plus className="size-4" />
        </Button>
        <DropdownMenu>
          <PanelHeaderMoreMenuTrigger
            label="More artifact actions"
            testId="epic-sidebar-more-artifacts"
          />
        </DropdownMenu>
      </div>
      <ArtifactSortMenu epicId={props.epicId} tabId={props.tabId} />
    </div>
  );
}

function ArtifactsPanelActions(props: LeftPanelHeaderSlotProps) {
  const index = useSidebarArtifactIndexTree();
  const { showEmptyOpening } = useArtifactOpening(props.epicId);
  const projected = useDrawsProjectedArtifacts(showEmptyOpening);
  if (index !== null) return <IndexedArtifactsPanelActions {...props} />;
  return projected ? (
    <LegacyArtifactsPanelActions {...props} />
  ) : (
    <OpeningArtifactActions {...props} />
  );
}

function LegacyArtifactsPanelActions(props: LeftPanelHeaderSlotProps) {
  const selection = useSidebarBulkSelection();
  const collapseAll = useCollapseAllPanelAction(props.tabId, "artifacts");
  if (selection.selectionMode)
    return (
      <SidebarBulkSelectionActions epicId={props.epicId} tabId={props.tabId} />
    );
  return (
    <ArtifactHeaderActions
      {...props}
      canSelect={selection.canSelect}
      enterSelection={selection.enterSelectionMode}
      collapseAll={collapseAll}
    />
  );
}

function IndexedArtifactsPanelActions(props: LeftPanelHeaderSlotProps) {
  const index = useSidebarArtifactIndexTree();
  const active = useArtifactIndexSession();
  const role = useEpicPermissionRole();
  const connection = useEpicConnectionStatus();
  if (index === null) return null;
  if (index.state.active)
    return (
      <SidebarBulkSelectionActions epicId={props.epicId} tabId={props.tabId} />
    );
  return (
    <ArtifactHeaderActions
      {...props}
      canSelect={
        active === index.session &&
        isEditableRole(role) &&
        connection !== "closed" &&
        index.tree.count > 0
      }
      enterSelection={() => index.dispatch({ type: "enter" })}
      collapseAll={index.collapseAll}
    />
  );
}

function ArtifactHeaderActions(
  props: LeftPanelHeaderSlotProps & {
    readonly canSelect: boolean;
    readonly enterSelection: () => void;
    readonly collapseAll: () => void;
  },
) {
  return (
    <div className="flex items-center gap-0.5">
      {props.mode === "search" ? null : (
        <TreePanelActions
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="artifacts"
          addLabel="Add artifact"
          menuTestId="epic-sidebar-add-artifact-root-menu"
          triggerTestId="epic-sidebar-add-artifact-root"
          itemTestId={(type) => `epic-sidebar-add-artifact-root-${type}`}
          excludeTypes={ARTIFACT_PANEL_EXCLUDED_TYPES}
        />
      )}
      <ArtifactHeaderMoreMenu
        epicId={props.epicId}
        tabId={props.tabId}
        searching={props.mode === "search"}
        onCollapseAll={props.collapseAll}
        canSelect={props.canSelect}
        enterSelection={props.enterSelection}
      />
      <ArtifactSortMenu epicId={props.epicId} tabId={props.tabId} />
    </div>
  );
}

function useBulkDeleteUnavailable(
  ids: readonly string[] | null,
  recordById: ReadonlyMap<string, EpicTreeRecord>,
) {
  const sessionHostId = useEpicSessionHostId();
  const tree = useEpicTreeIndex();
  const chatsById = useChatsByIdForWriteRoute();
  const localHostId = useReactiveLocalHostId();
  const deleteIds = useMemo(() => {
    if (ids === null || ids.length === 0) return [];
    return sidebarBulkDeleteIds({
      ids,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    });
  }, [ids, recordById, tree]);
  // Each row's own Delete rule: a row whose computer cannot take the delete
  // disables the whole action, whoever serves, and so does an unadopted row
  // on Traycer cloud. On a computer the confirmation names unadopted rows
  // instead (`blockedDeleteReason`).
  const readUnavailable = useCallback(() => {
    const servedByCloud =
      useSelectionAuthorityStore.getState().servingPeer?.kind === "pool";
    return deleteIds.some((id) => {
      const route = readChatWriteRoute({
        chatsById,
        isChatRow: isAgentRecord(recordById.get(id)),
        nodeId: id,
        sessionHostId,
        method: "epic.deleteChat",
        readLocalHostId: () => localHostId,
      });
      return (
        route === "computer-needed" ||
        (servedByCloud && route === "unavailable")
      );
    });
  }, [chatsById, deleteIds, localHostId, recordById, sessionHostId]);
  const unavailable = useSyncExternalStore(
    subscribeRecordWriteRouting,
    readUnavailable,
  );
  return { unavailable, readUnavailable };
}

function SidebarBulkSelectionActions(props: LeftPanelSlotProps) {
  const lane = useArtifactIndexSelection();
  if (lane !== null) return <IndexedBulkSelectionActions {...props} />;
  return <LegacyBulkSelectionActions {...props} />;
}

function IndexedBulkSelectionActions(props: LeftPanelSlotProps) {
  const requestDelete = use(IndexedBulkDeleteRequestContext);
  const selection = useArtifactIndexSelection();
  const index = useSidebarArtifactIndexTree();
  const active = useArtifactIndexSession();
  const role = useEpicPermissionRole();
  const connection = useEpicConnectionStatus();
  if (selection === null || index === null) return null;
  const canMutate =
    active === index.session && isEditableRole(role) && connection !== "closed";
  return (
    <div className="flex items-center gap-0.5">
      <BulkSelectionHeaderControls
        epicId={props.epicId}
        tabId={props.tabId}
        selectedCount={selection.selectedCount}
        allSelected={index.allSelected}
        canSelect={canMutate}
        onToggleAll={() =>
          index.dispatch({
            type: index.allSelected ? "deselectAll" : "selectAll",
          })
        }
        cancelDisabled={false}
        cancelSelection={selection.cancelSelection}
      />
      <IndexedBulkExportActions index={index} />
      <Button
        type="button"
        variant="destructive-ghost"
        size="icon-sm"
        aria-label={
          selection.selectedCount > 0
            ? `Delete ${selection.selectedCount} selected ${artifactRowNoun(selection.selectedCount)}`
            : "Delete selected artifacts"
        }
        data-testid="epic-sidebar-delete-selected-artifacts"
        disabled={
          requestDelete === null || selection.selectedCount === 0 || !canMutate
        }
        onClick={(event) => requestDelete?.(event.currentTarget)}
      >
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

function LegacyBulkSelectionActions(props: LeftPanelSlotProps) {
  const placement = useColumnOverlayPlacement("row") ?? {
    side: undefined,
    align: "end" as const,
  };
  const selection = useSidebarBulkSelection();
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const exportArtifacts = useEpicExportArtifacts();
  const records = useEpicArtifactRecords();
  const meta = useEpicSnapshotMeta();
  const canMutate =
    isEditableRole(permissionRole) && connectionStatus !== "closed";
  const recordById = useMemo(
    () => new Map(records.map((record) => [record.id, record])),
    [records],
  );
  const { unavailable: deleteUnavailable, readUnavailable } =
    useBulkDeleteUnavailable(selection.selectedVisibleIds, recordById);
  const selectedArtifacts = selection.selectedVisibleIds.flatMap((id) => {
    const record = recordById.get(id);
    // Bulk document export requires Markdown bodies.
    if (record === undefined || !isMarkdownArtifactKind(record.type)) return [];
    return [{ id: record.id, title: record.name }];
  });
  const canExportSelected = selectedArtifacts.length >= 2;
  const exportSelected = (format: "markdown" | "pdf"): void => {
    exportArtifacts.mutate({
      artifacts: selectedArtifacts,
      format,
      archive: true,
      archiveTitle: meta?.epicLight?.title ?? "Traycer",
      // Exactly the checked rows. The archive still lays them out as the
      // tree; nested export is the row menu's explicit choice.
      includeNested: false,
    });
  };
  return (
    <div className="flex items-center gap-0.5">
      <BulkSelectionHeaderControls
        epicId={props.epicId}
        tabId={props.tabId}
        selectedCount={selection.selectedCount}
        allSelected={selection.allVisibleSelected}
        canSelect={selection.canSelect}
        onToggleAll={
          selection.allVisibleSelected
            ? selection.deselectAllVisible
            : selection.selectAllVisible
        }
        cancelDisabled={selection.deletePending}
        cancelSelection={selection.cancelSelection}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Export selected artifacts"
            disabled={!canExportSelected || exportArtifacts.isPending}
          >
            {exportArtifacts.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : (
              <Download className="size-4" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side={placement.side} align={placement.align}>
          <DropdownMenuItem
            data-testid="epic-sidebar-export-selected-markdown"
            disabled={!canExportSelected || exportArtifacts.isPending}
            onSelect={() => {
              exportSelected("markdown");
            }}
          >
            Export as Markdown ZIP
          </DropdownMenuItem>
          <DropdownMenuItem
            data-testid="epic-sidebar-export-selected-pdf"
            disabled={!canExportSelected || exportArtifacts.isPending}
            onSelect={() => {
              exportSelected("pdf");
            }}
          >
            Export as PDF ZIP
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <SidebarBulkDeleteButton
        selection={selection}
        disabled={!canMutate || deleteUnavailable}
        readUnavailable={readUnavailable}
      />
    </div>
  );
}

function BulkSelectionHeaderControls(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly selectedCount: number;
  readonly allSelected: boolean;
  readonly canSelect: boolean;
  readonly onToggleAll: () => void;
  readonly cancelDisabled: boolean;
  readonly cancelSelection: () => void;
}) {
  const treeHidden = useArtifactTreeHidden(props.epicId, props.tabId);
  return (
    <>
      <span
        className="mr-1 whitespace-nowrap text-ui-xs font-medium text-foreground @max-[21rem]:hidden"
        data-testid="epic-sidebar-artifact-selection-count"
        aria-live="polite"
      >
        {props.selectedCount} selected
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={!props.canSelect || treeHidden}
        onClick={props.onToggleAll}
      >
        {props.allSelected ? "Deselect all" : "Select all"}
      </Button>
      <TooltipWrapper
        label="Cancel selection"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Cancel selection"
            disabled={props.cancelDisabled}
            onClick={props.cancelSelection}
          >
            <X className="size-3.5" />
          </Button>
        </span>
      </TooltipWrapper>
    </>
  );
}

function SidebarBulkDeleteButton(props: {
  readonly selection: SidebarBulkSelectionValue;
  readonly disabled: boolean;
  readonly readUnavailable: () => boolean;
}) {
  const { selection } = props;
  return (
    <Button
      type="button"
      variant="destructive-ghost"
      size="icon-sm"
      aria-label={
        selection.selectedCount > 0
          ? `Delete ${selection.selectedCount} selected ${artifactRowNoun(selection.selectedCount)}`
          : `Delete selected ${artifactRowNoun(0)}`
      }
      data-testid={`epic-sidebar-delete-selected-${selection.panelId}`}
      disabled={
        selection.selectedCount === 0 ||
        selection.deletePending ||
        props.disabled
      }
      onClick={() => {
        if (!props.readUnavailable()) selection.requestDeleteSelected();
      }}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}

function CommentsPanelActions(props: LeftPanelHeaderSlotProps) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const setActivePanelId = useEpicLeftPanelStore((s) => s.setActivePanelId);
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      disabled={opening}
      retainEnabledAppearance={opening}
      aria-label="Close comments"
      data-testid="epic-sidebar-comments-close"
      onClick={() => setActivePanelId(props.tabId, DEFAULT_LEFT_PANEL_ID)}
    >
      <X className="size-4" />
    </Button>
  );
}
