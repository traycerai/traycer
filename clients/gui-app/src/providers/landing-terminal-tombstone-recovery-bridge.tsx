import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { isRelayFuseRecoveryCandidate } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostBinding } from "@/lib/host";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import {
  absentListingProvesDeath,
  useLandingPanelStore,
  type LandingTerminalPendingKill,
} from "@/stores/home/landing-panel-store";
import {
  useLandingTerminalKill,
  type LandingTerminalKillVariables,
} from "@/components/home/terminal-panel/use-landing-terminal-kill-mutation";
import {
  LandingTerminalAuthorityFleet,
  type LandingBrowserSessionEntries,
  type LandingTerminalAuthorityEntries,
  type LandingTerminalAuthorityEntry,
} from "@/components/home/terminal-panel/landing-terminal-authority-fleet";
import { LANDING_BROWSER_RECOVERY_HOST_CAP } from "@/components/home/terminal-panel/landing-browser-presentation";
import {
  selectLandingBrowserRecoveryHostIds,
  yieldLandingBrowserRecoveryHosts,
  LANDING_BROWSER_RECOVERY_ATTEMPT_MS,
  type LandingBrowserRecoveryQueue,
} from "@/providers/landing-browser-recovery-slots";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { useLandingBrowserTombstoneDrain } from "@/providers/landing-browser-tombstone-drain";
import {
  landingBrowserPendingKills,
  landingTabRefKey,
  landingTerminalPendingKills,
} from "@/stores/home/landing-panel-store";
import { getPlainTerminal } from "@/lib/terminals/plain-terminal-authority";
import { requestLandingTerminalClose } from "@/lib/terminals/landing-terminal-close-coordinator";
import { terminalTombstoneOutstanding } from "@/providers/landing-terminal-tombstone-outstanding";

const CAPABLE_CLOSE_RETRY_BASE_MS = 500;
/**
 * Increase the delay to limit traffic during persistent failures. Cap it
 * so we keep checking for recovery. A credential refresh or reconnect can
 * repair a route without changing capability or triggering another drain.
 */
const CAPABLE_CLOSE_RETRY_MAX_MS = 300_000;

/**
 * A pending create can land after `killed: false`. Once its tile unmounts,
 * we may never see the create fail or the terminal exit, so stop on the
 * tenth absence unless a fresh listing shows the terminal. Apply the
 * budget before splitting by capability, since either kind of host can
 * receive a pending-create kill.
 *
 * Ten answers on the normal backoff take about 4.25 minutes. A rejection
 * proves no absence and spending the budget on it could leak a live PTY.
 * Each drain episode starts fresh: after a route outage the create may
 * still be in flight.
 */
const PENDING_CREATE_KILL_ANSWER_BUDGET = 10;

/**
 * Track the RPC used. Even a capable host may need kill retries while
 * a create is pending. Plain close rejects unknown terminals. Kill
 * checks the plain registry, then the legacy manager, and returns
 * `killed: false` for an absent session.
 */
type TombstoneCloseArm = "plain" | "kill";

interface CapableCloseRetry {
  /** Keep the host separately because landingTabRefKey is opaque. */
  readonly hostId: string;
  attempt: number;
  /**
   * Count resolved kill attempts that leave the tombstone outstanding.
   * A rejection advances backoff but gives no evidence of absence, so
   * it must not spend the pending-create budget.
   */
  answers: number;
  timer: number | null;
  due: boolean;
  /** Scheduling a retry on a different RPC starts a fresh budget and delay. */
  arm: TombstoneCloseArm;
}

interface LandingTerminalKillDispatch {
  readonly mutateAsync: (
    variables: LandingTerminalKillVariables,
  ) => Promise<unknown>;
}

interface TombstoneRetryRefs {
  readonly authorityEntries: {
    current: LandingTerminalAuthorityEntries;
  };
  readonly dialable: { current: ReadonlyMap<string, TombstoneDrainability> };
  readonly inFlight: { current: ReadonlySet<string> };
  readonly mounted: { current: boolean };
  readonly retries: { current: Map<string, CapableCloseRetry> };
}

