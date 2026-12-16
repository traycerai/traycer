import {
  useNewTaskHandoff,
  useOpeningTaskHostId,
  useTaskAwaitingFirstSession,
  useTaskInventoryLoading,
} from "@/stores/epics/use-new-task-handoff";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type {
  GitListChangedFilesResponse,
  GitListChangedFilesResponseV11,
  WorktreeBindingSelectorRowV12,
} from "@traycer/protocol/host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  classifyBindingsFailure,
  type BindingsFailure,
} from "@/lib/worktree/bindings-failure";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  useGitDiffPanelSurfaceKey,
  useSurfaceHostClient,
  useSurfaceHostPinWithDefault,
} from "@/hooks/host/use-surface-host-pin";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { useGitPrefetchWorktreeStatus } from "@/hooks/git/use-git-prefetch-worktree-status";
import { useGitCapabilitiesQuery } from "@/hooks/git/use-git-capabilities-query";
import { useGitListChangedFilesSubscription } from "@/hooks/git/use-git-list-changed-files-subscription";
import { useGitListChangedFilesWithSubmodules } from "@/hooks/git/use-git-list-changed-files-with-submodules";
import { useRefreshSpinner } from "@/hooks/use-refresh-spinner";
import { gitQueryKeys } from "@/lib/query-keys/git-query-keys";
import { formatGitWorktreeLabel } from "@/lib/git/worktree-label";
import { buildSubmoduleNodes } from "@/lib/git/git-repo-tree";
import type {
  GitDiffRepoSwitcherRootCounts,
  GitDiffRepoSwitcherRootInput,
} from "@/lib/git/git-diff-repo-switcher";
import { useGitSubmoduleSnapshotRefresh } from "@/hooks/git/use-git-submodule-snapshot-refresh";
import {
  selectGitPanelEpicState,
  useGitPanelStore,
  type GitPanelSelectedRepo,
} from "@/stores/epics/git-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { worktreeRowKey } from "@/lib/worktree/worktree-row-key";
import { isGitSelectable } from "@/lib/worktree/worktree-git-selectable";
import { isWorkspaceResolvePending } from "@traycer-clients/shared/worktree/worktree-row-state";
import { withoutResolvedMissingRows } from "@/lib/worktree/worktree-row-resolved-missing";
import { getBasename } from "@/lib/path/cross-platform-path";
import { WorkspacePickerWithOpener } from "@/components/worktree/workspace-picker-with-opener";
import { WorktreePickerHostSection } from "@/components/worktree/worktree-picker-host-section";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import { namesHostOutsideSurface } from "@/components/epics/sweep-host-model";
import { CapabilityGate } from "./capability-gate";
import {
  GitDiffRefreshContext,
  usePublishGitDiffRefresh,
} from "./git-diff-panel-refresh";
import { GitDiffPanelInlineActions } from "./git-diff-panel-actions";
import { DiffLoadingSkeleton } from "./diff-loading-skeleton";
import { GitBindingsUnreadable } from "./empty-states/git-bindings-unreadable";
import { GitHostUnreachable } from "./empty-states/git-host-unreachable";
import { GitRootsUnavailable } from "./empty-states/git-roots-unavailable";
import { NoGitWorktrees } from "./empty-states/no-git-worktrees";
import { GitDiffRepoSwitcher } from "./git-diff-repo-switcher";
import { GitWatcherStatusNotice } from "./git-watcher-status-notice";
import { SelectedRepoChanges } from "./selected-repo-changes";

const GIT_REFERENCE_REFRESH_TIMEOUT_MS = 10_000;

export interface GitDiffPanelBodyLiveProps {
  readonly epicId: string;
  readonly tabId: string;
}

