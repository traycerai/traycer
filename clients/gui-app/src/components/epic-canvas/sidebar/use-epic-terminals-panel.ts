import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
/**
 * The Terminals surface's data + action layer, independent of its chrome.
 *
 * Listing a raw terminal is not a "render the rows" problem: which rows exist
 * is a three-authority reconciliation (durable `terminal.plain.list`
 * projections, manager-owned `terminal.list` compatibility rows, a genuinely
 * legacy host's full list), and renaming or closing one has to be routed to
 * whichever authority owns that particular row. Every surface that lists
 * terminals - the desktop left panel and the phone tab switcher's Terminals
 * category - mounts these hooks, so both list the same sessions and mutate
 * them through the same host authority; only the chrome around them differs.
 */
import { isHostMoving, useMovingHost } from "@/stores/settings/move-activity";
import { useCallback, useEffect, useMemo, useState } from "react";
import { replaceEqualDeep, type UseQueryResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { v4 as uuidv4 } from "uuid";
import { toast } from "sonner";
import { useHostDirectory, type HostRpcRegistry } from "@/lib/host";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useTerminalKillFor } from "@/hooks/terminal/use-terminal-kill-for-mutation";
import { useTerminalList } from "@/hooks/terminal/use-terminal-list-query";
import { useTerminalRenameFor } from "@/hooks/terminal/use-terminal-rename-for-mutation";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  terminalSessionLabel,
  type TaskHomeDirectory,
} from "@/lib/terminals/terminal-title";
import {
  findOpenTileInTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  isUnsupportedEpicTerminalRef,
  type EpicTerminalRef,
} from "@/stores/epics/canvas/types";
import {
  useHostPlainTerminalAuthority,
  type PlainTerminalAuthorityResult,
} from "@/hooks/terminal/use-plain-terminal-authority";
import { useDelayedTerminalFleetWarning } from "@/hooks/terminal/use-delayed-terminal-fleet-warning";
import { useHostPlainTerminalMutations } from "@/hooks/terminal/use-plain-terminal-mutations";
import { requestEpicTerminalLifetimeClose } from "@/lib/terminals/epic-terminal-close-coordinator";
import {
  settleEpicTerminalDurableCreate,
  type EpicTerminalDurableCreateJobView,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { useEpicTerminalDurableCreateJobViews } from "@/hooks/terminal/use-epic-terminal-durable-create";
import { failedCreateHasAuthoritativeRow } from "@/lib/terminals/pending-create-identity";
import {
  getPlainTerminal,
  plainTerminalCapabilityTopology,
  plainTerminalCollectionIdentityKey,
  plainTerminalCollectionValues,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import { makeListedEpicTerminalRef } from "@/lib/terminals/listed-epic-terminal-ref";
import {
  reconcileTerminalSidebarSessions,
  type ListedTerminalSidebarSession,
  type TerminalSidebarSessionRow,
} from "@/lib/terminals/reconcile-terminal-sidebar-sessions";
import { useResolvePlainTerminalOwnerHostClient } from "@/lib/terminals/resolve-plain-terminal-owner-client";
import {
  useTaskHomeDirectory,
  useTaskHomeDirectoryFor,
} from "@/hooks/terminal/use-task-home-directory";
import { withEnvironmentArmTerminals } from "@/lib/terminals/compose-epic-terminal-list";
import { useEnvironmentArmTerminals } from "@/hooks/environment/use-environment-arms";

export type TerminalCloseCapability = "unknown" | "legacy" | "capable";

export type TerminalSidebarRenameMode = "disabled" | "legacy" | "capable";

/** The lifetime authority a single row's rename and close have to go through. */
export interface EpicTerminalRowAuthority {
  readonly closeCapability: TerminalCloseCapability;
  readonly closeCanMutate: boolean;
  readonly closePending: boolean;
  readonly onDurableClose: (hostId: string, terminalId: string) => void;
  readonly durableRenameIdentityKeys: ReadonlySet<string>;
  readonly durableRenamePending: boolean;
  /** Returns whether the rename was actually dispatched. */
  readonly onDurableRename: (
    hostId: string,
    terminalId: string,
    manualTitle: string,
  ) => boolean;
}

export interface EpicTerminalsPanel extends EpicTerminalRowAuthority {
  readonly moving: boolean;
  /**
   * The task is served from Traycer cloud, which holds no terminals: the list
   * reads nothing and shows only the way to a computer.
   */
  readonly computerNeeded: boolean;
  readonly rows: ReadonlyArray<TerminalSidebarSessionRow>;
  readonly failedCreates: ReadonlyArray<EpicTerminalDurableCreateJobView>;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly errorMessage: string | null;
  readonly isRetrying: boolean;
  readonly retry: () => void;
  /** The Epic session's host - the machine whose terminals these rows are. */
  readonly hostId: string;
  /**
   * The canvas ref for a row, or null when its owner host is unreachable (the
   * user is told why). Callers own what they do with the ref, because
   * "activate" means a different thing on a split canvas than on a phone's
   * single-tile view - the identity of the thing being opened does not.
   */
  readonly prepareOpenRow: (
    row: TerminalSidebarSessionRow,
  ) => EpicTerminalRef | null;
}

function failedCreateMatchesAuthoritativeRow(args: {
  readonly job: EpicTerminalDurableCreateJobView;
  readonly hostId: string;
  readonly durableCollection: PlainTerminalCollection | undefined;
}): boolean {
  return failedCreateHasAuthoritativeRow({
    jobHostId: args.job.request.hostId,
    jobTerminalId: args.job.request.terminalId,
    sessionHostId: args.hostId,
    durableHasTerminalId: (terminalId) =>
      getPlainTerminal(
        args.durableCollection,
        args.job.request.hostId,
        terminalId,
      ) !== undefined,
  });
}

/**
 * Which lifetime authority owns a row's rename. `capability` and `canMutate`
 * are host-wide, but the list merges durable projection rows with
 * manager-owned compatibility rows from `terminal.list`.
 */
export function resolveTerminalSidebarRenameMode(args: {
  readonly capability: TerminalCloseCapability;
  readonly canMutate: boolean;
  readonly hasProjection: boolean;
}): TerminalSidebarRenameMode {
  if (args.capability === "legacy") return "legacy";
  if (args.capability !== "capable") return "disabled";
  if (!args.canMutate) return "disabled";
  // A row with no durable projection is a manager-owned compatibility row.
  // The host still serves `terminal.rename` for it.
  if (!args.hasProjection) return "legacy";
  return "capable";
}

// Keep the rows for display only. The live inventory still owns actions and
// reports actual terminal exits even if another restart follows.
function useTerminalDisplay(
  epicId: string,
  hostId: string,
  rows: EpicTerminalsPanel["rows"],
  state: { isLoading: boolean; isError: boolean },
) {
  const attempt = useMovingHost(hostId);
  const [saved, setSaved] = useState<{
    attempt: string;
    epicId: string;
    rows: EpicTerminalsPanel["rows"];
  } | null>(null);
  if (!attempt) {
    if (saved) setSaved(null);
    return { ...state, rows, moving: false };
  }
  const ready = !state.isLoading && !state.isError;
  const same = saved?.attempt === attempt && saved.epicId === epicId;
  if (ready && (!same || replaceEqualDeep(saved.rows, rows) !== saved.rows))
    setSaved({ attempt, epicId, rows });
  if (!ready && same)
    return { moving: true, rows: saved.rows, isLoading: false, isError: false };
  return { ...state, rows, moving: true };
}

/**
 * Whether the list is still loading or has failed. Neither, on Traycer cloud:
 * it reads nothing there, so it waits for nothing.
 */
function terminalsListState(args: {
  readonly computerNeeded: boolean;
  readonly failedCreateCount: number;
  readonly closeCapability: TerminalCloseCapability;
  readonly fleetGapPending: boolean;
  readonly rowCount: number;
  readonly listPending: boolean;
  readonly listFailed: boolean;
  readonly durableUnread: boolean;
}): { readonly isLoading: boolean; readonly isError: boolean } {
  if (args.computerNeeded) return { isLoading: false, isError: false };
  const empty = args.rowCount === 0;
  return {
    isLoading:
      args.failedCreateCount === 0 &&
      (args.closeCapability === "unknown" ||
        (args.fleetGapPending && empty) ||
        (empty &&
          (args.listPending ||
            (args.closeCapability === "capable" && args.durableUnread)))),
    isError: args.closeCapability !== "unknown" && args.listFailed && empty,
  };
}

/**
 * The task's terminals as every surface lists them, read without any of the
 * panel's actions, and the reads they come from: a surface that only opens
 * a row mounts this alone.
 */
export interface EpicTerminalRowsRead {
  /** See {@link EpicTerminalsPanel.computerNeeded}. */
  readonly computerNeeded: boolean;
  readonly sessionHostId: string | null;
  /** The session's host, or the placeholder while there is none to read. */
  readonly activeHostId: string;
  readonly list: UseQueryResult<
    ResponseOfMethod<HostRpcRegistry, "terminal.list">,
    HostRpcError
  >;
  readonly durableAuthority: PlainTerminalAuthorityResult;
  /** The durable read failed and holds no collection. */
  readonly durableFailed: boolean;
  readonly rows: ReadonlyArray<TerminalSidebarSessionRow>;
  /** Some computer of the task has not answered for its terminals yet. */
  readonly incompleteFleet: boolean;
}

export function useEpicTerminalRows(epicId: string): EpicTerminalRowsRead {
  // During failover, the task can still display its previous session. List
  // terminals and bind their tiles to that same session's computer so actions
  // such as rename and kill always reach the machine shown in the sidebar.
  const hostClient = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  // Traycer cloud serves no terminal method, so neither read below is opened
  // on it: the list and the durable authority both stay on no host.
  const computerNeeded = sessionHostId === POOL_HOST_ID;
  const list = useTerminalList(
    { kind: "epic", epicId },
    computerNeeded ? null : hostClient,
  );
  const activeHostId =
    sessionHostId === null || computerNeeded
      ? UNKNOWN_HOST_PLACEHOLDER
      : sessionHostId;
  const durableAuthority = useHostPlainTerminalAuthority({
    hostId: activeHostId,
    scope: { kind: "epic", epicId },
  });
  // A durable read that failed holds no collection: that is the list's
  // error, with its Retry, not a load that never ends.
  const durableFailed =
    durableAuthority.query.isError && durableAuthority.collection === undefined;
  // Host keeps exited sessions for a 60s grace window; filter so a
  // single kill click feels like "remove" instead of "mark dead".
  const reconciled = useMemo(
    () =>
      reconcileTerminalSidebarSessions({
        epicId,
        servingHostId: activeHostId,
        capability: durableAuthority.capability.status,
        topology:
          plainTerminalCapabilityTopology(durableAuthority.capability) ??
          "fleet",
        coverage: durableAuthority.coverage ?? null,
        listed: list.data?.sessions ?? [],
        durableCollection: durableAuthority.collection,
      }),
    [
      activeHostId,
      durableAuthority.capability,
      durableAuthority.collection,
      durableAuthority.coverage,
      epicId,
      list.data?.sessions,
    ],
  );
  const armTerminals = useEnvironmentArmTerminals(epicId);
  const rows = useMemo(
    () => withEnvironmentArmTerminals(reconciled.rows, armTerminals),
    [armTerminals, reconciled.rows],
  );
  return {
    computerNeeded,
    sessionHostId,
    activeHostId,
    list,
    durableAuthority,
    durableFailed,
    rows,
    incompleteFleet: reconciled.incompleteFleet,
  };
}

/**
 * The canvas ref a row opens as, or null when its owner host is unreachable
 * (the person is told why). See {@link EpicTerminalsPanel.prepareOpenRow}.
 */
export function useEpicTerminalRowOpen(
  epicId: string,
): (row: TerminalSidebarSessionRow) => EpicTerminalRef | null {
  const directory = useHostDirectory();
  const rowTile = useEpicTerminalRowTile(epicId);
  return useCallback(
    (row: TerminalSidebarSessionRow): EpicTerminalRef | null => {
      const tile = rowTile(row);
      if (tile === null) {
        toast(
          `Can't open this terminal right now: ${hostNameFromLabel(directory.findById(row.hostId)?.label ?? null, row.hostId)} isn't reachable. Try again when it's back online.`,
        );
      }
      return tile;
    },
    [directory, rowTile],
  );
}

/** {@link useEpicTerminalRowOpen}, saying nothing where there is no ref. */
export function useEpicTerminalRowTile(
  epicId: string,
): (row: TerminalSidebarSessionRow) => EpicTerminalRef | null {
  const resolveOwnerClient = useResolvePlainTerminalOwnerHostClient();
  const taskHomeFor = useTaskHomeDirectoryFor(epicId);
  return useCallback(
    (row: TerminalSidebarSessionRow): EpicTerminalRef | null => {
      if (row.durable && resolveOwnerClient(row.hostId) === null) return null;
      return makeListedEpicTerminalRef({
        session: row.session,
        hostId: row.hostId,
        instanceId: uuidv4(),
        durable: row.durable,
        taskHome: taskHomeFor(row.hostId),
      });
    },
    [resolveOwnerClient, taskHomeFor],
  );
}

export function useEpicTerminalsPanel(args: {
  readonly epicId: string;
}): EpicTerminalsPanel {
  const { epicId } = args;
  const {
    computerNeeded,
    sessionHostId,
    activeHostId,
    list,
    durableAuthority,
    durableFailed,
    rows,
    incompleteFleet,
  } = useEpicTerminalRows(epicId);
  // Manual escape hatch for a stranded error state: host-scoped queries get
  // no automatic retry/refetch routes (transport already retried), so without
  // this the only recoveries are accidental (collapse/re-expand remounts the
  // body) or the stream-driven `availability-recovered` invalidation.
  const refetchList = list.refetch;
  const refetchDurable = durableAuthority.query.refetch;
  const retry = useCallback(() => {
    if (sessionHostId !== null) redialHostForRetry(sessionHostId);
    void refetchList();
    if (durableFailed) void refetchDurable();
  }, [durableFailed, refetchDurable, refetchList, sessionHostId]);
  const durableMutations = useHostPlainTerminalMutations(durableAuthority);

  const closeCapability = durableAuthority.capability.status;
  const closeCanMutate = durableAuthority.canMutate;
  const closeMutation = durableMutations.close;
  const renameMutation = durableMutations.rename;

  const onDurableClose = useCallback(
    (hostId: string, terminalId: string) => {
      const pending = requestEpicTerminalLifetimeClose({
        hostId,
        terminalId,
        capability: closeCapability,
        canMutate: closeCanMutate,
        close: async () => {
          await closeMutation.mutateAsync({ hostId, terminalId });
        },
      });
      if (pending === null) return;
      void pending.catch(() => undefined);
    },
    [closeCanMutate, closeCapability, closeMutation],
  );

  const onDurableRename = useCallback(
    (hostId: string, terminalId: string, manualTitle: string): boolean => {
      if (!closeCanMutate || renameMutation.isPending) return false;
      // Deliberately no `mutate`-scoped `onSuccess`: a per-call callback is the
      // wrong thing to hang an editor on - TanStack drops it when the observer
      // unmounts or is superseded, so a rename that SUCCEEDED could leave its
      // editor open. The mutation's own handlers own cache and toast. The
      // SYNCHRONOUS return below is what the caller settles its editor on, and
      // nothing can drop that.
      renameMutation.mutate({ hostId, terminalId, manualTitle });
      return true;
    },
    [closeCanMutate, renameMutation],
  );

  const prepareOpenRow = useEpicTerminalRowOpen(epicId);

  // The list no longer captions partial fleet coverage - the epic status
  // pill owns that signal (one amber light, the sentence on hover). The grace
  // still matters here: until it elapses a catalog that is merely hydrating
  // must not read as "No terminals yet.", so the loading state holds instead.
  const fleetGapSettled = useDelayedTerminalFleetWarning(
    incompleteFleet,
    JSON.stringify([activeHostId, epicId]),
  );
  const createJobs = useEpicTerminalDurableCreateJobViews(epicId);
  const failedCreates = useMemo(
    () =>
      createJobs.filter((job) => {
        if (job.status !== "failed") return false;
        if (job.request.hostId !== activeHostId) return false;
        return !failedCreateMatchesAuthoritativeRow({
          job,
          hostId: activeHostId,
          durableCollection: durableAuthority.collection,
        });
      }),
    [activeHostId, createJobs, durableAuthority.collection],
  );
  const unmarkTerminalPendingCreate = useEpicCanvasStore(
    (state) => state.unmarkTerminalPendingCreate,
  );
  useEffect(() => {
    for (const job of createJobs) {
      if (job.status !== "failed") continue;
      if (
        !failedCreateMatchesAuthoritativeRow({
          job,
          hostId: activeHostId,
          durableCollection: durableAuthority.collection,
        })
      ) {
        continue;
      }
      settleEpicTerminalDurableCreate(
        job.request.hostId,
        job.request.terminalId,
      );
      unmarkTerminalPendingCreate(job.request.hostId, job.request.terminalId);
    }
  }, [
    activeHostId,
    createJobs,
    durableAuthority.collection,
    unmarkTerminalPendingCreate,
  ]);

  const durableRenameIdentityKeys = useMemo(
    () =>
      new Set(
        plainTerminalCollectionValues(durableAuthority.collection).map(
          (terminal) =>
            plainTerminalCollectionIdentityKey(
              terminal.record.hostId,
              terminal.record.terminalId,
            ),
        ),
      ),
    [durableAuthority.collection],
  );

  const listState = terminalsListState({
    computerNeeded,
    failedCreateCount: failedCreates.length,
    closeCapability,
    fleetGapPending: incompleteFleet && !fleetGapSettled,
    rowCount: rows.length,
    listPending: list.isPending,
    listFailed: list.isError || durableFailed,
    durableUnread: durableAuthority.collection === undefined && !durableFailed,
  });
  const display = useTerminalDisplay(epicId, activeHostId, rows, listState);
  return {
    computerNeeded,
    ...display,
    failedCreates,
    errorMessage:
      list.error?.message ?? durableAuthority.query.error?.message ?? null,
    isRetrying: list.isFetching || durableAuthority.query.isFetching,
    retry,
    hostId: activeHostId,
    prepareOpenRow,
    closeCapability,
    closeCanMutate,
    closePending: closeMutation.isPending,
    onDurableClose,
    durableRenameIdentityKeys,
    durableRenamePending: renameMutation.isPending,
    onDurableRename,
  };
}

export interface EpicTerminalRowActions {
  /** What the session is called on screen, from the one shared definition. */
  readonly label: string;
  /** The task's directory on the row's host, for the row's opened tile name. */
  readonly taskHome: TaskHomeDirectory | null;
  readonly canRename: boolean;
  /**
   * Commits a rename through whichever authority owns this row, returning
   * whether the caller may now close its editor.
   *
   * `false` means REFUSED - nothing was sent and the typed title exists
   * nowhere else, so the editor has to stay open or the text is lost. `true`
   * covers both a dispatched rename and a settled no-op (blank or unchanged).
   *
   * The caller still settles on the same gesture rather than on the ack: this
   * is a synchronous return, not a `mutate`-scoped callback, so nothing can
   * drop it. Both rename paths patch their cached `terminal.list` row
   * optimistically (rolling back on error), so an accepted title is on screen
   * before the host answers.
   */
  readonly submitRename: (next: string) => boolean;
  /**
   * Not a pending flag: it also encodes "not permitted" (unsupported future
   * ref, unknown capability, no mutation authority).
   */
  readonly closeDisabled: boolean;
  readonly requestClose: () => void;
}

/**
 * A single row's rename and close, routed to the authority that owns it.
 */
export function useEpicTerminalRowActions(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string;
  readonly session: ListedTerminalSidebarSession;
  readonly durable: boolean;
  readonly authority: EpicTerminalRowAuthority;
}): EpicTerminalRowActions {
  const { authority, durable, epicId, hostId, session, tabId } = args;
  // The row's terminal lives on the host this surface LISTS (the Epic
  // session's - see the list above), so kill and rename go to that same
  // client. The app-wide wrappers were the last two reads that stayed on
  // the ambient host after the list moved: during a re-point they killed and
  // renamed host B's sessions from host A's rows.
  const rowHostClient = useEpicSessionHostClient();
  const taskHome = useTaskHomeDirectory(epicId, hostId);
  const kill = useTerminalKillFor(
    rowHostClient,
    "Couldn't close the terminal.",
    true,
  );
  const legacyRename = useTerminalRenameFor(rowHostClient);
  const navigateNested = useEpicNestedFocusNavigation();
  const prepareCloseCanvasTabFocusTarget = useEpicCanvasStore(
    (s) => s.prepareCloseCanvasTabFocusTarget,
  );
  const hasUnsupportedFutureRef = useEpicCanvasStore((state) =>
    Object.values(state.canvasByTabId).some((canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).some(
        (ref) =>
          ref?.type === "terminal" &&
          ref.hostId === hostId &&
          ref.id === session.sessionId &&
          isUnsupportedEpicTerminalRef(ref),
      ),
    ),
  );

  const renameMode = hasUnsupportedFutureRef
    ? "disabled"
    : resolveTerminalSidebarRenameMode({
        capability: authority.closeCapability,
        canMutate: authority.closeCanMutate,
        hasProjection: authority.durableRenameIdentityKeys.has(
          plainTerminalCollectionIdentityKey(hostId, session.sessionId),
        ),
      });
  let renamePending = false;
  if (renameMode === "capable") renamePending = authority.durableRenamePending;
  if (renameMode === "legacy") renamePending = legacyRename.isPending;
  const moving = useMovingHost(hostId) !== null;
  const canRename = !moving && renameMode !== "disabled" && !renamePending;
  const label = terminalSessionLabel(session, taskHome);

  const submitRename = (next: string): boolean => {
    if (isHostMoving(hostId) || showHostUpdateNeededForGesture(hostId))
      return false;
    // A refusal has to reach the caller. `canRename` is a CONJUNCTION, and
    // BOTH conjuncts can go false while an editor is already open:
    //   - `renameMode` becomes "disabled" when the host stops being mutable
    //     (disconnect, permission change, or a tile that turns out to hold an
    //     unsupported future ref);
    //   - `renamePending` is PANEL-WIDE, not per row - both rename paths share
    //     one mutation observer - so ANOTHER row's in-flight rename refuses
    //     this one. That is the same single-observer fact that makes the guard
    //     worth keeping here at all, and it is exactly why "the editor closed
    //     on commit, so it cannot outlive a pending transition" was wrong: it
    //     reasons per row about a panel-wide flag.
    // Closing on a refusal would drop the typed title with no RPC, no
    // optimistic patch and no error, so the caller closes only on `true`.
    //
    // Contrast the two epic sidebar trees, which DID drop their pending guard:
    // those chain renames through the overlay store's stamp/tombstone.
    if (!canRename) return false;
    const trimmed = next.trim();
    // Nothing to send, but the gesture is settled - blank or unchanged is a
    // cancel, and the editor should close on it.
    if (trimmed.length === 0 || trimmed === label) return true;
    // The mutation optimistically patches the cached `terminal.list` rows,
    // so this row AND any open canvas tab for the session update before the
    // host round-trip (with rollback on error).
    if (renameMode === "capable") {
      // Propagated, not re-decided. The authority re-checks the same durable
      // policy under its own state, and a second copy of that answer here
      // could report `true` while the authority silently dropped the call.
      return authority.onDurableRename(hostId, session.sessionId, trimmed);
    }
    legacyRename.mutate({ sessionId: session.sessionId, title: trimmed });
    return true;
  };

  // "Close" terminates the PTY AND closes its open canvas tab. Killing alone
  // only drops the host session (and its row); the open tile would
  // otherwise linger until the exit frame round-trips - and not at all if the
  // tile is currently unmounted. Closing the tab here makes the action
  // immediate and mount-independent. `findOpenTileInTab` returns null when
  // no tab is open for this session, so a list-only session just gets killed.
  const requestClose = (): void => {
    if (isHostMoving(hostId) || showHostUpdateNeededForGesture(hostId)) return;
    if (hasUnsupportedFutureRef) return;
    if (durable) {
      if (
        authority.closeCapability !== "capable" ||
        !authority.closeCanMutate ||
        authority.closePending
      ) {
        return;
      }
      authority.onDurableClose(hostId, session.sessionId);
      return;
    }
    if (authority.closeCapability === "unknown" || kill.isPending) return;
    const found = findOpenTileInTab(
      tabId,
      makeListedEpicTerminalRef({
        session,
        hostId,
        instanceId: "legacy-close-lookup",
        durable: false,
        taskHome,
      }),
    );
    if (found !== null) {
      navigateNested(
        epicId,
        tabId,
        () =>
          prepareCloseCanvasTabFocusTarget(
            tabId,
            found.paneId,
            found.instanceId,
          ),
        "user",
      );
    }
    kill.mutate({ sessionId: session.sessionId });
  };

  return {
    label,
    taskHome,
    canRename,
    submitRename,
    closeDisabled:
      moving ||
      hasUnsupportedFutureRef ||
      (durable
        ? authority.closeCapability !== "capable" ||
          !authority.closeCanMutate ||
          authority.closePending
        : authority.closeCapability === "unknown" || kill.isPending),
    requestClose,
  };
}
