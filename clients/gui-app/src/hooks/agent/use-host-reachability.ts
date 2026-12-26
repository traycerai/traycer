import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import {
  hasReadyRemoteSession,
  poolSessionPresence,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { type HostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  POOL_HOST_ID,
  type HostKind,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  HostDirectoryReadingContext,
  useHostDirectoryReading,
} from "@/hooks/host/use-host-directory-reading";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useHostListingUnsettled } from "@/hooks/host/use-host-discovery-concluded";
import { HOST_STARTING_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { hostDirectoryVerdict } from "@/hooks/agent/host-directory-verdict";

export {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
  quotedHostReference,
  UNNAMED_HOST_LABEL,
} from "@/lib/host/host-name";

export type HostReachabilityStatus =
  | "checking"
  | "reachable"
  | "unreachable"
  | "host-starting";

/**
 * What EVIDENCE produced this verdict.
 *
 * `directory` — the host directory resolved and answered, or, for a computer
 * it lists, the lease reads it dead `offline` while its row reads reachable.
 * This is the strong form, and the only one that may drive a destructive or
 * persisted side effect.
 *
 * `starting-deadline` — the host was starting and never finished within
 * `HOST_STARTING_BUDGET_MS`, so the tile stopped waiting (invariant 6). The
 * host may well be fine and merely slow; what expired is the UI's patience,
 * not the machine.
 *
 * The distinction exists because three surfaces fire
 * `emitTerminalClosedNotification` off `unreachable`, and that notification is
 * a PERSISTED claim that a session ended. A boot that overruns its budget must
 * be allowed to change what the tile SHOWS without also writing "Terminal
 * permanently closed" into the notification feed for a PTY that is still
 * running. Bounded loading owes the reader a terminal presentation; it does
 * not owe them a death event, and manufacturing one would re-create the
 * 2026-07-14 incident with a timer instead of an empty directory.
 */
export type HostReachabilityBasis = "directory" | "starting-deadline";

/**
 * WHOSE MACHINE the bound host is - this one, or another of the user's.
 *
 * `unknown` is a real third answer and not a placeholder: before the directory
 * resolves, for the unknown-host placeholder, and for a bound host the
 * directory has no entry for at all, there is nothing that says which.
 *
 * It exists because "cannot reach this host" means two different things to a
 * person depending on the answer, and one surface has to persist a claim about
 * it. A LOCAL host that went unreachable took its PTYs with it on the machine
 * the reader is sitting at. A REMOTE one is somebody's closed laptop - the
 * reader did not close anything, and telling them a terminal closed is a claim
 * about a machine this client cannot observe.
 *
 * The distinction is routine: every agent on every other machine the user owns is now in the tree, and most of
 * those machines are asleep most of the time.
 *
 * The directory's own `HostKind` is reused rather than narrowed to the two
 * values the one consumer branches on. Narrowing would mean mapping `mock`
 * onto `local` here, which is a claim about a fixture host that nothing has
 * checked - and a value invented in this file could drift from the directory's
 * meaning of the same word. Consumers ask for the kind they care about.
 */
export type HostReachabilityHostKind = HostKind | "unknown";

export interface HostReachability {
  readonly status: HostReachabilityStatus;
  /**
   * The directory's name for the host, or {@link UNNAMED_HOST_LABEL}. Copy
   * that opens a sentence with it reads {@link hostLabelAtSentenceStart}, and
   * copy that quotes it reads {@link quotedHostReference}.
   */
  readonly hostLabel: string;
  /** Why, when `status` is `unreachable`. `null` for every other status. */
  readonly unavailability: HostUnavailability | null;
  /** How strong the evidence behind `status` is. See `HostReachabilityBasis`. */
  readonly basis: HostReachabilityBasis;
  /** Whose machine the bound host is. See `HostReachabilityHostKind`. */
  readonly hostKind: HostReachabilityHostKind;
}

/**
 * Reachability check for a tile's bound host.
 *
 * Per CLAUDE.md tabs are bound to a host for life. This hook is only a
 * directory-membership gate for renderers that need to know whether the bound
 * host still exists. It is NOT a remote reachability probe and must never write
 * viewer-reachability provenance; the cloud's `connectivity` verdict is status
 * evidence for the host list, not proof that an already-bound tab is
 * permanently dead.
 *
 * Rows that carry the unknown-host placeholder (legacy artifacts
 * created before per-tile binding existed, or transient pre-binding
 * states) report "reachable" so they continue to render against
 * whichever host the renderer is currently using.
 *
 * "unreachable" is reserved for a directory that HAS entries but not the
 * bound host (foreign machine, past identity, or a host marked
 * unavailable). On a shell with no local host, a host missing before the
 * registry's first answer reports "checking" instead: nobody has said yet. A resolved-but-EMPTY directory reports "host-starting"
 * instead - the local host simply hasn't published yet. A listed computer
 * whose lease is dead `offline` reads "unreachable" `offline` while its row
 * still reads reachable, unless a session to it is ready.
 *
 * "host-starting" is BOUNDED (invariant 6): after `HOST_STARTING_BUDGET_MS`
 * the verdict falls to "unreachable" so the tile reaches a terminal
 * presentation with its affordances instead of waiting forever. The fall
 * carries `basis: "starting-deadline"` - read it before driving anything
 * destructive off "unreachable".
 *
 * An EXPECTED restart holds it: while the host's lease says
 * `restarting-expected`, a directory `offline` reads "host-starting" too, and
 * the budget above does not run. The lease's own bounds end the hold - one
 * restart episode for any host, the mutation lane's ceiling for this machine -
 * and the budget starts when the lease stops vouching.
 *
 * A host that is merely BUSY is reachable. See `HostAvailability`: `busy`
 * means the shell proved the process is alive and only a probe went
 * unanswered, and the entry keeps its real `websocketUrl` throughout, so
 * everything downstream of "reachable" (per-request dials, durable streams)
 * keeps working. Reading it as unreachable is what locked every chat on a
 * healthy machine read-only for two hours on 2026-08-11.
 *
 * The server pool is not in the directory and has no lease, so neither can
 * speak for it, and nothing else can prove it dead: its session dials
 * lazily, so "no ready session" is also every moment before the first dial
 * and every redial. It therefore never reads "unreachable" - that verdict
 * arms the dead-tile banner, the Clone offer and the terminal-closed
 * notification, while guessing "reachable" costs a dial that fails
 * recoverably (the `indeterminate` arm's reasoning). A drain the pool
 * ANNOUNCED reads "host-starting" until its session is ready again, the way
 * a lease's expected restart holds a host.
 */
export function useHostReachability(hostId: string): HostReachability {
  const lease = useHostLease(hostId);
  // A panel-provided reading where one exists (the sidebar tree), else this
  // consumer's own subscription; see `HostDirectoryReadingContext`.
  const { entries: directory, loading: directoryLoading } =
    useHostDirectoryReading(true);
  const hasReadySession = useRemoteSessionPollReadiness(hostId);
  const poolRestartExpected = usePoolRestartExpected(hostId);
  const shared = use(HostDirectoryReadingContext);
  const ownUnsettled = useHostListingUnsettled(hostId, shared === null);
  const listingUnsettled =
    shared === null
      ? ownUnsettled
      : shared.listedHostIds === null || shared.listedHostIds.has(hostId);
  const directoryVerdict = useMemo(
    () =>
      hostDirectoryVerdict({
        hostId,
        directory,
        directoryLoading,
        hasReadySession,
        poolRestartExpected,
        listingUnsettled,
      }),
    [
      hostId,
      directory,
      directoryLoading,
      hasReadySession,
      poolRestartExpected,
      listingUnsettled,
    ],
  );

  // The lease learns that a listed computer went off well before the
  // directory does: the desktop renderer reads the list on the main process's
  // 60 s ticks, and the web polls it every 60 s. A lease dead `offline` means
  // the authority knows of no session to the computer anywhere in the app, so
  // a listed computer that the directory still reads reachable reads what an
  // offline row reads: unreachable, `offline`, with its listed kind and label.
  // The row need not follow: a stale host key or a busy host's handshake
  // timeouts can kill the lease while the row stays reachable, and the
  // verdict then holds for as long as the lease stays dead. Only a live
  // session takes a lease out of dead, and the return watch holds one for
  // each of these the dial gate allows (`mountReturnWatch`). A ready session
  // outranks the lease here, as it outranks the directory's own `offline`.
  const leaseOffline =
    lease?.status === "dead" && lease.dead.reason === "offline";
  const listedVerdict = useMemo<HostReachability>(() => {
    if (
      !leaseOffline ||
      hasReadySession ||
      directoryVerdict.status !== "reachable" ||
      directoryVerdict.hostKind === "unknown"
    ) {
      return directoryVerdict;
    }
    return {
      status: "unreachable",
      hostLabel: directoryVerdict.hostLabel,
      unavailability: "offline",
      basis: "directory",
      hostKind: directoryVerdict.hostKind,
    };
  }, [directoryVerdict, leaseOffline, hasReadySession]);

  // An announced restart is not an outage. While the lease says
  // `restarting-expected`, the authority expects the host back: inside a
  // restart episode, which only a host that announces its restart opens
  // (`RESTART_INTENT_EPISODE_MS`, 60 s), or for this machine while its
  // mutation lane converges (`LOCAL_EXPECTED_OUTAGE_CEILING_MS`, 15 min). A
  // directory `offline` in that window is the restart itself, so it reads
  // `host-starting`, and every tile keeps its non-destructive wait instead of
  // the dead-tile banner, the Clone offer and the terminal's "permanently
  // closed" notification. A crash announces nothing and opens no episode,
  // so it still reads `offline`. A pool's announced drain is the same hold,
  // so the starting budget below does not run through it either.
  const restartExpected =
    lease?.status === "restarting-expected" || poolRestartExpected;
  const heldVerdict = useMemo<HostReachability>(() => {
    if (
      !restartExpected ||
      listedVerdict.status !== "unreachable" ||
      listedVerdict.unavailability !== "offline"
    ) {
      return listedVerdict;
    }
    return {
      status: "host-starting",
      hostLabel: listedVerdict.hostLabel,
      unavailability: null,
      basis: "directory",
      hostKind: listedVerdict.hostKind,
    };
  }, [listedVerdict, restartExpected]);

  // S2. `host-starting` was the one arm with no way out: the directory
  // cannot distinguish "this machine's host is three seconds from publishing"
  // from "it is never going to", and it answered the optimistic one FOREVER.
  // A chat bound to a host that never came back therefore sat behind
  // "Waiting for the host to start…" with its Clone offer withheld - the
  // affordance that would have let the user carry on was gated on the very
  // state that never ended.
  //
  // So the wait is bounded and the verdict falls to `unreachable`, which every
  // consumer already handles with its own affordances (Clone for chats, Close
  // for terminals, the informational banners elsewhere). Clone becomes
  // available AT the deadline rather than never.
  //
  // `basis` carries how we got here, and it is load-bearing rather than
  // decorative: the presentation falls, but a deadline is not proof of death,
  // so the persisted "Terminal permanently closed" notification stays gated on
  // directory evidence. See `HostReachabilityBasis`.
  //
  // The budget does not run while the lease vouches for a restart (above):
  // the lease's own bounds end that wait, and the 15 s start when it stops
  // vouching, so a restart that outlives its episode still reaches the fall.
  const startingBudgetElapsed = useLoadDeadline(
    heldVerdict.status === "host-starting" && !restartExpected ? hostId : null,
    HOST_STARTING_BUDGET_MS,
  );

  return useMemo<HostReachability>(() => {
    if (!startingBudgetElapsed) return heldVerdict;
    // Re-checked rather than assumed: the deadline's own key clears when the
    // status leaves `host-starting`, but reading the CURRENT verdict here is
    // what makes that a belt-and-braces invariant instead of a timing bet.
    if (heldVerdict.status !== "host-starting") return heldVerdict;
    return {
      status: "unreachable",
      hostLabel: heldVerdict.hostLabel,
      // `offline` is the retryable reason, and it is the honest one: the host
      // did not come up.
      unavailability: "offline",
      basis: "starting-deadline",
      // Carried through unchanged: whose machine this is does not change
      // because our patience ran out.
      hostKind: heldVerdict.hostKind,
    };
  }, [heldVerdict, startingBudgetElapsed]);
}

/**
 * The account lists the bound computer and it is offline: switched off,
 * asleep, or not answering. That is not proof that anything on it is gone,
 * so a surface bound to it says the computer is unreachable and waits for it,
 * and never draws or files a death.
 *
 * A computer the directory does not list at all (it left the account, or
 * belongs to a past identity) is `unreachable` and `offline` too, but has no
 * entry to read a kind from (`hostKind: "unknown"`). That one stays a death.
 */
export function isListedHostOffline(reachability: HostReachability): boolean {
  return (
    reachability.status === "unreachable" &&
    reachability.unavailability === "offline" &&
    reachability.hostKind !== "unknown"
  );
}

/**
 * The label a surface may NAME this host by, or `null` while the directory
 * has not resolved one, or has no name for it.
 *
 * `null` is what the tile copy (`tileHostName`) turns into "the host", and a
 * name into a quoted one, so an unnamed host is never quoted as if "the host"
 * were its name. One rule, encoded once, rather than each of the six tile
 * families inventing its own fallback phrase.
 */
export function resolvedHostLabel(
  reachability: HostReachability,
): string | null {
  if (reachability.status === "checking") return null;
  return reachability.hostLabel === UNNAMED_HOST_LABEL
    ? null
    : reachability.hostLabel;
}

/**
 * Reactive view of `hasReadyRemoteSession(hostId)`.
 *
 * A readiness flip changes NO directory value (a fuse-recovery dial
 * succeeding leaves the registry row `offline` for up to the lease TTL), so
 * reading it inside the directory-keyed memo above froze the answer: a
 * surface stayed "unreachable" while a working session was open, and could
 * stay "reachable" after the session died, until some unrelated directory
 * emit happened by.
 *
 * The subscription used to be a 1s poll, because the session cache was a
 * pull-only module map with nothing to subscribe to. It pushes now
 * (redesign P4.1): `subscribeRemoteSessionReadiness` fires on ready
 * boundaries, closes, supersession and linger expiry - every transition that
 * can change this answer - so the timer is gone and the answer is if
 * anything fresher, since a ready boundary no longer waits out a tick.
 *
 * Exported for every surface whose render reads session readiness: any
 * component that calls `hasReadyRemoteSession` (directly or through a
 * host-selection predicate without subscribing here has the
 * same frozen-answer bug this hook was written for.
 */
export function useRemoteSessionPollReadiness(hostId: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeRemoteSessionReadiness(onStoreChange),
    [],
  );
  const getSnapshot = useCallback(
    () => hasReadyRemoteSession(hostId),
    [hostId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Reactive view of whether the pool behind `hostId` announced a drain. */
function usePoolRestartExpected(hostId: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => poolSessionPresence.subscribe(onStoreChange),
    [],
  );
  const getSnapshot = useCallback(
    () =>
      hostId === POOL_HOST_ID && poolSessionPresence.isRestartExpected(hostId),
    [hostId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