// A task can have two tabs pinned to different hosts. Only a user pick
// belongs in the task's shared store. Resolve temporary roots per panel.
function usePanelRoot(
  rows: readonly WorktreeBindingSelectorRowV12[],
  saved: GitPanelSelectedRepo | null,
  ignoreWhitespace: boolean,
) {
  const queryClient = useQueryClient();
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const selectedRootRow = useMemo(() => {
    const preferred = rows.find(
      (row) =>
        row.hostId === saved?.hostId &&
        row.runningDir === saved.rootRunningDir &&
        !unavailable.has(worktreeRowKey(row)),
    );
    return (
      preferred ??
      pickDefaultRow(rows, queryClient, unavailable, ignoreWhitespace)
    );
  }, [rows, saved, queryClient, unavailable, ignoreWhitespace]);
  const capability = useGitCapabilitiesQuery({
    hostId: selectedRootRow?.hostId ?? null,
    runningDir: selectedRootRow?.runningDir ?? "",
    enabled: selectedRootRow !== null,
  });

  // A binding that disappears and returns needs a fresh capability probe.
  // Don't exclude it again on the strength of a cached failure during retry.
  if (
    selectedRootRow !== null &&
    capability.data?.available === false &&
    !capability.isFetching
  ) {
    setUnavailable(new Set(unavailable).add(worktreeRowKey(selectedRootRow)));
  } else if (unavailable.size > 0) {
    const remaining = rows
      .map(worktreeRowKey)
      .filter((key) => unavailable.has(key));
    if (remaining.length < unavailable.size) setUnavailable(new Set(remaining));
  }
  const retry = useCallback(() => {
    setUnavailable(new Set());
    void queryClient.invalidateQueries({
      predicate: (query) =>
        gitQueryKeys.matchGitCapabilitiesQuery(query.queryKey),
    });
  }, [queryClient]);
  return { selectedRootRow, unavailable, retry };
}

function usePanelBindings(
  epicId: string,
  hostId: string | null,
  client: HostClient<HostRpcRegistry> | null,
) {
  const awaitingSession = useTaskAwaitingFirstSession(epicId);
  const opening = useNewTaskHandoff(epicId);
  const bindingsQuery = useWorktreeListBindingsForEpicForClient({
    client,
    epicId,
    enabled: !awaitingSession && hostId !== null,
  });
  const bindingsPending = useTaskInventoryLoading(
    epicId,
    opening?.workspaceBindings?.length === 0,
    bindingsQuery.isPending,
  );
  // Show the submitted folder without probing or latching a checkout
  // until the task has a session and its host has answered.
  const openingRoot =
    awaitingSession || bindingsQuery.isPending
      ? (opening?.workspaceBindings?.find((row) => row.hostId === hostId) ??
        null)
      : null;
  return { awaitingSession, bindingsQuery, bindingsPending, openingRoot };
}

