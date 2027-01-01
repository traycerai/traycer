import type { ArtifactPageScope } from "@/stores/epics/artifact-index/artifact-page-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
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
import { IndexedBulkDeleteScope } from "./indexed-bulk-delete-scope";
import { IndexedBulkDeleteRequestContext } from "./indexed-bulk-delete-request";
import { IndexedBulkExportActions } from "./indexed-bulk-export-actions";
import { ArtifactAttentionCount } from "@/components/task-bots/task-panel/task-attention-scope";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { applyAccountWrite } from "@/lib/persist/preference-storage";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import {
  BotsRailAdd,
  BotsRailBody,
  WaitingBotsRail,
  BotsRailCount,
} from "@/components/task-bots/task-panel/task-rail-bodies";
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
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { requestArtifactEditorFocus } from "@/lib/artifacts/pending-editor-focus";
import {
  holdCreatedArtifact,
  ProjectedOpenCancelRegistry,
  openProjectedSidebarNodeInTabWhenAvailable,
  type CreatedArtifactPublication,
} from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { type EpicNodeRef } from "@/stores/epics/canvas/types";
import { LeftPanelSectionHeader } from "@/components/epic-canvas/sidebar/epic-sidebar-header";
import { BotsRailFilter } from "@/components/task-bots/task-panel/task-panel-bots-filter";
import {
  EmptyArtifacts,
  ArtifactTreePanelBody,
} from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { artifactFolderKeysIn } from "@/components/epic-canvas/sidebar/artifact-tree-rows";
import { SharingPanel } from "@/components/epic-canvas/panels/epic-sharing/panel";
import { useTaskPanelDrawerClose } from "@/components/task-bots/task-panel/task-panel-drawer-context";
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
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
} from "@/stores/epics/canvas/store";
import {
  useAncestorIds,
  useEpicArtifactRecords,
  useEpicConnectionStatus,
  useEpicPermissionRole,
  useEpicSnapshotMeta,
  useRootIds,
} from "@/lib/epic-selectors";
import { useHasOpenCommentThread } from "@/hooks/comments/use-frame-comment-threads";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  projectionDisplaysArtifactRecords,
  wholeListArtifactAnswer,
} from "@/lib/registries/artifact-index-seam";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isEditableRole, mutationDisabledHint } from "@/lib/epic-permissions";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveMenuDisabledPresentation,
} from "@/lib/disabled-presentation";
import { displayTitle } from "@/lib/display-title";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import { sidebarBulkDeleteCopy } from "./sidebar-bulk-delete-copy";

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
  isEpicArtifactKind,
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
import { Separator } from "@/components/ui/separator";
import {
  deleteArtifactSelection,
  hasArtifactAncestor,
  type ArtifactDeleteOutcome,
} from "@/lib/artifacts/delete-artifact-selection";
import { beginArtifactDeletionCards } from "@/lib/artifacts/own-artifact-deletion-cards";
import { useApplyArtifactDeletes } from "@/hooks/epic/use-apply-artifact-deletes";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Fragment,
  createContext,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useState,
  useRef,
  useCallback,
  type ComponentType,
  type ReactNode,
} from "react";
import { SplitResizeHandle } from "@/components/epic-canvas/canvas/resize-handle";
import {
  isSidebarBulkSelectionPanelId,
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

/** The Bots header keeps the view menu and the filter together while loading. */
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
): DisplayedPanels | null {
  const isVisiblePanel = (panelId: RailPanelId): boolean =>
    isLeftPanelVisible(
      getLeftPanelDefinition(definitionsById, panelId),
      context,
    );
  const displayed = resolveDisplayedPanelId(
    visibleRailPanelIds(rail, isVisiblePanel),
    activePanelId,
  );
  if (displayed === null && context.assistantTask) return null;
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
  if (displayed === null) return null;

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
  const presentation = use(EpicSessionPresentationContext);
  // The task's page already says why it will not open: nothing is on its way.
  const refused =
    presentation?.kind === "failed" &&
    (presentation.unserved === "no-access" ||
      presentation.unserved === "not-found");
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
  if (displayed === null) return null;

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
      {refused ? null : (
        <LeftPanelBody
          epicId={epicId}
          tabId={tabId}
          panels={displayed.panels}
        />
      )}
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
  const live = useMaybeEpicStore(
    (state) =>
      state.poolTaskStatus !== "replace" &&
      !state.accessLost &&
      state.epicDeleted === null,
    false,
  );
  const session = live && handle?.epicId === epicId ? handle : null;
  const showEmptyOpening =
    handoff !== null && session !== null && session.hostId === handoff.hostId;
  return { hasHandoff: handoff !== null, showEmptyOpening, session };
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
  const paged = index?.paged ?? null;
  const stream = paged === null ? active : null;
  const acquiring = use(ArtifactIndexAcquiringContext);
  const pages = index?.session.pages;
  const canReadPages = useSyncExternalStore(
    pages?.store.subscribe ?? noIndexSubscription,
    () => {
      const state = pages?.store.getState();
      return (
        state?.scope?.current() === true &&
        (state.status === "loading" || state.status === "ready")
      );
    },
  );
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
    stream?.store.subscribe ?? noIndexSubscription,
    () => {
      if (stream === null || index?.session !== stream) return false;
      const state = stream.store.getState();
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
  if (paged !== null) return canReadPages;
  if (index) return canRead;
  return acquiring || selecting;
}

function noIndexSubscription() {
  return () => {};
}
function canAnswer(connection: string) {
  return connection === "connecting" || connection === "open";
}

/** Whether the panel is in use already: it showed an empty list, or a create started from it. */
function hasShownArtifactPanel(index: SidebarIndexTree) {
  return (
    index.tree.rootTotal === 0 ||
    index.pendingCreates.size > 0 ||
    index.outstandingCreateCount > 0
  );
}

function useFirstPageReport(index: SidebarIndexTree | null) {
  const [presented, setPresented] = useState<
    SidebarIndexTree["session"] | null
  >(null);
  // The loading header has no Add control, and taking the control away cancels
  // the open that a create there still owes. So a used panel never returns to
  // loading when its first row arrives.
  if (
    index !== null &&
    presented !== index.session &&
    hasShownArtifactPanel(index)
  )
    setPresented(index.session);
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

const OpeningRootContext = createContext(false);

function useOpeningPageScope(index: SidebarIndexTree | null, watch: boolean) {
  // A reader can stay mounted across attachments, even in the same epoch.
  // The host can also exhaust the first wait while the reader keeps loading.
  const pages = watch ? index?.session.pages : undefined;
  return useSyncExternalStore(
    pages?.store.subscribe ?? noIndexSubscription,
    () => {
      const state = pages?.store.getState();
      return state?.landingReadExhausted ? null : (state?.scope ?? null);
    },
  );
}

function awaitingRoot(
  index: SidebarIndexTree,
  scope: ArtifactPageScope | null,
) {
  return (
    index.tree.rootTotal === null &&
    index.tree.count === 0 &&
    (index.paged === null || scope !== null)
  );
}

// The first send can settle before the index answers. Keep the opening
// presentation only while the same task and reader await their first total.
function useOpeningRoot(
  index: SidebarIndexTree | null,
  session: OpenEpicStoreHandle | null,
  opening: boolean,
  canWait: boolean,
): boolean {
  const [first, setFirst] = useState<{
    task: OpenEpicStoreHandle;
    reader: SidebarIndexTree["session"];
    scope: ArtifactPageScope | null;
  } | null>(null);
  const scope = useOpeningPageScope(index, opening || first !== null);
  const pending =
    index !== null && session !== null && awaitingRoot(index, scope) && canWait;
  const retained =
    pending &&
    first?.task === session &&
    first.reader === index.session &&
    first.scope === scope;
  if (pending && opening && !retained)
    setFirst({ task: session, reader: index.session, scope });
  else if (!retained && first !== null) setFirst(null);
  return opening || retained;
}

function ArtifactSection(props: SectionProps) {
  const chatPending = useFirstChatPending(props.epicId, props.tabId);
  const index = useSidebarArtifactIndexTree();
  const { hasHandoff, showEmptyOpening, session } = useArtifactOpening(
    props.epicId,
  );
  const projected = useDrawsProjectedArtifacts(showEmptyOpening);
  const shown = useSnapshotShown();
  const { snapshotFetchError } = useSnapshotLoading();
  const { report, presented, unavailable } = useFirstPageReport(index);
  const canWait =
    useArtifactPagePending(index, projected) &&
    snapshotFetchError === null &&
    !unavailable;
  const openingRoot = useOpeningRoot(index, session, showEmptyOpening, canWait);
  if (index !== null) {
    const waitingForRows =
      !props.collapsed && !presented && needsFirstRows(index, openingRoot);
    const waiting = waitingForRows && canWait;
    return (
      <FirstArtifactPageContext value={waiting ? report : null}>
        <OpeningRootContext value={openingRoot}>
          <PanelSection
            {...props}
            waiting={chatPending || waiting}
            page={pageAnswer(waitingForRows, canWait)}
            measure
          />
        </OpeningRootContext>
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
    (showEmptyOpening || use(OpeningRootContext)) &&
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
      viewTabId={tabId}
      tileInstanceId={artifact.instanceId}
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
  // Keep the host picker reachable even when there are no roots. A pin
  // to an unavailable host survives reloads, so the user must be able to
  // switch hosts from the failure state.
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

/** A missing selection confirms an empty workspace only after a successful bindings read. */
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
        hostId={input.resolvedHostId}
        failure={selection.failure}
        hostName={input.resolvedHostName}
        onRetry={selection.retry}
      />
    );
  }
  if (selection.selectedWorkspacePath === null) {
    if (!selection.rootsResolved) return FILE_TREE_PANEL_SKELETON;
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
  // The phone's drawer shows this body whatever the tab's column does.
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return (
    <SharingPanel
      epicId={props.epicId}
      sidebarTabId={inDrawer ? null : props.tabId}
    />
  );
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
    (s) => taskArtifactModeUsesIndex(s.artifactRecordMode),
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
    (
      nodeId: string,
      publication: CreatedArtifactPublication | null,
      onBeforeOpen: ((node: EpicNodeRef) => void) | null,
    ) => {
      const cancel = openProjectedSidebarNodeInTabWhenAvailable({
        epicHandle,
        nodeId,
        ...(publication === null ? {} : { publication }),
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
          if (publication === null)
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
      const mode = epicHandle.store.getState().artifactRecordMode;
      const authority =
        mode?.pair === "state2Read1" ? mode.authorityEpoch : null;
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
            const publication = holdCreatedArtifact(
              epicHandle,
              authority,
              result.committedSeq,
              {
                artifactId: result.artifactId,
                parentId: null,
                title: pendingName,
              },
            );
            if (publication === null)
              setAcknowledgedRootCreatePending(
                props.epicId,
                props.panelId,
                result.artifactId,
                pendingName,
              );
            openRootWhenProjected(result.artifactId, publication, (node) => {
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
      epicHandle,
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

function SidebarBulkSelectionActions(props: LeftPanelSlotProps) {
  const lane = useArtifactIndexSelection();
  if (lane !== null) return <IndexedBulkSelectionActions {...props} />;
  return <LegacyBulkSelectionActions {...props} />;
}

function IndexedBulkSelectionActions(props: LeftPanelSlotProps) {
  const treeHidden = useArtifactTreeHidden(props.epicId, props.tabId);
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
        cancelDisabled={requestDelete?.pending === true}
        cancelSelection={selection.cancelSelection}
      />
      <IndexedBulkExportActions index={index} />
      <Separator
        orientation="vertical"
        className="mx-1 h-4 data-vertical:self-center"
      />
      <ArtifactSelectionDeleteButton
        selectedCount={selection.selectedCount}
        pending={requestDelete?.pending === true}
        disabled={treeHidden || requestDelete === null || !canMutate}
        onDelete={requestDelete?.remove}
      />
    </div>
  );
}

function LegacyBulkSelectionActions(props: LeftPanelSlotProps) {
  const treeHidden = useArtifactTreeHidden(props.epicId, props.tabId);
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

      <Separator
        orientation="vertical"
        className="mx-1 h-4 data-vertical:self-center"
      />
      <SidebarBulkDeleteButton
        epicId={props.epicId}
        tabId={props.tabId}
        selection={selection}
        disabled={treeHidden || !canMutate}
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

function openArtifactsByDeleteRoot(
  tabId: string,
  artifacts: ArtifactsSlice,
  roots: readonly string[],
): ReadonlyMap<string, string[]> {
  const open = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const byRoot = new Map<string, string[]>();
  if (open === undefined) return byRoot;
  const selected = new Set(roots);
  for (const tile of Object.values(open.tilesByInstanceId)) {
    if (tile === undefined || !isEpicArtifactKind(tile.type)) continue;
    const visited = new Set<string>();
    let id: string | null = tile.id;
    while (id !== null && !visited.has(id)) {
      if (selected.has(id)) {
        const matches = byRoot.get(id);
        if (matches === undefined) byRoot.set(id, [tile.id]);
        else matches.push(tile.id);
        break;
      }
      visited.add(id);
      id = Object.hasOwn(artifacts.byId, id)
        ? artifacts.byId[id].parentId
        : null;
    }
  }
  return byRoot;
}

function SidebarBulkDeleteButton(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly selection: SidebarBulkSelectionValue;
  readonly disabled: boolean;
}) {
  const { epicId, tabId, selection } = props;
  const handle = useOpenEpicHandle();
  const deleteArtifact = useEpicDeleteArtifactInBatch();
  const hostId = useEpicSessionHostId();
  const applyDeleted = useApplyArtifactDeletes(epicId, tabId);
  const busy = useRef(false);

  const removeSelected = async (): Promise<void> => {
    const ids = selection.selectedVisibleIds;
    const pressed = handle.store.getState();
    if (
      busy.current ||
      props.disabled ||
      ids.length === 0 ||
      !projectionDisplaysArtifactRecords(pressed)
    )
      return;
    busy.current = true;
    selection.setDeletePending(true);
    try {
      const snapshot = pressed.artifacts;
      const artifactDeleteView = pressed.artifactDeleteView?.id ?? null;
      const openIdsByRoot = openArtifactsByDeleteRoot(tabId, snapshot, ids);
      const cards = new Map(
        [...openIdsByRoot].map(([root, openIds]) => [
          root,
          beginArtifactDeletionCards(tabId, [root, ...openIds], handle),
        ]),
      );
      const parents = new Map(
        snapshot.allIds.map((id) => [id, snapshot.byId[id].parentId]),
      );
      let lastArtifacts = snapshot;
      let lastParents = parents;
      const settled = await deleteArtifactSelection({
        ids,
        parents,
        writeQueue: {
          isDeleted: (id) =>
            wholeListArtifactAnswer(handle.store.getState(), id) === "deleted",
          acknowledgeInheritedDelete: (id) => {
            const { markArtifactSelfDeleted } = useEpicCanvasStore.getState();
            cards.get(id)?.acknowledge().forEach(markArtifactSelfDeleted);
            cards.delete(id);
          },
        },
        goesWith: (id, ancestor) => {
          const artifacts = handle.store.getState().artifacts;
          if (artifacts !== lastArtifacts) {
            lastArtifacts = artifacts;
            lastParents = new Map(
              artifacts.allIds.map((id) => [id, artifacts.byId[id].parentId]),
            );
          }
          return (
            !Object.hasOwn(artifacts.byId, id) ||
            hasArtifactAncestor(lastParents, id, ancestor)
          );
        },
        send: async (
          artifactId,
        ): Promise<
          ArtifactDeleteOutcome<
            NonNullable<OwnerHostBatchWriteOutcome["error"]>
          >
        > => {
          const mark =
            cards.get(artifactId) ??
            beginArtifactDeletionCards(tabId, [artifactId], handle);
          cards.delete(artifactId);
          try {
            const { deleted } = await deleteArtifact.mutateAsync({
              epicId,
              artifactId,
              artifactDeleteView,
            });
            if (!deleted) throw new Error("Deletion was refused.");
            const { markArtifactSelfDeleted } = useEpicCanvasStore.getState();
            mark.acknowledge().forEach(markArtifactSelfDeleted);
            return { outcome: "deleted" };
          } catch (reason: unknown) {
            mark.release();
            if (reason instanceof ExpiredEpicWriteOutcomeError)
              return { outcome: "unknown" };
            return {
              outcome: "refused",
              error:
                reason instanceof PoolReplacementAbandonedWriteError
                  ? reason
                  : toHostRpcError(reason, "epic.deleteArtifact"),
            };
          }
        },
      });
      const deleted: string[] = [];
      const definite: OwnerHostBatchWriteOutcome[] = [];
      let unknown = 0;
      for (const [id, result] of settled) {
        if (result.outcome === "deleted") {
          cards.get(id)?.acknowledge();
          deleted.push(id);
        } else {
          cards.get(id)?.release();
          if (result.outcome === "unknown") {
            unknown++;
            continue;
          }
        }
        definite.push({
          kind: "artifact",
          hostId,
          selectedRows: 1,
          error: result.outcome === "refused" ? result.error : null,
        });
      }
      if (unknown > 0 && definite.every(({ error }) => error === null)) {
        toastIndeterminateHostWrite();
      } else {
        toastFromOwnerHostBatchWriteFailuresWithUnconfirmed(
          definite,
          { beforeDispatch: 0, afterDispatch: unknown },
          sidebarBulkDeleteCopy,
        );
      }
      const live = handle.store.getState().artifacts.byId;
      applyDeleted(
        deleted.filter((id) => !Object.hasOwn(live, id)),
        null,
      );
      selection.clearSelectedIds(deleted);
    } finally {
      busy.current = false;
      selection.setDeletePending(false);
    }
  };

  return (
    <ArtifactSelectionDeleteButton
      selectedCount={selection.selectedCount}
      pending={selection.deletePending}
      disabled={props.disabled}
      onDelete={() => void removeSelected()}
    />
  );
}

function ArtifactSelectionDeleteButton({
  selectedCount,
  pending,
  disabled,
  onDelete,
}: {
  readonly selectedCount: number;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onDelete: (() => void) | undefined;
}) {
  return (
    <Button
      type="button"
      variant="destructive-ghost"
      size="icon-sm-touch"
      aria-label={
        selectedCount > 0
          ? `Delete ${selectedCount} selected ${artifactRowNoun(selectedCount)}`
          : "Delete selected artifacts"
      }
      aria-busy={pending}
      data-testid="epic-sidebar-delete-selected-artifacts"
      disabled={selectedCount === 0 || pending || disabled}
      onClick={onDelete}
    >
      {pending ? (
        <AgentSpinningDots
          className={undefined}
          testId="epic-sidebar-delete-selection-progress"
          variant={undefined}
        />
      ) : (
        <Trash2 className="size-4" />
      )}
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