/**
 * Only plain close needs a fresh list. `canMutate` tracks list freshness,
 * so gating unary kill on it would stall retries during a stream reconnect.
 */
interface TombstoneDrainability {
  /** `terminal.kill` can be sent: the route is up and an authority resolved. */
  readonly kill: boolean;
  /** `terminal.plain.close` can be sent: capable, with a fresh listing. */
  readonly plain: boolean;
}

/**
 * Terminal dispatch and browser stream mounting need a route. An offline
 * host inside the relay fuse window permits a recovery dial, but only a
 * ready remote session proves that dial succeeded.
 */
function landingTombstoneRouteReady(
  directoryEntry: HostDirectoryEntry,
  hasReadySession: boolean,
): boolean {
  return (
    dialableHostEndpointFor(directoryEntry, hasReadySession) !== null &&
    (hasReadySession || !isRelayFuseRecoveryCandidate(directoryEntry))
  );
}

/**
 * Only an inventory proves the stream reached the device. Connecting,
 * failed and unsupported streams earn no renewal. A snapshot buys time
 * to drain once, since it cannot guarantee the device accepts closes.
 */
function landingBrowserRecoveryAnswering(
  sessions: BrowserSessionsState | null,
): boolean {
  if (sessions === null) return false;
  return sessions.inventoryReady;
}

// Recovery keys rely on NUL-free host IDs. Use the same separator to join
// and split each list so cohort comparisons stay stable.
const RECOVERY_HOST_KEY_SEPARATOR = "\u0000";

/**
 * The host ids a recovery key names. `[].join()` is `""`, which splits to one
 * empty id rather than to nothing - the case an empty mount list is.
 */
function splitRecoveryHostKey(key: string): readonly string[] {
  return key.length === 0 ? [] : key.split(RECOVERY_HOST_KEY_SEPARATOR);
}

function landingTerminalTombstoneDrainability(
  directoryEntry: HostDirectoryEntry,
  hasReadySession: boolean,
  authorityEntry: LandingTerminalAuthorityEntry | undefined,
): TombstoneDrainability {
  const routeReady = landingTombstoneRouteReady(
    directoryEntry,
    hasReadySession,
  );
  const authority = authorityEntry?.authority;
  const capability = authority?.capability.status;
  const kill =
    routeReady && (capability === "legacy" || capability === "capable");
  return {
    kill,
    plain: kill && capability === "capable" && authority?.canMutate === true,
  };
}

function clearCapableCloseRetry(
  retries: Map<string, CapableCloseRetry>,
  key: string,
): void {
  const retry = retries.get(key);
  if (retry !== undefined && retry.timer !== null) {
    clearTimeout(retry.timer);
  }
  retries.delete(key);
}

function cancelUndrainableCapableCloseRetries(args: {
  readonly retries: Map<string, CapableCloseRetry>;
  readonly pendingKeys: ReadonlySet<string>;
  readonly drainableByHostId: ReadonlyMap<string, TombstoneDrainability>;
}): void {
  for (const [key, retry] of args.retries) {
    // Keyed on the `kill` arm, the weaker of the two: a host whose listing has
    // merely gone stale can still serve a kill, so tearing its retry down here
    // would strand the arm that had no reason to stop.
    if (
      args.pendingKeys.has(key) &&
      args.drainableByHostId.get(retry.hostId)?.kill === true
    ) {
      continue;
    }
    clearCapableCloseRetry(args.retries, key);
  }
}

/**
 * Both arms need an outstanding close and a route. Plain close also needs
 * a projected terminal. Kill must work without one on either host version
 * because the host may never have acknowledged this session.
 */