export function GitDiffPanelBodyLive(
  props: GitDiffPanelBodyLiveProps,
): ReactNode {
  const surfaceKey = useGitDiffPanelSurfaceKey(props.tabId);
  const openingHostId = useOpeningTaskHostId(props.epicId);
  const pin = useSurfaceHostPinWithDefault(surfaceKey, openingHostId);
  const client = useSurfaceHostClient(pin.resolvedHostId);
  // The value to PROVIDE: ambient while following, the pin's own binding once
  // built, null while pending - never the ambient socket for a pinned host.
  const pinnedStreamBinding = useSurfaceHostStreamBinding(pin.resolvedHostId);
  const { awaitingSession, bindingsQuery, bindingsPending, openingRoot } =
    usePanelBindings(props.epicId, pin.resolvedHostId, client);
  const selectedRepo = useGitPanelStore(
    (s) => selectGitPanelEpicState(props.epicId)(s).selectedRepo,
  );
  // Host-proven-missing rows are hidden (no git surface can use them); the
  // current selection is exempt so a just-deleted selected root routes through
  // the existing unavailable-roots machinery instead of vanishing.
  const rows = useMemo(
    () =>
      withoutResolvedMissingRows(
        awaitingSession ? [] : (bindingsQuery.data?.rows ?? []),
        selectedRepo === null
          ? null
          : {
              hostId: selectedRepo.hostId,
              runningDir: selectedRepo.rootRunningDir,
            },
      ),
    [awaitingSession, bindingsQuery.data?.rows, selectedRepo],
  );
  const gitRows = useMemo(() => rows.filter(isGitSelectable), [rows]);
  const ignoreWhitespace = useSettingsStore(
    (s) => s.diffViewerPreferences.ignoreWhitespace,
  );
  const prefetch = useGitPrefetchWorktreeStatus();
  const { selectedRootRow, unavailable, retry } = usePanelRoot(
    gitRows,
    selectedRepo,
    ignoreWhitespace,
  );

  useEffect(() => {
    gitRows.forEach((row) => {
      void prefetch({
        hostId: row.hostId,
        runningDir: row.runningDir,
        ignoreWhitespace,
      });
    });
  }, [ignoreWhitespace, prefetch, gitRows]);

  const retryUnavailableRoots = useCallback(() => {
    if (!showHostUpdateNeededForGesture(pin.resolvedHostId)) retry();
  }, [pin.resolvedHostId, retry]);

  // The pin moves the STREAM too, not just the unary reads above.
  // `git.subscribeStatus` is opened by `GitDiffPanelLoaded` below out of
  // `StreamRuntimeContext`, so before this the panel sent the pinned host's
  // name as a subscribe PARAM over the APP-WIDE host's socket - watching the
  // wrong machine's working tree while every unary read beside it was
  // correctly pinned. One swap here re-targets the whole subtree.
  //
  // Re-dial the host this panel resolves to. Host-scoped queries deliberately
  // disable every automatic recovery route (no retry, no polling, no
  // focus/reconnect refetch - see `lib/host/availability-recovery.ts`), so an
  // errored bindings read stays errored until something asks again. This is
  // the only thing in the panel that can ask.
  // Returns the query's own promise rather than firing and forgetting: the
  // retry affordance keeps its pending state for exactly as long as the read
  // is in flight, which is only true if the caller can await it.
  const { refetch: refetchBindings } = bindingsQuery;
  const retryBindings = useCallback(async (): Promise<void> => {
    if (showHostUpdateNeededForGesture(pin.resolvedHostId)) return;
    if (pin.resolvedHostId !== null) redialHostForRetry(pin.resolvedHostId);
    await refetchBindings();
  }, [pin.resolvedHostId, refetchBindings]);

  // Returning the surface to following by clearing the pin - the recovery the
  // panel can perform on its own, rather than waiting on the authority to
  // reach a death verdict it may never reach. Offered only when it would
  // actually MOVE the panel.
  //
  // The comparison is against `resolvedHostId`, NOT the raw `selection`. A pin
  // whose host the authority HAS declared dead is already deposed, so the
  // panel is on `followingHostId` and reads through to it - and if that host's
  // own bindings read then fails, comparing the raw preference would offer
  // "Use default host" while that default is precisely what already failed.
  // Clicking would drop the sticky pin, move nothing and change no error,
  // which is the no-op-that-reads-like-a-fix this guard exists to prevent.
  const { setSelection } = pin;
  const canUseDefaultHost =
    pin.selection !== null &&
    pin.followingHostId !== null &&
    pin.resolvedHostId !== pin.followingHostId;
  const handleUseDefaultHost = useCallback(() => {
    setSelection(null);
  }, [setSelection]);

  const resolvedHostEntry = useHostDirectoryEntryForHostId(pin.resolvedHostId);

  // With nothing to diff, the header's picker has nothing to offer while the
  // panel follows its default host and no agent of the task runs elsewhere:
  // its list is empty, and its host section would only move the panel off
  // the task's own machine. It stays while the panel is pinned (the pin may
  // be what emptied it, and the host section is the way back), while agents
  // run on another host, and on a phone, where the header also holds the
  // overflow menu.
  const nodeHostIds = useEpicNodeHostIds();
  const isMobileViewport = useIsMobileViewport();
  const emptyStateStandsAlone =
    !pin.isPinned &&
    !isMobileViewport &&
    !namesHostOutsideSurface({
      hostIds: nodeHostIds,
      surfaceHostId: pin.resolvedHostId,
    });

  // Rendered UNCONDITIONALLY, as `ResourceMonitorPopover` is and for the same
  // reason: mounting the provider only when a pinned binding exists changes
  // the element type at this position the instant a pick resolves, and React
  // would unmount the subtree - discarding the panel's selection and scroll
  // the moment a host is chosen. `null` means "following", where the ambient
  // binding is already this host's.
  return (
    <StreamRuntimeContext.Provider value={pinnedStreamBinding}>
      <div className="contents" inert={awaitingSession || openingRoot !== null}>
        {renderGitDiffPanelBody({
          surfaceKey,
          client,
          latchOnFirstUse: pin.latchOnFirstUse,
          computerNeeded: pin.computerNeeded,
          bindingsPending,
          openingRoot,
          bindingsFailure: classifyBindingsFailure(bindingsQuery.error),
          gitRows,
          rows,
          selectedRootRow,
          epicId: props.epicId,
          tabId: props.tabId,
          retryUnavailableRoots,
          unavailableGitRootKeys: unavailable,
          retryBindings,
          useDefaultHost: canUseDefaultHost ? handleUseDefaultHost : null,
          resolvedHostName: resolvedHostEntry?.label ?? null,
          emptyStateStandsAlone,
        })}
      </div>
    </StreamRuntimeContext.Provider>
  );
}

