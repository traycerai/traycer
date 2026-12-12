import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { applyAccountWrite } from "@/lib/persist/preference-storage";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { isCommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { pruneRecoveryTiles } from "@/lib/tab-recovery/history";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import {
  BotsRailAdd,
  BotsRailBody,
  BotsRailCount,
  SkillsRailAdd,
  SkillsRailBody,
  SkillsRailCount,
  ThreadsRailBody,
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
import {
  ArtifactFilterMenu,
  ChatFilterMenu,
} from "@/components/epic-canvas/sidebar/epic-sidebar-filter-menu";
import { CommGraphOpenMenuItem } from "@/components/epic-canvas/comm-graph/comm-graph-open-button";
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
import { ChatTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import { useChatTreeSurface } from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { BotsRailFilter } from "@/components/task-bots/task-panel/task-panel-bots-filter";
import { EpicSidebarMessageHits } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits";
import {
  messageHitsTreeState,
  showsMessageHitsSection,
  useEpicSidebarMessageHits,
} from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import {
  ArtifactReadLifecycleBridge,
  ArtifactTreePanelBody,
} from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { SharingPanel } from "@/components/epic-canvas/panels/epic-sharing/panel";
import { SnapshotGate } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { AddNodeDropdown } from "@/components/epic-canvas/add-node-dropdown";
import { NewConversationModalAction } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import {
  ARTIFACT_PANEL_EXCLUDED_TYPES,
  CHAT_PANEL_EXCLUDED_TYPES,
} from "@/components/epic-canvas/add-node-options";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  botDeleteBlock,
  describeBotDeleteBlock,
} from "@/lib/task-bots/bot-delete-guard";
import {
  leavingBotIds,
  leavingBotIdsOf,
  useBotLeavingStore,
} from "@/stores/task-bots/bot-leaving-store";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { ArtifactsPanelSkeleton } from "@/components/epic-canvas/skeletons/artifacts-panel-skeleton";
import { ChatsPanelSkeleton } from "@/components/epic-canvas/skeletons/chats-panel-skeleton";
import { CommentsPanelSkeleton } from "@/components/epic-canvas/skeletons/comments-panel-skeleton";
import { FileTreePanelSkeleton } from "@/components/epic-canvas/skeletons/file-tree-panel-skeleton";
import { TerminalsPanelSkeleton } from "@/components/epic-canvas/skeletons/terminals-panel-skeleton";
import { CommentSidebarPanel } from "@/components/comments";
import { Sidebar } from "@/components/ui/sidebar";
import { DropLine } from "@/components/ui/drop-line";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DEFAULT_LEFT_PANEL_ID,
  useActiveLeftPanelId,
  useAcknowledgedRootCreatePending,
  useCommentsPanelRevealed,
  useEpicLeftPanelStore,
  useLocalRootCreatePending,
  type RootCreatePanelId,
} from "@/stores/epics/left-panel-store";
import { type LeftPanelId } from "@/lib/left-panel-ids";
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
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  useEpicArtifact,
  useEpicActiveAgentIds,
  useAncestorIds,
  useEpicArtifactRecords,
  useEpicConnectionStatus,
  useEpicPermissionRole,
  useEpicNodeHostIds,
  useEpicSnapshotMeta,
  useEpicTreeIndex,
  useRootIds,
  type EpicArtifactProjection,
  type EpicChatProjection,
  type EpicTreeRecord,
} from "@/lib/epic-selectors";
import {
  describeTreeDeleteDisclosure,
  selectNestedAgentsKnown,
} from "@/lib/epic-tree-cascade";
import { useEpicStore } from "@/hooks/use-epic-store";
import { captureDeleteConfirmation } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import { isEditableRole, mutationDisabledHint } from "@/lib/epic-permissions";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveDisabledPresentation,
} from "@/lib/disabled-presentation";
import { displayTitle } from "@/lib/display-title";
import {
  useEpicArchiveChats,
  useEpicDeleteChatInBatch,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  toastFromOwnerHostBatchWriteFailuresWithUnconfirmed,
  type OwnerHostBatchWriteCopy,
  type OwnerHostBatchWriteOutcome,
} from "@/lib/owner-host-write-error-toast";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useChatArchiveSupported,
  SET_CHAT_ARCHIVED_METHOD,
} from "@/hooks/epic/use-chat-archive-support";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { subscribeRecordWriteRouting } from "@/lib/host/owner-gone-write-routing";
import { readRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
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
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import { cn } from "@/lib/utils";
import {
  Archive,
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
import { GitDiffPanelActions } from "@/components/epic-canvas/git-diff/git-diff-panel-actions";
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
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useRef,
  useState,
  useCallback,
  type ComponentType,
  type ReactNode,
} from "react";
import { SplitResizeHandle } from "@/components/epic-canvas/canvas/resize-handle";
import {
  isSidebarBulkSelectionPanelId,
  rootmostSelectedSidebarIds,
  sidebarIdsStillWithinRoot,
  sidebarBulkDeleteIds,
  sidebarBulkDeleteSelectedRows,
  sidebarBulkDeleteSelectionOrder,
  sidebarIdsWithinRoots,
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
  type SidebarBulkSelectionPanelId,
  type SidebarBulkSelectionValue,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import { useUnreadArtifactReadTargets } from "@/components/epic-canvas/sidebar/epic-sidebar-panel-filters";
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
const CHATS_PANEL_SKELETON = <ChatsPanelSkeleton />;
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
 * Bots, Threads and Skills draw the task's bots lists, which read what the
 * column computes for them once (`TaskRailBotsContext`). Their header carries
 * the list's count and add control, so the list draws no heading of its own.
 * Before the session opens they load like any panel.
 */
const botsRailSlots = (
  slots: Pick<LeftPanelSlots, "Body" | "Count" | "Add" | "Actions">,
): LeftPanelModeSlots => ({
  live: { ...slots, Subtitle: null },
  loading: emptyLoadingSlots(GenericLoadingPanelBody),
});

/** The Bots header's filter: workers, working ones, archived ones. */
function BotsPanelActions(props: LeftPanelHeaderSlotProps) {
  return <BotsRailFilter epicId={props.epicId} />;
}

const PANEL_SLOTS_BY_ID: Readonly<Record<LeftPanelId, LeftPanelModeSlots>> = {
  bots: botsRailSlots({
    Body: BotsRailBody,
    Count: BotsRailCount,
    Add: BotsRailAdd,
    Actions: BotsPanelActions,
  }),
  threads: botsRailSlots({
    Body: ThreadsRailBody,
    Count: null,
    Add: null,
    Actions: null,
  }),
  skills: botsRailSlots({
    Body: SkillsRailBody,
    Count: SkillsRailCount,
    Add: SkillsRailAdd,
    Actions: null,
  }),
  chats: {
    live: {
      Body: ChatsPanelBody,
      Count: null,
      Add: null,
      Actions: ChatsPanelActions,
      Subtitle: null,
    },
    loading: emptyLoadingSlots(ChatsLoadingPanelBody),
  },
  terminals: {
    live: {
      Body: TerminalsPanelBody,
      Count: null,
      Add: TerminalsPanelActions,
      Actions: null,
      Subtitle: null,
    },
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
    loading: emptyLoadingSlots(GenericLoadingPanelBody),
  },
  artifacts: {
    live: {
      Body: ArtifactsPanelBody,
      Count: null,
      Add: null,
      Actions: ArtifactsPanelActions,
      Subtitle: null,
    },
    loading: emptyLoadingSlots(ArtifactsLoadingPanelBody),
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
    loading: emptyLoadingSlots(CommentsLoadingPanelBody),
  },
};

type LeftPanelDefinitionMode = keyof LeftPanelModeSlots;

function buildLeftPanelDefinitionsById(
  mode: LeftPanelDefinitionMode,
): ReadonlyMap<LeftPanelId, LeftPanelDefinition> {
  return new Map(
    LEFT_PANEL_DEFINITIONS.map((definition) => [
      definition.id,
      { ...definition, ...PANEL_SLOTS_BY_ID[definition.id][mode] },
    ]),
  );
}

const EPIC_LEFT_PANEL_DEFINITIONS_BY_ID: ReadonlyMap<
  LeftPanelId,
  LeftPanelDefinition
> = buildLeftPanelDefinitionsById("live");

const EPIC_LEFT_PANEL_LOADING_DEFINITIONS_BY_ID: ReadonlyMap<
  LeftPanelId,
  LeftPanelDefinition
> = buildLeftPanelDefinitionsById("loading");

function getLeftPanelDefinition(
  definitionsById: ReadonlyMap<LeftPanelId, LeftPanelDefinition>,
  panelId: LeftPanelId,
): LeftPanelDefinition {
  const definition = definitionsById.get(panelId);
  if (definition === undefined) {
    throw new Error(`No definition registered for left panel "${panelId}"`);
  }
  return definition;
}

/** Hands a panel's live title, body and header slots to a surface that lays them out without the rail. */
export function EpicLeftPanelSlots(props: {
  readonly panelId: LeftPanelId;
  readonly children: (panel: LeftPanelDefinition) => ReactNode;
}): ReactNode {
  return props.children(
    getLeftPanelDefinition(EPIC_LEFT_PANEL_DEFINITIONS_BY_ID, props.panelId),
  );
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
  activePanelId: LeftPanelId,
  context: LeftPanelAvailabilityContext,
  definitionsById: ReadonlyMap<LeftPanelId, LeftPanelDefinition>,
): DisplayedPanels {
  const isVisiblePanel = (panelId: LeftPanelId): boolean =>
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
  const activePanelId = useActiveLeftPanelId(tabId);
  const rail = useLayoutRail();
  const commentsPanelRevealed = useCommentsPanelRevealed(tabId);
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const activeArtifact = useEpicArtifact(activeArtifactId);
  const hasActiveCommentableArtifact =
    activeArtifact !== null &&
    "kind" in activeArtifact &&
    isCommentArtifactKind(activeArtifact.kind);
  // The PR panel records presence under the canvas host.
  const canvasHostId = useCanvasHostId();
  const hasPullRequests = usePrPresenceStore(
    selectPrScopeHasItems(canvasHostId, epicId),
  );
  const visibilityOverrideById = usePanelVisibilityOverrides();
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  const availabilityContext = useMemo<LeftPanelAvailabilityContext>(
    () =>
      retainDisplayedPrPanel(rail, activePanelId, {
        commentsPanelRevealed,
        hasActiveCommentableArtifact,
        hasPullRequests,
        localHostRunsSimulators,
        hasSimulatorRecords,
        visibilityOverrideById,
      }),
    [
      rail,
      activePanelId,
      commentsPanelRevealed,
      hasActiveCommentableArtifact,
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
        EPIC_LEFT_PANEL_DEFINITIONS_BY_ID,
      ),
    [activePanelId, availabilityContext, rail],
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
      <ArtifactReadLifecycleBridge epicId={epicId} tabId={tabId} />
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
  const { localHostRunsSimulators, hasSimulatorRecords } =
    useSimulatorPanelAvailability();
  const availabilityContext = useMemo<LeftPanelAvailabilityContext>(
    () =>
      retainDisplayedPrPanel(rail, activePanelId, {
        commentsPanelRevealed,
        hasActiveCommentableArtifact: false,
        hasPullRequests,
        localHostRunsSimulators,
        hasSimulatorRecords,
        visibilityOverrideById,
      }),
    [
      rail,
      activePanelId,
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
 * Agents and Artifacts through it, so they read as they do on desktop.
 */
export function EpicLeftPanelLoneSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: LeftPanelId;
}): ReactNode {
  return (
    <LeftPanelSection
      epicId={props.epicId}
      tabId={props.tabId}
      panel={getLeftPanelDefinition(
        EPIC_LEFT_PANEL_DEFINITIONS_BY_ID,
        props.panelId,
      )}
      collapsible={false}
      collapsed={false}
    />
  );
}

function PanelBodyDropRegion(props: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {props.children}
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
          // A lone panel IS the sidebar body, so it is never collapsible and
          // a flag left in a record by a pair the user has since taken apart
          // is inert rather than obeyed (L-157).
          collapsible={false}
          collapsed={false}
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
  top: LeftPanelId,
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
 * weights are the open members' alone. That is what makes a per-section collapse
 * safe here and unsafe on a lone panel - a lone panel has no other member to
 * hand its space to, so a lone collapsed panel would leave an empty column.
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
  // At least one member is open, whatever the flags say (L-170, L-181). The
  // flags are per panel and outlive the stack: unstacking or hiding the one
  // member that was open leaves a stack of members that were all collapsed,
  // and drawing that as title rows over an empty column is the state the
  // last-open rule exists to rule out. The top member opens in that case; its
  // flag is left alone, so the rule costs nothing once another member opens.
  const { collapsedFlags, expanded, fractions, referenceSum } = useMemo(() => {
    const allCollapsed = panels.every(
      (panel) => collapsedById[panel.id] === true,
    );
    const flags = panels.map(
      (panel, index) =>
        collapsedById[panel.id] === true && !(allCollapsed && index === 0),
    );
    const open = panels.filter((_panel, index) => !flags[index]);
    const fallback = 100 / open.length;
    const weights = open.map((panel) => {
      const stored = weightsByPanelId[panel.id];
      if (stored === undefined || stored <= 0) return fallback;
      return stored;
    });
    const sum = weights.reduce((acc, weight) => acc + weight, 0);
    return {
      collapsedFlags: flags,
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
  // Whether this member may be collapsed: never the last expanded one of the
  // stack (L-170, L-181). A member that is collapsed keeps its control,
  // because that control is its Expand.
  const collapsibleFor = (collapsed: boolean): boolean =>
    collapsed || expanded.length > 1;
  // The open members split the column on their stored weights with a handle
  // between each two; a collapsed member is its header alone, drawn inside
  // the split child of the open member above it (or ahead of the split when
  // it is above them all), so every handle sits between two split children
  // and resizes only open members.
  const leading: ReactNode[] = [];
  const groups: { panel: LeftPanelDefinition; trailing: ReactNode[] }[] = [];
  panels.forEach((panel, index) => {
    const collapsed = collapsedFlags[index];
    const section = (
      <LeftPanelSection
        key={panel.id}
        epicId={epicId}
        tabId={tabId}
        panel={panel}
        collapsible={collapsibleFor(collapsed)}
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

function LeftPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panel: LeftPanelDefinition;
  /** Whether this section offers a collapse control at all (L-157, L-170). */
  readonly collapsible: boolean;
  readonly collapsed: boolean;
}) {
  if (
    isSidebarBulkSelectionPanelId(props.panel.id) &&
    props.panel.Actions !== null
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
  return (
    <LeftPanelSectionContent
      epicId={props.epicId}
      tabId={props.tabId}
      panel={props.panel}
      collapsible={props.collapsible}
      collapsed={props.collapsed}
    />
  );
}

function LeftPanelSectionContent(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panel: LeftPanelDefinition;
  readonly collapsible: boolean;
  readonly collapsed: boolean;
}) {
  const Body = props.panel.Body;
  // Both facts are decided by the BODY, which is the only thing that can see
  // the stack: whether this section may be collapsed at all, and whether it
  // is. A lone panel is never either (L-157), and the last expanded member of
  // a stack is never collapsible (L-170).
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
        panel={props.panel}
        collapsible={props.collapsible}
        collapsed={collapsed}
      />
      {collapsed ? null : (
        <PanelBodyDropRegion>
          <Body epicId={props.epicId} tabId={props.tabId} />
        </PanelBodyDropRegion>
      )}
      <PanelSectionDropLine tabId={props.tabId} panelId={props.panel.id} />
    </section>
  );
}

/**
 * Where a stacked section being reordered would land, drawn on the edge of
 * the section it lands beside (L-181). Re-renders only when that preview
 * names this section.
 */
function PanelSectionDropLine(props: {
  readonly tabId: string;
  readonly panelId: LeftPanelId;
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

function ChatsPanelBody(props: LeftPanelBodyProps) {
  // Asked here and placed by the tree, so the panel's one search box drives
  // both readers - the tree's title filter and the index's message hits - off
  // a single request, and the tree's empty state knows what the messages below
  // it found. See `epic-sidebar-message-hits-state.ts`.
  const hits = useEpicSidebarMessageHits({
    epicId: props.epicId,
    tabId: props.tabId,
  });
  const hitsState = messageHitsTreeState(hits.status);
  const messageHits = {
    state: hitsState,
    node: showsMessageHitsSection(hitsState) ? (
      <EpicSidebarMessageHits state={hits} />
    ) : null,
  };
  return (
    <SnapshotGate skeleton={CHATS_PANEL_SKELETON}>
      <SidebarReparentPanelDropZone
        epicId={props.epicId}
        viewTabId={props.tabId}
        panelId="chats"
      >
        <ChatTreePanelBody
          epicId={props.epicId}
          tabId={props.tabId}
          messageHits={messageHits}
        />
      </SidebarReparentPanelDropZone>
    </SnapshotGate>
  );
}

function ArtifactsPanelBody(props: LeftPanelBodyProps) {
  return (
    <SnapshotGate skeleton={ARTIFACTS_PANEL_SKELETON}>
      <SidebarReparentPanelDropZone
        epicId={props.epicId}
        viewTabId={props.tabId}
        panelId="artifacts"
      >
        <ArtifactTreePanelBody epicId={props.epicId} tabId={props.tabId} />
      </SidebarReparentPanelDropZone>
    </SnapshotGate>
  );
}

function CommentsPanelBody(props: LeftPanelBodyProps) {
  return (
    <SnapshotGate skeleton={COMMENTS_PANEL_SKELETON}>
      <CommentsPanelBodyLive epicId={props.epicId} tabId={props.tabId} />
    </SnapshotGate>
  );
}

function ChatsLoadingPanelBody(): ReactNode {
  return CHATS_PANEL_SKELETON;
}

function ArtifactsLoadingPanelBody(): ReactNode {
  return ARTIFACTS_PANEL_SKELETON;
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

function CommentsPanelBodyLive(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const activeArtifactId = useActiveEpicArtifactId(props.tabId);
  // Normally unreachable - the panel is revealed by an artifact that has
  // comments. Reachable once a user checks Comments in the rail context menu,
  // which keeps the panel there regardless of what the canvas is showing.
  if (activeArtifactId === null) {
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
  return (
    <CommentSidebarPanel
      epicId={props.epicId}
      activeArtifactId={activeArtifactId}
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

// Display title for a projection: artifacts carry a `kind`; a chat falls back
// to its kind's untitled name ("New bot", "New thread", "Untitled worker") when
// its stored title is empty.
function epicArtifactRecordDisplayTitle(
  record: EpicArtifactProjection | EpicChatProjection,
  chatKind: ChatTitleKind,
): string {
  if ("kind" in record) return displayTitle(record.title, record.kind);
  return displayTitle(record.title, chatKind);
}

function CommentsPanelSubtitle(props: LeftPanelSlotProps) {
  const activeArtifactId = useActiveEpicArtifactId(props.tabId);
  const artifactRecord = useEpicArtifact(activeArtifactId);
  const chatKind = useChatTitleKind(artifactRecord?.id ?? null);
  if (artifactRecord === null) return null;
  return (
    <p className="truncate text-overline text-muted-foreground">
      {epicArtifactRecordDisplayTitle(artifactRecord, chatKind)}
    </p>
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
  const nestedAgentsKnown = useEpicStore(selectNestedAgentsKnown);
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
    panelId,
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
  const botLeaving = useBotLeavingStore((state) => state.leaving);
  const botBlockedReason = useEpicStore((state) => {
    if (pendingBulkDeleteIds === null) return null;
    const block = botDeleteBlock(
      state,
      pendingBulkDeleteIds,
      leavingBotIdsOf(botLeaving, props.epicId),
    );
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
        sessionHostId,
      });
      return route === "unavailable" ? [record.name] : [];
    });
    return describeBlockedChatWrites(blockedTitles);
  }, [chatsById, pendingDeleteIds, recordById, sessionHostId, tree]);
  const blockedDeleteReason = botBlockedReason ?? routeBlockedReason;

  const confirmedArtifacts = useEpicStore((state) =>
    pendingDeleteIds !== null ? state.artifacts : null,
  );
  const handleConfirmDelete = useCallback(() => {
    if (pendingDeleteIds === null || deletePending) return;
    // The dialog's confirm is already disabled while this is non-null; the
    // check is here too because a keyboard submit is not the button.
    if (blockedDeleteReason !== null || readUnavailable()) return;
    const deleteIds = sidebarBulkDeleteIds({
      ids: pendingDeleteIds,
      tree,
      isAgentId: (id) => isAgentRecord(recordById.get(id)),
    });
    const now = epicHandle.store.getState();
    // The bots this deletes are leaving from here on, so no other bot's
    // archive or delete counts on one of them.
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
    if (botDeleteBlock(now, deleteIds, leavingBotIds(props.epicId)) !== null) {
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
    targets.forEach((target) => {
      markArtifactSelfDeleted(target.id);
    });
    setDeletePending(true);
    const agentHostId = (target: (typeof targets)[number]): string | null =>
      target.kind === "chat"
        ? (chatsById[target.id]?.hostId ?? sessionHostId)
        : (recordById.get(target.id)?.hostId ?? sessionHostId);
    void Promise.allSettled(
      targets.map((target) => {
        switch (target.kind) {
          case "artifact":
            return deleteArtifact.mutateAsync({
              epicId: props.epicId,
              artifactId: target.id,
              ...captureDeleteConfirmation({
                taskId: props.epicId,
                artifactId: target.id,
                artifacts: confirmedArtifacts,
              }),
            });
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
        pruneRecoveryTiles(
          (tile, epicId) =>
            epicId === props.epicId &&
            tile.type !== "chat" &&
            successfulIds.includes(tile.id),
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
        const openTargets = targets.flatMap((target, index) => {
          if (
            target.kind !== "artifact" ||
            results[index].status !== "fulfilled"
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
          if (results[index].status === "rejected") {
            unmarkArtifactSelfDeleted(target.id);
          }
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
    // Only the agent arm has a readiness question to ask: an artifact's
    // subtree is artifacts, which are doc-sourced and have no record plane to
    // lag behind.
    return panelId === "chats"
      ? describeTreeDeleteDisclosure({
          tree,
          kind: "agent",
          includeNestedAgents: false,
          nodeIds,
          nestedAgentsKnown,
        })
      : describeTreeDeleteDisclosure({
          tree,
          kind: "artifact",
          nodeIds,
          restoreAvailable,
        });
  }, [nestedAgentsKnown, panelId, pendingDeleteIds, restoreAvailable, tree]);

  return (
    <ConfirmDestructiveDialog
      blockedReason={blockedDeleteReason ?? (deleteUnavailable ? "" : null)}
      open={pendingDeleteIds !== null}
      onOpenChange={(open) => {
        if (!open) closeDeleteDialog();
      }}
      title={describeSidebarBulkDeleteTitle(
        panelId,
        pendingDeleteIds,
        recordById,
      )}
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

/** The bulk delete's one notice, named for what the selection holds. */
function sidebarBulkDeleteCopy(
  targets: readonly { readonly kind: SidebarDeleteTargetKind }[],
): OwnerHostBatchWriteCopy {
  const hasArtifacts = targets.some((target) => target.kind === "artifact");
  const hasAgents = targets.some((target) => target.kind !== "artifact");
  // The Workers panel's own noun, as its confirmation counts the selection.
  let noun = panelRowNoun("chats", 2);
  let single = `Couldn't delete ${panelRowNoun("chats", 1)}.`;
  if (hasArtifacts && hasAgents) {
    noun = "items";
    single = "Couldn't delete item.";
  } else if (hasArtifacts) {
    noun = "artifacts";
    single = "Couldn't delete artifact.";
  }
  return {
    single,
    partial: (applied, failed) =>
      `Deleted ${applied} of ${applied + failed} selected ${noun}. ${failed} couldn't be deleted.`,
    none: (attempted) =>
      `Couldn't delete any of the ${attempted} selected ${noun}.`,
    unconfirmed: (attempted) =>
      `Couldn't confirm all ${attempted} selected ${noun} were deleted. Check them and delete any that weren't.`,
  };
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

interface SelectedChatArchiveAction {
  /** The host each archive goes to answers the method; false hides the button. */
  readonly supported: boolean;
  /**
   * The row's own Archive rule refuses a selected row: its computer cannot
   * take the archive, whoever serves, or it is unadopted while Traycer cloud
   * serves. The button is drawn disabled, with no copy of its own.
   */
  readonly blocked: boolean;
  readonly pending: boolean;
  readonly selectedHasActiveAgent: boolean;
  readonly archiveSelected: () => void;
}

function useSelectedChatArchive(canMutate: boolean): SelectedChatArchiveAction {
  const selection = useSidebarBulkSelection();
  const archiveChats = useEpicArchiveChats();
  const activeAgentIds = useEpicActiveAgentIds();
  const tree = useEpicTreeIndex();
  const latestTreeRef = useRef(tree);
  useLayoutEffect(() => {
    latestTreeRef.current = tree;
  }, [tree]);
  const epicId = useOpenEpicHandle().epicId;
  const sessionHostId = useEpicSessionHostId();
  const selectedRootIds = useMemo(
    () =>
      rootmostSelectedSidebarIds({
        ids: selection.selectedVisibleIds,
        tree,
      }),
    [selection.selectedVisibleIds, tree],
  );
  const ownerHostIds = useEpicNodeHostIds(selectedRootIds);
  const chatsById = useChatsByIdForWriteRoute();
  const localHostId = useReactiveLocalHostId();
  // Each record is gated on the host its archive will be SENT to (a live
  // stand-in when its owner is down), as the row's own control is.
  const supported = useSyncExternalStore(subscribeRecordWriteRouting, () =>
    (ownerHostIds.length === 0 ? [sessionHostId] : ownerHostIds).every(
      (ownerHostId) => {
        const hostId = readRecordWriteServingHostId(
          ownerHostId ?? sessionHostId,
          "epic.setChatArchived",
          sessionHostId,
        );
        return (
          hostId !== null &&
          getNegotiatedHostMethods(hostId)?.has(SET_CHAT_ARCHIVED_METHOD) ===
            true
        );
      },
    ),
  );
  // Bulk Delete's rule, for the archive: an unadopted row blocks only while
  // the cloud serves, as before on a computer.
  const blocked = useSyncExternalStore(subscribeRecordWriteRouting, () => {
    const servedByCloud =
      useSelectionAuthorityStore.getState().servingPeer?.kind === "pool";
    return selectedRootIds.some((chatId) => {
      const route = readChatWriteRoute({
        chatsById,
        isChatRow: true,
        nodeId: chatId,
        sessionHostId,
        method: "epic.setChatArchived",
        readLocalHostId: () => localHostId,
      });
      return (
        route === "computer-needed" ||
        (servedByCloud && route === "unavailable")
      );
    });
  });
  const selectedHasActiveAgent =
    sidebarIdsWithinRoots({
      ids: [...activeAgentIds],
      rootIds: selectedRootIds,
      tree,
    }).length > 0;
  const archiveSelected = useCallback(() => {
    if (
      selection.panelId !== "chats" ||
      !supported ||
      blocked ||
      !canMutate ||
      archiveChats.isPending ||
      selectedRootIds.length === 0 ||
      selectedHasActiveAgent
    ) {
      return;
    }
    archiveChats.mutate(
      {
        epicId,
        chats: selectedRootIds.map((chatId, index) => {
          // Archiving a root hides its subtree, so its request stands for
          // the root and every selected row beneath it at the gesture. A
          // collaborator can move or delete one of those rows while the
          // request is in flight; the latest tree at settlement says which it
          // still covers.
          const coveredIds = sidebarIdsWithinRoots({
            ids: selection.selectedVisibleIds,
            rootIds: [chatId],
            tree,
          });
          return {
            chatId,
            hostId: ownerHostIds[index] ?? sessionHostId,
            selectedRows: coveredIds.length,
            coveredRows: () =>
              sidebarIdsStillWithinRoot({
                ids: coveredIds,
                rootId: chatId,
                tree: latestTreeRef.current,
              }).length,
          };
        }),
        archived: true,
      },
      {
        onSuccess: (results) => {
          const successfulRootIds = selectedRootIds.filter(
            (_id, index) => results[index].status === "fulfilled",
          );
          // Checkboxes stay interactive while the batch is pending. Clear each
          // successful root even if projection already removed it, plus only
          // the descendants still beneath it in the latest committed tree.
          // That includes collaborators' additions without clearing children
          // they moved elsewhere while the request was in flight.
          const latestTree = latestTreeRef.current;
          const successfulSubtreeIds = new Set([
            ...successfulRootIds,
            ...sidebarIdsWithinRoots({
              ids: Object.keys(latestTree.nodeById),
              rootIds: successfulRootIds,
              tree: latestTree,
            }),
          ]);
          selection.clearSelectedIds([...successfulSubtreeIds]);
          // If a collaborator moves a selected row beneath this root after
          // the response snapshot, the later archive projection can be the
          // event that removes the final selection. Arm that one projection
          // path so it exits instead of leaving a zero-selected toolbar.
          if (successfulRootIds.length > 0) {
            selection.armSelectablePruneExit(successfulRootIds);
          }
        },
      },
    );
  }, [
    archiveChats,
    blocked,
    canMutate,
    epicId,
    ownerHostIds,
    sessionHostId,
    selectedHasActiveAgent,
    selectedRootIds,
    selection,
    supported,
    tree,
  ]);
  return {
    supported,
    blocked,
    pending: archiveChats.isPending,
    selectedHasActiveAgent,
    archiveSelected,
  };
}

function describeSidebarBulkDeleteTitle(
  panelId: SidebarBulkSelectionPanelId,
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
  return `Delete ${ids.length} selected ${panelRowNoun(panelId, ids.length)}?`;
}

/**
 * Plural noun naming a panel's rows in user-facing copy.
 *
 * Deliberately NOT the panel `id`: the id is an internal identifier on the
 * compatibility boundary (`"chats"`), and interpolating it directly produced
 * "Delete 3 selected chats" - copy that silently drifts from the panel's own
 * title, so the Workers panel's rows are **workers**.
 *
 * `count` selects number: the delete button is enabled from one row, so a
 * plural-only noun produced "Delete 1 selected workers".
 */
function panelRowNoun(panelId: LeftPanelId, count: number): string {
  if (panelId === "chats") return count === 1 ? "worker" : "workers";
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
  return useCallback(() => {
    collapseAll(tabId, panelId, expandedIds);
  }, [collapseAll, expandedIds, panelId, tabId]);
}

export function TreePanelActions(props: TreePanelActionsProps) {
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const canEdit = isEditableRole(permissionRole);
  const canMutate = canEdit && !isDisconnected;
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
  const artifactsPresentation = resolveDisabledPresentation(
    artifactsAddDisabled,
    artifactsDisabledTooltip,
  );

  const handleArtifactMenuOpenChange = useCallback(
    (open: boolean) => {
      setPanelHeaderMenuOpen(props.tabId, props.panelId, "create", open);
    },
    [props.panelId, props.tabId, setPanelHeaderMenuOpen],
  );

  if (props.panelId === "chats") {
    return (
      <NewConversationModalAction
        epicId={props.epicId}
        tabId={props.tabId}
        parentId={null}
        size="icon-sm"
        disabled={!canMutate || addIsPending}
        disabledTooltip={mutationDisabledHint(permissionRole, isDisconnected)}
        triggerLabel={props.addLabel}
        triggerTestId={props.triggerTestId}
        actionRevealClassName=""
      />
    );
  }

  return (
    <AddNodeDropdown
      open={artifactMenuOpen}
      onOpenChange={handleArtifactMenuOpenChange}
      menuPlacement="header"
      menuTestId={props.menuTestId}
      itemTestId={props.itemTestId}
      onAdd={addRoot}
      excludeTypes={props.excludeTypes}
      disabledTypes={undefined}
      disabled={artifactsAddDisabled}
      disabledTooltip={artifactsDisabledTooltip}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-sm"
        aria-label={props.addLabel}
        aria-disabled={artifactsPresentation.ariaDisabled ? true : undefined}
        data-testid={props.triggerTestId}
        className={cn(ARIA_DISABLED_TRIGGER_CLASS)}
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

function ChatsPanelActions(props: LeftPanelHeaderSlotProps) {
  const selection = useSidebarBulkSelection();
  const canArchive = useChatArchiveSupported();
  const collapseAll = useCollapseAllPanelAction(props.tabId, "chats");
  const surface = useChatTreeSurface();
  if (selection.selectionMode) return <SidebarBulkSelectionActions />;
  return (
    <div className="flex items-center gap-0.5">
      {props.mode === "search" || surface !== null ? null : (
        <TreePanelActions
          epicId={props.epicId}
          tabId={props.tabId}
          panelId="chats"
          addLabel="Add agent"
          menuTestId="epic-sidebar-add-chat-root-menu"
          triggerTestId="epic-sidebar-add-chat-root"
          itemTestId={(type) => `epic-sidebar-add-chat-root-${type}`}
          excludeTypes={CHAT_PANEL_EXCLUDED_TYPES}
        />
      )}
      {props.mode === "search" || surface?.addBot == null ? null : (
        <SurfaceAddBotButton addBot={surface.addBot} />
      )}
      <ChatHeaderMoreMenu
        epicId={props.epicId}
        tabId={props.tabId}
        searching={props.mode === "search"}
        onCollapseAll={collapseAll}
      />
      <ChatFilterMenu
        epicId={props.epicId}
        tabId={props.tabId}
        canArchive={canArchive}
      />
    </div>
  );
}

/**
 * The panel's "+" on a surface that mounts the panel with its header (the
 * phone's task drawer): the Bots tab's "Add a bot", in place of the New
 * Conversation dialog the desktop opens.
 */
function SurfaceAddBotButton(props: { readonly addBot: () => void }) {
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label="Add a bot"
      data-testid="epic-sidebar-add-chat-root"
      onClick={props.addBot}
    >
      <Plus className="size-4" />
    </Button>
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
  panelId: LeftPanelId,
): {
  readonly open: boolean;
  readonly handleOpenChange: (open: boolean) => void;
  readonly openPanelSearch: () => void;
} {
  const open = usePanelHeaderMenuOpen(tabId, panelId, "more");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const openSearch = usePanelHeaderSearchStore((state) => state.openSearch);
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
    openSearch(tabId, panelId, "");
  }, [openSearch, panelId, setMenuOpen, tabId]);
  return { open, handleOpenChange, openPanelSearch };
}

function ChatHeaderMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly searching: boolean;
  readonly onCollapseAll: () => void;
}) {
  const selection = useSidebarBulkSelection();
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const menu = useHeaderMenu(props.tabId, "chats");
  const selectionEnabled = selection.canSelect && connectionStatus !== "closed";
  const placement = useHeaderMenuPlacement();

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.handleOpenChange}>
      <PanelHeaderMoreMenuTrigger
        label="More worker actions"
        testId="epic-sidebar-more-chats"
      />
      <DropdownMenuContent
        side={placement.side}
        align={placement.align}
        sideOffset={8}
        avoidCollisions={placement.avoidCollisions}
        className="w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-56"
      >
        {props.searching ? null : (
          <DropdownMenuItem
            onSelect={menu.openPanelSearch}
            data-testid="epic-sidebar-more-search-chats"
          >
            <Search className="size-4" />
            Search workers
          </DropdownMenuItem>
        )}
        <CommGraphOpenMenuItem epicId={props.epicId} disabled={false} />
        <DropdownMenuItem onSelect={props.onCollapseAll}>
          <CopyMinus className="size-4" />
          Collapse all
        </DropdownMenuItem>
        {isEditableRole(permissionRole) ? (
          <DropdownMenuItem
            disabled={!selectionEnabled}
            onSelect={selection.enterSelectionMode}
          >
            <ListChecks className="size-4" />
            Select workers
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArtifactHeaderMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly searching: boolean;
  readonly onCollapseAll: () => void;
}) {
  const selection = useSidebarBulkSelection();
  const searchAvailable = useArtifactSearchAvailable();
  const menu = useHeaderMenu(props.tabId, "artifacts");
  const placement = useHeaderMenuPlacement();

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
        <DropdownMenuItem onSelect={props.onCollapseAll}>
          <CopyMinus className="size-4" />
          Collapse all
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!selection.canSelect}
          onSelect={selection.enterSelectionMode}
        >
          <ListChecks className="size-4" />
          Select artifacts
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArtifactsPanelActions(props: LeftPanelHeaderSlotProps) {
  const selection = useSidebarBulkSelection();
  const unreadArtifacts = useUnreadArtifactReadTargets(props.epicId);
  const markRead = useArtifactReadStateStore((state) => state.markRead);
  const collapseAll = useCollapseAllPanelAction(props.tabId, "artifacts");
  const markAllRead = useCallback(() => {
    unreadArtifacts.forEach((artifact) => {
      markRead(props.epicId, artifact.id, artifact.updatedAt);
    });
  }, [markRead, props.epicId, unreadArtifacts]);
  if (selection.selectionMode) return <SidebarBulkSelectionActions />;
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
        onCollapseAll={collapseAll}
      />
      <ArtifactFilterMenu
        epicId={props.epicId}
        tabId={props.tabId}
        onMarkAllRead={markAllRead}
        markAllReadDisabled={unreadArtifacts.length === 0}
      />
    </div>
  );
}

function SidebarSelectedChatArchiveButton(props: {
  readonly visible: boolean;
  readonly selectedCount: number;
  readonly canMutate: boolean;
  readonly action: SelectedChatArchiveAction;
}) {
  if (!props.visible || !props.action.supported) return null;
  const label =
    props.selectedCount > 0
      ? `Archive ${props.selectedCount} selected ${panelRowNoun("chats", props.selectedCount)}`
      : "Archive selected workers";
  return (
    <TooltipWrapper
      label={
        props.action.selectedHasActiveAgent
          ? "Wait for selected workers to finish"
          : "Archive selected workers"
      }
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          data-testid="epic-sidebar-archive-selected-chats"
          disabled={
            props.selectedCount === 0 ||
            !props.canMutate ||
            props.action.blocked ||
            props.action.pending ||
            props.action.selectedHasActiveAgent
          }
          onClick={props.action.archiveSelected}
        >
          {props.action.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <Archive className="size-4" />
          )}
        </Button>
      </span>
    </TooltipWrapper>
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

function SidebarBulkSelectionActions() {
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
  const chatArchive = useSelectedChatArchive(canMutate);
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
      <span
        className="mr-1 whitespace-nowrap text-ui-xs font-medium text-foreground @max-[21rem]:hidden"
        data-testid="epic-sidebar-artifact-selection-count"
        aria-live="polite"
      >
        {selection.selectedCount} selected
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={!selection.canSelect || chatArchive.pending}
        onClick={
          selection.allVisibleSelected
            ? selection.deselectAllVisible
            : selection.selectAllVisible
        }
      >
        {selection.allVisibleSelected ? "Deselect all" : "Select all"}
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
            disabled={selection.deletePending || chatArchive.pending}
            onClick={selection.cancelSelection}
          >
            <X className="size-3.5" />
          </Button>
        </span>
      </TooltipWrapper>
      {selection.panelId === "artifacts" ? (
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
      ) : null}
      <SidebarSelectedChatArchiveButton
        visible={selection.panelId === "chats"}
        selectedCount={selection.selectedCount}
        canMutate={canMutate}
        action={chatArchive}
      />
      <SidebarBulkDeleteButton
        selection={selection}
        disabled={!canMutate || deleteUnavailable || chatArchive.pending}
        readUnavailable={readUnavailable}
      />
    </div>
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
          ? `Delete ${selection.selectedCount} selected ${panelRowNoun(selection.panelId, selection.selectedCount)}`
          : `Delete selected ${panelRowNoun(selection.panelId, 0)}`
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
  const setActivePanelId = useEpicLeftPanelStore((s) => s.setActivePanelId);
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label="Close comments"
      data-testid="epic-sidebar-comments-close"
      onClick={() => setActivePanelId(props.tabId, DEFAULT_LEFT_PANEL_ID)}
    >
      <X className="size-4" />
    </Button>
  );
}