function closeRetryStillWarranted(args: {
  readonly pending: LandingTerminalPendingKill;
  readonly refs: TombstoneRetryRefs;
  readonly arm: TombstoneCloseArm;
}): boolean {
  if (!terminalTombstoneOutstanding(args.pending)) return false;
  // Per-arm, so a stale listing stops only the arm that reads one.
  const drainable = args.refs.dialable.current.get(args.pending.hostId);
  if (drainable === undefined) return false;
  if (!(args.arm === "kill" ? drainable.kill : drainable.plain)) {
    return false;
  }
  const currentEntry = args.refs.authorityEntries.current[args.pending.hostId];
  if (currentEntry === undefined) return false;
  const capability = currentEntry.authority.capability.status;
  if (args.arm === "kill") {
    return capability === "legacy" || capability === "capable";
  }
  if (capability !== "capable" || !currentEntry.authority.canMutate) {
    return false;
  }
  return (
    getPlainTerminal(
      currentEntry.authority.collection,
      args.pending.hostId,
      args.pending.sessionId,
    ) !== undefined
  );
}

function scheduleCloseRetry(args: {
  readonly key: string;
  readonly pending: LandingTerminalPendingKill;
  readonly refs: TombstoneRetryRefs;
  readonly arm: TombstoneCloseArm;
  /** The host answered and the tombstone survived it. A rejection is not one. */
  readonly answered: boolean;
  readonly signalRetry: () => void;
}): void {
  if (!args.refs.mounted.current) return;
  if (!closeRetryStillWarranted(args)) return;
  // Cancel the other arm's timer before the guard below so it cannot
  // block this request or pass on its accumulated delay.
  const stale = args.refs.retries.current.get(args.key);
  if (stale !== undefined && stale.arm !== args.arm) {
    clearCapableCloseRetry(args.refs.retries.current, args.key);
  }
  const prior = args.refs.retries.current.get(args.key);
  if (prior !== undefined && prior.timer !== null) return;
  const attempt = (prior?.attempt ?? 0) + 1;
  const retryDelay = Math.min(
    CAPABLE_CLOSE_RETRY_BASE_MS * 2 ** (attempt - 1),
    CAPABLE_CLOSE_RETRY_MAX_MS,
  );
  const nextRetry: CapableCloseRetry = {
    hostId: args.pending.hostId,
    attempt,
    answers: (prior?.answers ?? 0) + (args.answered ? 1 : 0),
    timer: null,
    due: false,
    arm: args.arm,
  };
  nextRetry.timer = window.setTimeout(() => {
    if (!args.refs.mounted.current) return;
    nextRetry.timer = null;
    nextRetry.due = true;
    args.signalRetry();
  }, retryDelay);
  args.refs.retries.current.set(args.key, nextRetry);
}

/**
 * Mark and dispatch the same action so a new projection can bypass kill
 * backoff. Waiting preserves a possible live PTY's record. Discarding
 * retires it without another request.
 */
type TombstoneCloseAction = TombstoneCloseArm | "discard" | "wait";

function intendedCloseAction(args: {
  readonly entry: LandingTerminalAuthorityEntry | undefined;
  readonly killAnswers: number;
  readonly pending: LandingTerminalPendingKill;
  readonly plainDrainable: boolean;
}): TombstoneCloseAction {
  const authority = args.entry?.authority;
  if (authority === undefined) return "wait";
  const capability = authority.capability.status;
  if (capability !== "legacy" && capability !== "capable") return "wait";
  // A create can land alongside the last negative kill answer. A live
  // projection outweighs even an exhausted absence budget.
  const projected =
    capability === "capable" &&
    args.plainDrainable &&
    getPlainTerminal(
      authority.collection,
      args.pending.hostId,
      args.pending.sessionId,
    ) !== undefined;
  if (projected) return "plain";
  // Both legacy and capable hosts can receive pending-create kills.
  if (
    args.pending.pendingCreate &&
    args.killAnswers >= PENDING_CREATE_KILL_ANSWER_BUDGET
  ) {
    return "discard";
  }
  if (capability === "legacy") return "kill";
  if (!args.plainDrainable) {
    // Wait for fresh evidence of disappearance only where it can settle
    // the close. Unary kill needs no listing.
    return absentListingProvesDeath(args.pending) ? "wait" : "kill";
  }
  // Plain close rejects unknown ids. A pending create may still land under
  // its client-supplied id, and a legacy session on an upgraded host may
  // never appear here. Kill can fall back to the legacy manager.
  return absentListingProvesDeath(args.pending) ? "discard" : "kill";
}