function renderGitDiffPanelBody(input: {
  readonly openingRoot: WorktreeBindingSelectorRowV12 | null;
  readonly surfaceKey: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly latchOnFirstUse: () => void;
  readonly computerNeeded: boolean;
  readonly bindingsPending: boolean;
  readonly bindingsFailure: BindingsFailure | null;
  readonly gitRows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly selectedRootRow: WorktreeBindingSelectorRowV12 | null;
  readonly epicId: string;
  readonly tabId: string;
  readonly retryUnavailableRoots: () => void;
  readonly unavailableGitRootKeys: ReadonlySet<string>;
  readonly retryBindings: () => Promise<void>;
  readonly useDefaultHost: (() => void) | null;
  readonly resolvedHostName: string | null;
  readonly emptyStateStandsAlone: boolean;
}): ReactNode {
  if (
    input.selectedRootRow !== null &&
    input.gitRows.length > 0 &&
    !input.bindingsPending &&
    input.bindingsFailure === null
  ) {
    return (
      <GitDiffPanelLoaded
        epicId={input.epicId}
        viewTabId={input.tabId}
        rows={input.rows}
        selectedRootRow={input.selectedRootRow}
        surfaceKey={input.surfaceKey}
        onLatchHost={input.latchOnFirstUse}
        client={input.client}
      />
    );
  }

  // EVERY degraded branch keeps the header, and that is the whole point of
  // this shape rather than a tidier early-return chain.
  //
  // The host picker lives in the repo switcher's `hostSection`, which used to
  // render only inside `GitDiffPanelLoaded`. So each of the states below -
  // reached BY choosing a host - removed the one control that could choose a
  // different one. Pinning to a host that could not answer produced "No git
  // folders available" with no picker, no auto-follow (the pin is deposed
  // only on a lease death that needs a refusal streak nothing here re-dials to
  // produce) and no refetch (host queries disable every automatic recovery
  // route), so the panel stayed there across reloads: the pin is persisted.
  //
  // The shared host-option model keeps an indeterminate route selectable: a
  // dial that fails is recoverable where an un-pickable row is not. That only
  // helps while the picker outlives the failure.
  const { openingRoot } = input;
  if (
    openingRoot === null &&
    input.emptyStateStandsAlone &&
    hasNothingToDiff(input)
  ) {
    return <NoGitWorktrees />;
  }
  return (
    <GitDiffPanelDegraded
      surfaceKey={input.surfaceKey}
      epicId={input.epicId}
      rows={openingRoot === null ? input.rows : [openingRoot]}
      openingRoot={openingRoot}
      client={input.client}
      onLatchHost={input.latchOnFirstUse}
    >
      {openingRoot === null ? degradedGitDiffBody(input) : null}
    </GitDiffPanelDegraded>
  );
}

/** The host answered, and no folder it named is a git folder or still resolving. */
function hasNothingToDiff(input: {
  readonly bindingsPending: boolean;
  readonly bindingsFailure: BindingsFailure | null;
  readonly gitRows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
}): boolean {
  return (
    !input.bindingsPending &&
    input.bindingsFailure === null &&
    input.gitRows.length === 0 &&
    !input.rows.some(isWorkspaceResolvePending)
  );
}

function degradedGitDiffBody(input: {
  readonly computerNeeded: boolean;
  readonly bindingsPending: boolean;
  readonly bindingsFailure: BindingsFailure | null;
  readonly gitRows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly retryUnavailableRoots: () => void;
  readonly unavailableGitRootKeys: ReadonlySet<string>;
  readonly retryBindings: () => Promise<void>;
  readonly useDefaultHost: (() => void) | null;
  readonly resolvedHostName: string | null;
}): ReactNode {
  // No computer serves this panel while Traycer cloud does: the bindings read
  // has no host to wait for.
  if (input.computerNeeded) {
    return <ComputerNeededState testId="git-diff-computer-needed" />;
  }
  if (input.bindingsPending) return <DiffLoadingSkeleton variant="panel" />;
  // Both arms are distinct from `NoGitWorktrees`, which tells the user to add
  // workspaces - the wrong remedy, on the wrong machine, and indistinguishable
  // from a host that answered with nothing. They are also distinct from EACH
  // OTHER, which is the finer point: "did not answer" and "answered with a
  // refusal" have different fixes, and only the first is about reachability.
  if (input.bindingsFailure !== null) {
    if (input.bindingsFailure.kind === "answered") {
      return (
        <GitBindingsUnreadable
          message={input.bindingsFailure.message}
          onRetry={input.retryBindings}
        />
      );
    }
    return (
      <GitHostUnreachable
        hostName={input.resolvedHostName}
        onRetry={input.retryBindings}
        onUseDefaultHost={input.useDefaultHost}
      />
    );
  }
  if (input.gitRows.length === 0) {
    // Rows whose git facts are still unverified placeholders (cold-resolve
    // timeout on the host, or a pre-@1.2 host) are pending, not dead: keep
    // the skeleton instead of declaring "no git workspaces" - the host's
    // sweep pushes `worktree.changed` and the refetch settles this either
    // way within a tick.
    if (input.rows.some(isWorkspaceResolvePending)) {
      return <DiffLoadingSkeleton variant="panel" />;
    }
    return <NoGitWorktrees />;
  }
  if (allRowsKnownUnavailable(input.gitRows, input.unavailableGitRootKeys)) {
    // Every bound root probed unavailable: an explicit, recoverable degrade -
    // never the transient skeleton, which with zero available roots would
    // never resolve and read as "still loading" forever.
    return <GitRootsUnavailable onRetry={input.retryUnavailableRoots} />;
  }
  return <DiffLoadingSkeleton variant="panel" />;
}

function selectionForRoot(
  row: WorktreeBindingSelectorRowV12,
): GitPanelSelectedRepo {
  return {
    hostId: row.hostId,
    rootRunningDir: row.runningDir,
    repoRoot: row.runningDir,
  };
}

interface GitDiffPanelDegradedProps {
  readonly openingRoot: WorktreeBindingSelectorRowV12 | null;
  readonly surfaceKey: string;
  readonly epicId: string;
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onLatchHost: () => void;
  readonly children: ReactNode;
}

/**
 * The panel's chrome for every state that is not fully loaded: the same
 * workspace/host picker the loaded header carries, above whatever the degraded
 * body is.
 *
 * A new task may already know its folder label. Change counts, submodules
 * and watcher status all wait for the actual root. The
 * switcher already models exactly this: `selected: null` renders "Select
 * folder", and an empty `roots` renders "No folders found." in its list.
 * What survives is the part that matters - the host section, and any rows the
 * host DID return, so a pick can move the panel out of this state.
 *
 * `openTarget` is null throughout: with no selected workspace there is no path
 * to open in an editor, and the opener renders inert rather than aiming at a
 * host that just failed to answer.
 */