interface TombstoneDispatchDecision {
  readonly action: TombstoneCloseAction;
  /** The arm about to be spent, or `null` when this pass sends nothing. */
  readonly arm: TombstoneCloseArm | null;
  /** This pass may send: an arm recovered, the arm changed, or a retry is due. */
  readonly admitted: boolean;
  /** This arm is not the one this key was last dispatched on. */
  readonly firstSight: boolean;
}

/**
 * Dispatch on first sight of an arm, recovery of that arm, or a due retry.
 * A new tombstone on an already reachable host may have no timer or edge.
 * A plain close rejected during a stale listing cannot schedule its retry,
 * so watch for list recovery even while kill stays available. A projection
 * can also switch the RPC without any change in host capability.
 */
function tombstoneDispatchDecision(args: {
  readonly attempted: ReadonlyMap<string, TombstoneCloseArm>;
  readonly drainable: TombstoneDrainability;
  readonly entry: LandingTerminalAuthorityEntry | undefined;
  readonly key: string;
  readonly pending: LandingTerminalPendingKill;
  readonly previous: TombstoneDrainability | undefined;
  readonly retry: CapableCloseRetry | undefined;
}): TombstoneDispatchDecision {
  const action = intendedCloseAction({
    entry: args.entry,
    // Plain close cannot contribute evidence of absence to the kill budget.
    killAnswers: args.retry?.arm === "kill" ? args.retry.answers : 0,
    pending: args.pending,
    plainDrainable: args.drainable.plain,
  });
  const arm = action === "plain" || action === "kill" ? action : null;
  const armRecovered =
    arm === "plain"
      ? args.previous?.plain !== true
      : args.previous?.kill !== true;
  const firstSight = args.attempted.get(args.key) !== arm;
  return {
    action,
    arm,
    admitted: armRecovered || firstSight || args.retry?.due === true,
    firstSight,
  };
}

/** Sends `terminal.plain.close`. Reached only for a projection that exists. */
function dispatchCapableClose(args: {
  readonly entry: LandingTerminalAuthorityEntry;
  readonly key: string;
  readonly pending: LandingTerminalPendingKill;
  readonly retry: CapableCloseRetry | undefined;
  readonly refs: TombstoneRetryRefs;
  readonly signalRetry: () => void;
}): void {
  if (args.retry !== undefined) args.retry.due = false;
  args.refs.inFlight.current = new Set([
    ...args.refs.inFlight.current,
    args.key,
  ]);
  void requestLandingTerminalClose({
    hostId: args.pending.hostId,
    sessionId: args.pending.sessionId,
    // Share an in-flight request with the panel for this terminal lifetime,
    // even if the two callers chose different RPCs.
    close: () =>
      args.entry.mutations.close
        .mutateAsync({
          hostId: args.pending.hostId,
          terminalId: args.pending.sessionId,
        })
        .then(() => undefined),
  })
    .then(
      (outcome) => {
        // Only the OWNER retires the record. The coordinator keys by the
        // terminal's lifetime rather than by RPC, so this close can join an
        // in-flight `terminal.kill` - which reports an already-gone session as
        // `killed: false` DATA, and for a `pendingCreate` record the kill
        // mutation keeps the tombstone on exactly that answer. Clearing here off
        // a joined promise would overrule the owner and strand the PTY the
        // create is about to produce.
        // A joiner has no answer for its own arm. Its dispatch mark can
        // outlast the joined request, so schedule a retry as for rejection.
        // The scheduler checks whether the owner retired the record.
        if (!outcome.owned) {
          scheduleCloseRetry({ ...args, answered: false, arm: "plain" });
          return;
        }
        useLandingPanelStore.getState().clearPendingKill(args.pending);
        clearCapableCloseRetry(args.refs.retries.current, args.key);
      },
      () => scheduleCloseRetry({ ...args, answered: false, arm: "plain" }),
    )
    .finally(() => {
      const next = new Set(args.refs.inFlight.current);
      next.delete(args.key);
      args.refs.inFlight.current = next;
      // Ref cleanup cannot render. Recheck authority changes skipped
      // while this request was in flight.
      args.signalRetry();
    });
}