function GitDiffPanelDegraded(props: GitDiffPanelDegradedProps): ReactNode {
  const [repoSwitcherOpen, setRepoSwitcherOpen] = useState(false);
  const coarsePointer = useCoarsePointer();
  const setSelectedRepo = useGitPanelStore((s) => s.setSelectedRepo);
  const { epicId, onLatchHost } = props;
  const isMobileViewport = useIsMobileViewport();

  const roots: ReadonlyArray<GitDiffRepoSwitcherRootInput> = useMemo(
    () =>
      props.rows.map((row) => ({
        row,
        fileChangeCount: null,
        moduleChangeCount: null,
      })),
    [props.rows],
  );

  const handleSelectRoot = useCallback(
    (row: WorktreeBindingSelectorRowV12) => {
      if (showHostUpdateNeededForGesture(row.hostId)) return;
      onLatchHost();
      setSelectedRepo(epicId, {
        hostId: row.hostId,
        rootRunningDir: row.runningDir,
        repoRoot: row.runningDir,
      });
    },
    [epicId, onLatchHost, setSelectedRepo],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 pt-1.5 pb-1">
        <div className="min-w-0 flex-1">
          <WorkspacePickerWithOpener
            picker={
              <GitDiffRepoSwitcher
                open={repoSwitcherOpen}
                onOpenChange={setRepoSwitcherOpen}
                roots={roots}
                activeRootSubmodules={[]}
                selected={
                  props.openingRoot === null
                    ? null
                    : selectionForRoot(props.openingRoot)
                }
                onSelectRoot={handleSelectRoot}
                hostSection={
                  <WorktreePickerHostSection
                    surfaceKey={props.surfaceKey}
                    composer={null}
                  />
                }
                // Opening the switcher is a tap to pick a workspace, not to
                // type. A touch pointer would pay for the search's focus with
                // a software keyboard over the list; a fine one gets
                // type-to-filter for free. Focus stays on the still-mounted
                // trigger either way.
                autoFocusSearch={coarsePointer ? false : repoSwitcherOpen}
                triggerClassName={undefined}
                contentClassName={undefined}
                triggerTestId="git-diff-repo-switcher-trigger"
                contentTestId="git-diff-repo-switcher-popover"
              />
            }
            openTarget={null}
            hostClient={props.client}
          />
        </div>
        {/* Degraded keeps the overflow menu for the same reason it keeps the
            picker: desktop's panel header carries it in every state, and the
            phone has no other home for it. */}
        {isMobileViewport ? (
          <GitDiffPanelInlineActions epicId={epicId} />
        ) : null}
      </div>
      {/* The bodies below are written as `h-full` blocks (they used to be the
          panel's ONLY child). A percentage height needs a definite parent, so
          they get a flex slot of their own rather than being dropped straight
          into the column beside the header, where `h-full` would resolve to
          the full panel and overflow it. */}
      <div className="flex min-h-0 flex-1 flex-col">{props.children}</div>
    </div>
  );
}

function allRowsKnownUnavailable(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12>,
  unavailableKeys: ReadonlySet<string> | null,
): boolean {
  return (
    unavailableKeys !== null &&
    rows.length > 0 &&
    rows.every((row) => unavailableKeys.has(worktreeRowKey(row)))
  );
}

interface GitDiffPanelLoadedProps {
  readonly epicId: string;
  readonly viewTabId: string;
  /**
   * Every binding for the epic, selectable or not - disabled rows (non-git
   * folders, setup states) render greyed with their reason instead of
   * silently vanishing from the panel.
   */
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly selectedRootRow: WorktreeBindingSelectorRowV12;
  readonly surfaceKey: string;
  readonly onLatchHost: () => void;
  /** This panel's own pinned client, forwarded to the "open in editor" opener. */
  readonly client: HostClient<HostRpcRegistry> | null;
}

function GitDiffPanelLoaded(props: GitDiffPanelLoadedProps): ReactNode {
  const { selectedRootRow, epicId, onLatchHost, surfaceKey, client } = props;
  const [repoSwitcherOpen, setRepoSwitcherOpen] = useState(false);
  const coarsePointer = useCoarsePointer();
  const ignoreWhitespace = useSettingsStore(
    (s) => s.diffViewerPreferences.ignoreWhitespace,
  );
  const setSelectedRepo = useGitPanelStore((s) => s.setSelectedRepo);
  // Below md the epic sidebar - and with it this panel's header Actions slot -
  // is never mounted; the tab switcher shows the body alone. The overflow menu
  // moves into the body header there so the layout toggle and the manual
  // refresh stay reachable, and stays out of it wherever the header exists.
  const isMobileViewport = useIsMobileViewport();

  // Live parent status for the active root: drives the nested-snapshot refetch
  // (its fingerprint is the change token) and the immediate pre-snapshot render.
  const subscription = useGitListChangedFilesSubscription({
    hostId: selectedRootRow.hostId,
    runningDir: selectedRootRow.runningDir,
    ignoreWhitespace,
    enabled: true,
  });
  const snapshot = useGitListChangedFilesWithSubmodules({
    hostId: selectedRootRow.hostId,
    runningDir: selectedRootRow.runningDir,
    ignoreWhitespace,
    enabled: true,
    changeToken: subscription.data?.fingerprint ?? null,
  });
  const workspaceSelected = useMemo(
    () => selectionForRoot(selectedRootRow),
    [selectedRootRow],
  );

  // Reactive read of every root's cached v1.0 change count for switcher badges.
  // `combine` keeps the counts array referentially stable across unrelated
  // re-renders, so the memoized `roots` below only rebuilds when a count changes.
  const rootCounts = useQueries({
    queries: props.rows.map((row) =>
      queryOptions({
        queryKey: gitQueryKeys.listChangedFiles(
          row.hostId,
          row.runningDir,
          ignoreWhitespace,
        ),
        queryFn: (): Promise<GitListChangedFilesResponse | null> =>
          Promise.resolve(null),
        enabled: false,
        staleTime: Infinity,
      }),
    ),
    combine: (results) =>
      results.map((result) => {
        const data = result.data ?? null;
        return parentStatusCounts(data);
      }),
  });
  const activeRootCounts = activeRootParentCounts(
    snapshot.data,
    subscription.data,
  );
  const roots: ReadonlyArray<GitDiffRepoSwitcherRootInput> = useMemo(
    () =>
      props.rows.map((row, index) => {
        const cachedCounts = rootCounts[index] ?? null;
        const isSelectedRoot =
          row.hostId === selectedRootRow.hostId &&
          row.runningDir === selectedRootRow.runningDir;
        const counts =
          isSelectedRoot && activeRootCounts !== null
            ? activeRootCounts
            : cachedCounts;
        return {
          row,
          fileChangeCount: counts?.fileChangeCount ?? null,
          moduleChangeCount: counts?.moduleChangeCount ?? null,
        };
      }),
    [
      activeRootCounts,
      props.rows,
      rootCounts,
      selectedRootRow.hostId,
      selectedRootRow.runningDir,
    ],
  );

  const submoduleNodes = useMemo(
    () =>
      snapshot.data === null
        ? []
        : buildSubmoduleNodes(snapshot.data.submodules),
    [snapshot.data],
  );

  // Explicit generation-aware unary fetch (works under stream ownership too,
  // where the passive unary query is disabled) - see
  // `useGitSubmoduleSnapshotRefresh`.
  const { refresh: handleRefresh, isRefreshing } =
    useGitSubmoduleSnapshotRefresh({
      hostId: selectedRootRow.hostId,
      rootRunningDir: selectedRootRow.runningDir,
      ignoreWhitespace,
    });
  const referenceRefresh = useRefreshSpinner({
    onRefresh: handleRefresh,
    externalRefreshing: snapshot.isPending || isRefreshing,
    timeoutMs: GIT_REFERENCE_REFRESH_TIMEOUT_MS,
  });
  usePublishGitDiffRefresh(referenceRefresh);

  const handleSelectRoot = useCallback(
    (row: WorktreeBindingSelectorRowV12) => {
      if (showHostUpdateNeededForGesture(row.hostId)) return;
      onLatchHost();
      setSelectedRepo(epicId, {
        hostId: row.hostId,
        rootRunningDir: row.runningDir,
        repoRoot: row.runningDir,
      });
    },
    [epicId, onLatchHost, setSelectedRepo],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 pt-1.5 pb-1">
        {/* `min-w-0 flex-1` on the WRAPPER, not the picker: the picker's own
            `flex-1` governs its inner layout only, so as a bare flex item it
            would shrink to its content and leave the header half empty -
            most visibly when the watcher is healthy and renders nothing. */}
        <div className="min-w-0 flex-1">
          <WorkspacePickerWithOpener
            picker={
              <GitDiffRepoSwitcher
                open={repoSwitcherOpen}
                onOpenChange={setRepoSwitcherOpen}
                roots={roots}
                activeRootSubmodules={submoduleNodes}
                selected={workspaceSelected}
                onSelectRoot={handleSelectRoot}
                hostSection={
                  <WorktreePickerHostSection
                    surfaceKey={surfaceKey}
                    composer={null}
                  />
                }
                // Opening the switcher is a tap to pick a workspace, not to
                // type. A touch pointer would pay for the search's focus with
                // a software keyboard over the list; a fine one gets
                // type-to-filter for free. Focus stays on the still-mounted
                // trigger either way.
                autoFocusSearch={coarsePointer ? false : repoSwitcherOpen}
                triggerClassName={undefined}
                contentClassName={undefined}
                triggerTestId="git-diff-repo-switcher-trigger"
                contentTestId="git-diff-repo-switcher-popover"
              />
            }
            openTarget={{
              workspacePath: selectedRootRow.runningDir,
              hostId: selectedRootRow.hostId,
            }}
            hostClient={client}
          />
        </div>
        {/* Sits beside the repo switcher because it qualifies THIS repo's
            freshness - watcher health is per-repo, not per-host. */}
        <GitWatcherStatusNotice
          status={subscription.watcherStatus}
          className={undefined}
          compact={false}
        />
        {isMobileViewport ? (
          <GitDiffRefreshContext.Provider value={referenceRefresh}>
            <GitDiffPanelInlineActions epicId={epicId} />
          </GitDiffRefreshContext.Provider>
        ) : null}
      </div>
      <CapabilityGate
        hostId={selectedRootRow.hostId}
        runningDir={selectedRootRow.runningDir}
      >
        <SelectedRepoChanges
          epicId={epicId}
          viewTabId={props.viewTabId}
          selected={workspaceSelected}
          rootLabel={moduleNameForRow(selectedRootRow)}
          subscription={subscription}
          snapshot={snapshot}
          onRefresh={referenceRefresh.trigger}
          isRefreshing={referenceRefresh.refreshing}
        />
      </CapabilityGate>
    </div>
  );
}