/**
 * Deferred offline closes need backoff even if the route never changes
 * again. The kill mutation's onSuccess sees the acknowledgement and
 * decides whether to retire the tombstone.
 */
function dispatchLegacyClose(args: {
  readonly kill: LandingTerminalKillDispatch;
  readonly key: string;
  readonly pending: LandingTerminalPendingKill;
  readonly retry: CapableCloseRetry | undefined;
  readonly refs: TombstoneRetryRefs;
  readonly signalRetry: () => void;
}): void {
  if (args.retry !== undefined) args.retry.due = false;
  args.refs.inFlight.current = new Set([
    ...args.refs.inFlight.current,
    args.key,
  ]);
  void requestLandingTerminalClose({
    hostId: args.pending.hostId,
    sessionId: args.pending.sessionId,
    // FIFO scheduling cannot coalesce duplicate kills. Without the shared
    // coordinator one gesture could send two RPCs and invalidate twice.
    close: () =>
      args.kill
        .mutateAsync({
          hostId: args.pending.hostId,
          sessionId: args.pending.sessionId,
        })
        .then(() => undefined),
  })
    .then(
      // A resolved kill can leave a pending create outstanding. Its arm
      // already has a dispatch mark, so schedule a retry or it may never run
      // again on a stable route.
      () => {
        if (terminalTombstoneOutstanding(args.pending)) {
          scheduleCloseRetry({ ...args, answered: true, arm: "kill" });
          return;
        }
        clearCapableCloseRetry(args.refs.retries.current, args.key);
      },
      () => scheduleCloseRetry({ ...args, answered: false, arm: "kill" }),
    )
    .finally(() => {
      const next = new Set(args.refs.inFlight.current);
      next.delete(args.key);
      args.refs.inFlight.current = next;
      // Wake the drain after ref cleanup to catch skipped authority changes.
      args.signalRetry();
    });
}

/** Routes a tombstone to whatever `intendedCloseAction` selected for it. */
function dispatchTombstoneClose(args: {
  readonly action: TombstoneCloseAction;
  readonly entry: LandingTerminalAuthorityEntry | undefined;
  readonly kill: LandingTerminalKillDispatch;
  readonly key: string;
  readonly pending: LandingTerminalPendingKill;
  readonly retry: CapableCloseRetry | undefined;
  readonly refs: TombstoneRetryRefs;
  readonly signalRetry: () => void;
}): void {
  const { entry } = args;
  if (entry === undefined) return;
  if (args.action === "wait") return;
  if (args.action === "discard") {
    // A fresh listing omits an acknowledged session, or a pending create
    // exhausted its answer budget without a fresh listing showing it.
    useLandingPanelStore.getState().clearPendingKill(args.pending);
    clearCapableCloseRetry(args.refs.retries.current, args.key);
    return;
  }
  if (args.action === "plain") {
    dispatchCapableClose({
      entry,
      key: args.key,
      pending: args.pending,
      retry: args.retry,
      refs: args.refs,
      signalRetry: args.signalRetry,
    });
    return;
  }
  dispatchLegacyClose({
    kill: args.kill,
    key: args.key,
    pending: args.pending,
    retry: args.retry,
    refs: args.refs,
    signalRetry: args.signalRetry,
  });
}

/**
 * Drains durable landing-terminal close tombstones when their bound host
 * returns. This lives above the router so leaving the landing page cannot
 * strand an offline-close shell until the user happens to return home.
 */
export function LandingTerminalTombstoneRecoveryBridge(): ReactNode {
  const directory = useHostDirectoryList();
  const binding = useHostBinding();
  // Subscribe to the mixed array so every replacement triggers a pass,
  // even when the terminal slice is unchanged. Filter at use sites:
  // browser tabs drain through their device coordinator.
  const allPendingKills = useLandingPanelStore((state) => state.pendingKills);
  const kill = useLandingTerminalKill();
  const killRef = useRef(kill);
  const inFlightRef = useRef<ReadonlySet<string>>(new Set());
  // Track the last RPC per key. A projection can switch kill to plain
  // close on the same host, making the key eligible immediately.
  const attemptedRef = useRef<ReadonlyMap<string, TombstoneCloseArm>>(
    new Map(),
  );
  const retriesRef = useRef<Map<string, CapableCloseRetry>>(new Map());
  const mountedRef = useRef(true);
  const [retryGeneration, setRetryGeneration] = useState(0);
  const [fleetSettled, setFleetSettled] = useState(false);
  const [authorityEntries, setAuthorityEntries] =
    useState<LandingTerminalAuthorityEntries>({});
  const handleAuthorityEntry = useCallback(
    (hostId: string, entry: LandingTerminalAuthorityEntry | null): void => {
      setAuthorityEntries((current) => {
        if (entry !== null) {
          if (current[hostId] === entry) return current;
          return { ...current, [hostId]: entry };
        }
        if (current[hostId] === undefined) return current;
        const next = { ...current };
        delete next[hostId];
        return next;
      });
    },
    [],
  );
  // Keep yield order in state so giving up a slot triggers a render to
  // update the mounted streams without waiting for another event.
  const [recoveryQueue, setRecoveryQueue] =
    useState<LandingBrowserRecoveryQueue>(() => new Map());
  const [browserSessions, setBrowserSessions] =
    useState<LandingBrowserSessionEntries>({});
  const handleBrowserSessions = useCallback(
    (hostId: string, state: BrowserSessionsState | null): void => {
      setBrowserSessions((current) => {
        if (state !== null) {
          if (current[hostId] === state) return current;
          return { ...current, [hostId]: state };
        }
        if (current[hostId] === undefined) return current;
        const next = { ...current };
        delete next[hostId];
        return next;
      });
    },
    [],
  );
  // Busy and indeterminate hosts can stay that way indefinitely. Follow
  // dialability so the RPC can try without waiting for "available".
  // Recording a speculative fuse-window dial as recovery would hide the
  // real offline-to-dialable transition. A ready session overrides offline
  // even if the directory never updates, so subscribe to readiness below.
  const dialableRef = useRef<ReadonlyMap<string, TombstoneDrainability>>(
    new Map(),
  );
  const directoryHostIds = useMemo(
    () => (directory.data ?? []).map((entry) => entry.hostId),
    [directory.data],
  );
  // Probe every tombstoned terminal host until the registry answers. A
  // local directory row alone cannot tell us whether the fleet settled.
  // Then skip departed hosts but keep their tombstones: deregistration
  // revokes credentials and the same host id can return with a live PTY.
  // Rows may lag settlement across sign-in changes. Since this only gates
  // probes, the next snapshot can safely correct the selection.
  const authorityHostIds = useMemo(() => {
    const tombstoned = [
      ...new Set(
        landingTerminalPendingKills(allPendingKills).map(
          (pending) => pending.hostId,
        ),
      ),
    ];
    if (!fleetSettled) return tombstoned;
    const fleet = new Set(directoryHostIds);
    return tombstoned.filter((hostId) => fleet.has(hostId));
  }, [allPendingKills, directoryHostIds, fleetSettled]);
  const browserPendingKills = useMemo(
    () => landingBrowserPendingKills(allPendingKills),
    [allPendingKills],
  );
  const hasReadySessionFor = useRemoteSessionsPollReadiness(directoryHostIds);
  // Consider each routable device once, oldest tombstone first. Browser
  // streams count against MAX_STREAMS_PER_WINDOW even when unreachable.
  // A departed device keeps its tombstone until it can return with a route.
  const browserCandidateHostIds = useMemo(() => {
    const routable = new Map(
      (directory.data ?? []).map((entry) => [
        entry.hostId,
        landingTombstoneRouteReady(entry, hasReadySessionFor(entry.hostId)),
      ]),
    );
    const candidates: string[] = [];
    for (const pending of browserPendingKills) {
      if (routable.get(pending.hostId) !== true) continue;
      if (candidates.includes(pending.hostId)) continue;
      candidates.push(pending.hostId);
    }
    return candidates;
  }, [browserPendingKills, directory.data, hasReadySessionFor]);
  // Cap background streams to leave room for visible surfaces. A route
  // can stay silent, so lease the slots to avoid blocking later devices.
  // Releasing a coordinator also lets a refused visible one try again.
  const browserHostIds = useMemo(
    () =>
      selectLandingBrowserRecoveryHostIds({
        candidateHostIds: browserCandidateHostIds,
        queue: recoveryQueue,
        cap: LANDING_BROWSER_RECOVERY_HOST_CAP,
      }),
    [browserCandidateHostIds, recoveryQueue],
  );
  // Track inventory readiness by device. Depending on every session frame
  // would restart the timer for a chatty device and starve the queue.
  const browserAnsweringKey = browserHostIds
    .filter((hostId) =>
      landingBrowserRecoveryAnswering(browserSessions[hostId] ?? null),
    )
    .join(RECOVERY_HOST_KEY_SEPARATOR);
  // Use list contents as dependencies so unrelated readiness changes
  // and terminal updates do not keep rescheduling the rotation timer.
  const browserCandidateKey = browserCandidateHostIds.join(
    RECOVERY_HOST_KEY_SEPARATOR,
  );
  const browserMountedKey = browserHostIds.join(RECOVERY_HOST_KEY_SEPARATOR);
  // Under contention the mounted group gets one initial deadline. New
  // candidates must not reset it while the same devices hold the slots.
  // Remember each device's first inventory for this group so it can renew
  // the deadline at most once, even across reconnects.
  const browserLeaseRef = useRef<{
    readonly cohortKey: string;
    readonly answered: ReadonlySet<string>;
    readonly dueAtMs: number;
  } | null>(null);
  // Rotate only when a device is waiting. Otherwise the stream can reconnect in
  // place. Each device's first inventory in this group renews the lease without
  // cancelling it. Even a device that answers may keep refusing closes.
  //
  // Read the current lists from their keys. Drained devices leave the
  // candidates, changing the mounted group and cancelling this timer. At expiry
  // all remaining mounts yield to the back of the queue. They keep their
  // tombstones. The drain retries refused closes independently, even without
  // contention. A new ready generation resets its backoff.
  useEffect(() => {
    const candidateHostIds = splitRecoveryHostKey(browserCandidateKey);
    const mountedHostIds = splitRecoveryHostKey(browserMountedKey);
    if (candidateHostIds.length <= mountedHostIds.length) {
      browserLeaseRef.current = null;
      return;
    }
    const nowMs = Date.now();
    const held = browserLeaseRef.current;
    const carried = held?.cohortKey === browserMountedKey ? held : null;
    const answered = new Set([
      ...(carried?.answered ?? []),
      ...splitRecoveryHostKey(browserAnsweringKey),
    ]);
    const renewed =
      carried === null || answered.size > carried.answered.size
        ? nowMs + LANDING_BROWSER_RECOVERY_ATTEMPT_MS
        : carried.dueAtMs;
    const lease = {
      cohortKey: browserMountedKey,
      answered,
      dueAtMs: renewed,
    };
    browserLeaseRef.current = lease;
    const timer = setTimeout(
      () => {
        browserLeaseRef.current = null;
        setRecoveryQueue((queue) =>
          yieldLandingBrowserRecoveryHosts({
            queue,
            candidateHostIds,
            yieldingHostIds: mountedHostIds,
          }),
        );
      },
      Math.max(0, lease.dueAtMs - nowMs),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [browserCandidateKey, browserMountedKey, browserAnsweringKey]);
  useLandingBrowserTombstoneDrain({
    pendingKills: browserPendingKills,
    browserSessions,
  });
  const authorityEntriesRef = useRef(authorityEntries);

  useEffect(() => {
    killRef.current = kill;
  }, [kill]);

  // Subscribe separately to fleet settlement. An empty remote listing can
  // leave local rows identical, so TanStack structural sharing may conceal
  // the transition and keep probes running for departed hosts.
  useEffect(() => {
    const directoryService = binding?.directory ?? null;
    if (directoryService === null) return;
    const syncFleetSettled = (): void => {
      setFleetSettled(directoryService.hasSettledFleet());
    };
    syncFleetSettled();
    const subscription = directoryService.onChange(syncFleetSettled);
    return () => {
      subscription.dispose();
    };
  }, [binding]);

  useEffect(() => {
    authorityEntriesRef.current = authorityEntries;
  }, [authorityEntries]);

  useEffect(() => {
    mountedRef.current = true;
    const retries = retriesRef.current;
    return () => {
      mountedRef.current = false;
      for (const retry of retries.values()) {
        if (retry.timer !== null) clearTimeout(retry.timer);
      }
      retries.clear();
    };
  }, []);

  useEffect(() => {
    const entries = directory.data ?? [];
    const currentDrainable = new Map(
      entries.map((entry) => [
        entry.hostId,
        landingTerminalTombstoneDrainability(
          entry,
          hasReadySessionFor(entry.hostId),
          authorityEntries[entry.hostId],
        ),
      ]),
    );
    const previousDialable = dialableRef.current;
    dialableRef.current = currentDrainable;
    const retryRefs: TombstoneRetryRefs = {
      authorityEntries: authorityEntriesRef,
      dialable: dialableRef,
      inFlight: inFlightRef,
      mounted: mountedRef,
      retries: retriesRef,
    };

    const pendingKills = landingTerminalPendingKills(allPendingKills);
    const pendingKeys = new Set(
      pendingKills.map((pending) => landingTabRefKey(pending)),
    );
    cancelUndrainableCapableCloseRetries({
      retries: retriesRef.current,
      pendingKeys,
      drainableByHostId: currentDrainable,
    });
    // Forget keys that are no longer outstanding, so a session id that is
    // tombstoned again later is seen fresh rather than inheriting the earlier
    // close's "already dispatched" mark.
    attemptedRef.current = new Map(
      [...attemptedRef.current].filter(([key]) => pendingKeys.has(key)),
    );

    if (pendingKills.length === 0) return;

    for (const pending of pendingKills) {
      // Gate on kill so a stale listing blocks only plain close.
      const drainable = currentDrainable.get(pending.hostId);
      if (drainable?.kill !== true) continue;
      const key = landingTabRefKey(pending);
      const retry = retriesRef.current.get(key);
      const entry = authorityEntries[pending.hostId];
      const decision = tombstoneDispatchDecision({
        attempted: attemptedRef.current,
        drainable,
        entry,
        key,
        pending,
        previous: previousDialable.get(pending.hostId),
        retry,
      });
      if (decision.action === "wait" || !decision.admitted) continue;
      if (inFlightRef.current.has(key)) continue;
      // Only a real arm is marked. A discard sends nothing, so there is no
      // attempt to record against it.
      if (decision.firstSight && decision.arm !== null) {
        attemptedRef.current = new Map([
          ...attemptedRef.current,
          [key, decision.arm],
        ]);
      }
      dispatchTombstoneClose({
        action: decision.action,
        entry,
        kill: killRef.current,
        key,
        pending,
        retry,
        refs: retryRefs,
        signalRetry: () => setRetryGeneration((current) => current + 1),
      });
    }
  }, [
    authorityEntries,
    directory.data,
    allPendingKills,
    hasReadySessionFor,
    retryGeneration,
  ]);

  return (
    <LandingTerminalAuthorityFleet
      hostIds={authorityHostIds}
      browserHostIds={browserHostIds}
      // Report only. The panel owns the reconciliation of the browser slice;
      // this bridge is mounted above the router and would otherwise adopt and
      // drop against snapshots the panel had already acted on.
      browserArm="report-only"
      onEntry={handleAuthorityEntry}
      onBrowserSessions={handleBrowserSessions}
    />
  );
}