function pickDefaultRow(
  rows: ReadonlyArray<WorktreeBindingSelectorRowV12>,
  queryClient: QueryClient,
  excludeKeys: ReadonlySet<string>,
  ignoreWhitespace: boolean,
): WorktreeBindingSelectorRowV12 | null {
  const ready = rows.filter((row) => !excludeKeys.has(worktreeRowKey(row)));
  if (ready.length === 0) return null;
  return ready.toSorted((left, right) => {
    const leftCount = readCachedCount(left, queryClient, ignoreWhitespace);
    const rightCount = readCachedCount(right, queryClient, ignoreWhitespace);
    if (leftCount !== rightCount) return rightCount - leftCount;
    if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
    return labelForRow(left).localeCompare(labelForRow(right));
  })[0];
}

function readCachedCount(
  row: WorktreeBindingSelectorRowV12,
  queryClient: QueryClient,
  ignoreWhitespace: boolean,
): number {
  const data = queryClient.getQueryData<GitListChangedFilesResponse>(
    gitQueryKeys.listChangedFiles(row.hostId, row.runningDir, ignoreWhitespace),
  );
  return data?.files.length ?? 0;
}

function labelForRow(row: WorktreeBindingSelectorRowV12): string {
  return formatGitWorktreeLabel(row);
}

function moduleNameForRow(row: WorktreeBindingSelectorRowV12): string {
  return row.repoIdentifier?.repo ?? getBasename(row.runningDir);
}

function activeRootParentCounts(
  snapshotData: GitListChangedFilesResponseV11 | null,
  subscriptionData: GitListChangedFilesResponse | null,
): GitDiffRepoSwitcherRootCounts | null {
  return (
    parentStatusCounts(snapshotData) ?? parentStatusCounts(subscriptionData)
  );
}

function parentStatusCounts(
  data: GitListChangedFilesResponse | GitListChangedFilesResponseV11 | null,
): GitDiffRepoSwitcherRootCounts | null {
  if (data === null) return null;
  const seenGitlinkPaths = new Set<string>();
  return data.files.reduce<GitDiffRepoSwitcherRootCounts>(
    (counts, file) => {
      if (!("gitlink" in file) || file.gitlink === null) {
        return {
          fileChangeCount: (counts.fileChangeCount ?? 0) + 1,
          moduleChangeCount: counts.moduleChangeCount,
        };
      }
      if (seenGitlinkPaths.has(file.path)) return counts;
      seenGitlinkPaths.add(file.path);
      return {
        fileChangeCount: counts.fileChangeCount,
        moduleChangeCount: (counts.moduleChangeCount ?? 0) + 1,
      };
    },
    { fileChangeCount: 0, moduleChangeCount: 0 },
  );
}
