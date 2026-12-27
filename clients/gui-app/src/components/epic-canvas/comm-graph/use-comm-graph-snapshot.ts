/**
 * Shared cloud history for the Communication panel and graph/office tiles.
 *
 * A registry claim owns one relay for the epic, regardless of how many
 * surfaces read it. Relay availability governs transport health, never history
 * authority: pending, unsupported, disconnected, and unverified sessions all
 * keep the cloud snapshot. Local-only history requires a future explicit mode.
 *
 * Each claim supplies its mounted surface's opener so retained managers never
 * redial through an unmounted component's stale transport dependencies.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { admittedHostKeyIdentity } from "@traycer-clients/shared/host-client/host-key-pin";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  EMPTY_COMM_GRAPH_SNAPSHOT,
  type CommGraphEvent,
  type CommGraphHostStatus,
  type CommGraphSnapshot,
} from "@/lib/comm-graph/comm-graph-events";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import type { CommGraphSettled } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphFeedOf } from "@/lib/comm-graph/comm-graph-feed";
import {
  acquireCommGraphCloudSubscription,
  commGraphCloudFeedWatch,
  getCommGraphCloudSubscriptionManager,
  releaseCommGraphCloudSubscription,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { getCommGraphCloudSubscriptionOpenerOverride } from "@/lib/comm-graph/comm-graph-opener-override";
import {
  dialableHostEndpointFor,
  hostTransportKeyFor,
} from "@/lib/host/transport-key";
import {
  hostUnavailability,
  isRemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import {
  readCommGraphTimelineEpicState,
  reconcileCommGraphCloudAuthorityCursor,
  returnCommGraphToLive,
  useCommGraphCursor,
} from "@/stores/epics/comm-graph-timeline-store";
import { commGraphCursorIndex } from "@/lib/comm-graph/comm-graph-transport";
import { withEnvironmentArmGraphEvents } from "@/lib/comm-graph/compose-comm-graph-events";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";

/** With the two facts of {@link useCommGraphComposition}. */
export interface CommGraphTaskSnapshot extends CommGraphSnapshot {
  readonly isWhole: boolean;
  readonly isComplete: boolean;
}

export function useCommGraphSnapshot(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphTaskSnapshot {
  const { isComplete, isWhole, snapshot } = useCommGraphComposition(
    epicId,
    hostIds,
    tabHostId,
  );
  return useMemo(
    () => ({ ...snapshot, isComplete, isWhole }),
    [isComplete, isWhole, snapshot],
  );
}

/**
 * Where the task's history stands for a reader that must not draw from part
 * of it: `unavailable` while the viewer feed cannot deliver (no cloud
 * verdict, no host to relay it, or its relay down), whatever it already
 * holds; otherwise `complete` once the viewer feed's initial history and each
 * team environment arm's are in, `loading` before.
 */
export type CommGraphHistoryState = "loading" | "complete" | "unavailable";

/** Relay statuses under which the feed delivers nothing until it recovers. */
export const UNDELIVERABLE_STATUSES: ReadonlySet<CommGraphHostStatus> = new Set(
  ["reconnecting", "unreachable", "failed", "unsupported"],
);

/**
 * The hosts that can relay the task's cloud graph feed, in the order the feed
 * tries them: the task session's host first, then every other dialable host,
 * the pool ahead of all when the session is the pool's.
 *
 * They do not all serve the same history: which feed each one reads is
 * `commGraphFeedOf`'s to say.
 */
export function useCommGraphRelayHostIds(
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): {
  readonly relayHostIds: ReadonlyArray<string>;
  /** The directory's rows, `undefined` while it is still loading. */
  readonly directory: readonly HostDirectoryEntry[] | undefined;
  /**
   * What each relay is dialed by. A relay that failed is worth asking again
   * once its key has changed.
   */
  readonly relayReadinessKeys: ReadonlyMap<string, string>;
  /**
   * Nobody is known to be there to dial: the directory is still loading, or
   * lists none. The task's own hosts then stand in, if it has any.
   */
  readonly noneDialable: boolean;
} {
  const hostDirectory = useHostDirectoryList();
  // Any signed-in host may relay the cloud feed. Origin hosts can all be
  // offline (or absent for legacy agents), but the cloud view remains
  // available through another host in the user's directory. Relay choice
  // never becomes row identity.
  // Relay dialability depends on the pull-only session cache, so the
  // directory query alone cannot see a session dying or appearing under an
  // `offline` entry. This subscription re-renders on a readiness
  // flip, which recomputes the two memos below and reconciles the new relay
  // set and readiness keys into the cloud manager as one update.
  const directoryHostIdsForReadiness = useMemo(
    () => (hostDirectory.data ?? []).map((entry) => entry.hostId),
    [hostDirectory.data],
  );
  const hasReadySessionFor = useRemoteSessionsPollReadiness(
    directoryHostIdsForReadiness,
  );
  // The TAB's host relays the feed, then everyone else in ID order as failover.
  //
  // The choice decides which link the epic's whole cloud feed rides - and the
  // epic tab is already riding one. Sorting by ID alone handed the feed to whichever host ID sorted first,
  // which on an account with several hosts is an unrelated machine. Preferring
  // the LOCAL host was rejected for the same reason in reverse: on mobile there
  // is no local host at all, and the feed has to work through the remote host
  // the tab was opened on like any other.
  //
  // `tabHostId` is the Epic SESSION's host (`useEpicSessionHostId`), not the
  // tile's own `hostId` - this tile is the one kind with no host binding, and
  // its ref carries an inert placeholder. `null` (no session host yet), or a
  // tab host the directory cannot dial, leaves the plain ID order below; a tab
  // host that arrives later just reorders, and a reorder never closes a healthy
  // incumbent (`reconcileRelays`).
  //
  // Traycer cloud is never a directory row: the directory resolves it by id
  // and lists hosts only. So a task the cloud serves leads with it here,
  // ahead of whatever computers can also relay.
  const directory = hostDirectory.data;
  const dialableHostIds = useMemo(
    () => dialableHostIdsOf(directory, hasReadySessionFor),
    [directory, hasReadySessionFor],
  );
  const relayHostIds = useMemo(() => {
    const computerHostIds = computerRelayHostIds(
      dialableHostIds,
      hostIds,
      tabHostId,
    );
    return tabHostId === POOL_HOST_ID
      ? [POOL_HOST_ID, ...computerHostIds]
      : computerHostIds;
  }, [dialableHostIds, hostIds, tabHostId]);
  // The cloud needs no row to be there.
  const noneDialable =
    directory === undefined ||
    (dialableHostIds.length === 0 && tabHostId !== POOL_HOST_ID);
  // The ID set does not change when a host publishes its endpoint late or
  // upgrades in place. Keep that transport identity separately so a retained
  // cloud manager can retry a prior dial/compatibility failure for the same
  // host ID, without reopening on an equivalent directory re-emit.
  const relayReadinessKeys = useMemo(() => {
    const entriesByHostId = new Map(
      directory?.map((entry) => [entry.hostId, entry]),
    );
    return new Map(
      relayHostIds.map((hostId) => {
        const entry = entriesByHostId.get(hostId);
        if (entry === undefined) {
          return [hostId, "directory-pending"] as const;
        }
        return [
          hostId,
          [
            hostTransportKeyFor(entry, hasReadySessionFor(hostId)) ??
              [
                entry.hostId,
                // Derivation, not the coarse bit. This arm runs only when the
                // transport refuses the entry, so the coarse bit is constant
                // here and carries no information; the REASON does. A relay
                // that goes `indeterminate` → confirmed `offline` must clear
                // the dial/compatibility verdict it retained under the other
                // reason, and comparing the coarse bit would not notice.
                hostUnavailability(entry) ?? "",
                entry.version ?? "",
                entry.websocketUrl ?? "",
              ].join("\u0000"),
            // A remote host can be re-enrolled without changing its ID,
            // endpoint, or version. That rotates its Noise key and must clear
            // this relay's retained verdict without redialing other relays.
            isRemoteHostDirectoryEntry(entry)
              ? admittedHostKeyIdentity(
                  entry.hostId,
                  entry.publicKey,
                  entry.pqPublicKey,
                )
              : "",
          ].join("\u0000"),
        ] as const;
      }),
    );
  }, [directory, hasReadySessionFor, relayHostIds]);
  return { relayHostIds, relayReadinessKeys, directory, noneDialable };
}

/**
 * The task's graph as `useCommGraphSnapshot` reads it, and where its history
 * stands (`CommGraphHistoryState`). The graph's own readiness is the viewer
 * feed's alone, so an arm that never answers cannot hold it.
 */
export function useCommGraphComposition(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): {
  readonly snapshot: CommGraphSnapshot;
  readonly history: CommGraphHistoryState;
  /**
   * The snapshot's events run to the end of the history, as it was last read:
   * also while nobody can bring what has come since.
   */
  readonly isWhole: boolean;
  /** No event is on its way that is not here yet. */
  readonly isComplete: boolean;
  /**
   * By feed (`commGraphFeedOf`), the ingest version up to which every row is in
   * the snapshot or has been deleted. A feed that is not in it says nothing of
   * its rows.
   */
  readonly settled: ReadonlyMap<string, number>;
} {
  // Stable for this component's lifetime, and reads every host dependency live
  // on each dial - but only while this component is mounted to keep refreshing
  // them, which is why the claim below hands it back on unmount.
  const openTransport = useDurableStreamTransportFactory();

  const cloudOpenerOverride = getCommGraphCloudSubscriptionOpenerOverride();
  const cloudOpener = useMemo(
    () =>
      cloudOpenerOverride ??
      createCommGraphCloudSubscriptionOpener(openTransport),
    [cloudOpenerOverride, openTransport],
  );

  // This surface's claim identity, stable for its lifetime. An object rather
  // than the opener itself: a test override hands every surface the SAME opener
  // function, and two surfaces must still count as two claims. Held in state
  // rather than a ref because the effect below closes over it, and a ref may
  // not be read during render.
  const [cloudClaim] = useState<object>(() => ({}));

  // Resolving the manager is claim-free and idempotent, so it is safe here:
  // `useSyncExternalStore` needs it during render, and a StrictMode double
  // render must not double-claim.
  const cloudManager = useMemo(
    () => getCommGraphCloudSubscriptionManager(epicId),
    [epicId],
  );

  const { relayHostIds, relayReadinessKeys, directory } =
    useCommGraphRelayHostIds(hostIds, tabHostId);

  // Read through a ref so acquiring does not re-run (and re-claim) every time
  // the host set changes - the claim only needs the set that is current at the
  // moment it attaches.
  const relayHostIdsRef = useRef(relayHostIds);
  useEffect(() => {
    relayHostIdsRef.current = relayHostIds;
  }, [relayHostIds]);

  // ONE effect for both halves of a directory update, and BEFORE the claim
  // below, so a manager never opens against half-installed state. The two
  // memos are recomputed by the same render and describe the same directory;
  // pushing them through separate setters let each one dial on the other
  // half's stale value.
  useEffect(() => {
    cloudManager.reconcileRelays({
      hostIds: relayHostIds,
      readinessKeys: relayReadinessKeys,
    });
  }, [cloudManager, relayHostIds, relayReadinessKeys]);

  // `host.communicationGraph.subscribe` is a Traycer Cloud-sourced feed, read
  // through whichever host relays it on a bearer the cloud must still vouch
  // for - and the host connection carries no renderer verdict of its own. So
  // the cloud claim is held only while the session holds a cloud verdict,
  // read reactively: a demotion while the tile stays mounted releases the
  // claim (the manager detaches, closing the relay stream, and retains its
  // rows for a later re-attach), and re-verification claims it again. The
  // retained cloud rows remain the view's history while authorization recovers.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );

  // A mounted surface still owns its retained snapshot while authorization
  // is unavailable. Observer ownership also releases an entry that was never
  // authorized to open a transport at all.
  useEffect(() => {
    observeCommGraphCloudSubscription(epicId, cloudClaim);
    return () => {
      releaseCommGraphCloudObserver(epicId, cloudClaim);
    };
  }, [cloudClaim, cloudManager, epicId]);

  useEffect(() => {
    if (!cloudAuthorized) return;
    acquireCommGraphCloudSubscription(
      epicId,
      cloudClaim,
      cloudOpener,
      relayHostIdsRef.current,
    );
    return () => {
      releaseCommGraphCloudSubscription(epicId, cloudClaim);
    };
  }, [cloudAuthorized, cloudClaim, cloudManager, cloudOpener, epicId]);

  useEffect(() => {
    cloudManager.setOriginHostIds(hostIds);
  }, [cloudManager, hostIds]);

  const cloudSnapshot = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getSnapshot(),
    () => EMPTY_COMM_GRAPH_SNAPSHOT,
  );
  const relayStatus = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getPublishedRelayStatus(),
    (): CommGraphHostStatus => "connecting",
  );
  const cloudSettled = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getSettled(),
    () => NOTHING_SETTLED,
  );
  const historyRead = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.isHistoryRead(),
    () => false,
  );

  // The task's team environments' events, which only the pool serves to a
  // member (`COMM_GRAPH_COMPOSED_VIEW`).
  const arm = useEnvironmentArmGraphEvents(epicId);
  const snapshot = useMemo(
    () => withEnvironmentArmGraphEvents(cloudSnapshot, arm.events),
    [arm.events, cloudSnapshot],
  );
  const caughtUp = snapshot.initialHistoryCaughtUp && arm.historySettled;
  const isComplete = caughtUp && !arm.pending;
  const isWhole = historyRead && arm.historySettled && !arm.pending;
  useEffect(() => {
    // Old persisted local cursors may still exist after upgrading. Reconcile
    // them only after the cloud relay has accounted for its initial history;
    // never reinterpret a local row id as a cloud cursor. Its row can also be
    // an environment's, whose history may still be loading.
    if (!cloudAuthorized || !snapshot.initialHistoryCaughtUp) return;
    reconcileCommGraphCloudAuthorityCursor(epicId, snapshot.events, isComplete);
  }, [
    cloudAuthorized,
    epicId,
    isComplete,
    snapshot.events,
    snapshot.initialHistoryCaughtUp,
  ]);
  const cursor = useCommGraphCursor(epicId);
  // Its row is gone and so is every one before it. Until the whole history is
  // in, one may still come.
  const lost =
    isComplete &&
    cursor !== null &&
    commGraphCursorIndex(snapshot.events, cursor) < 0;
  useEffect(() => {
    if (!lost) return;
    // The cloud's history may just have given it the place of its cloud row.
    if (readCommGraphTimelineEpicState(epicId).cursor !== cursor) return;
    returnCommGraphToLive(epicId);
  }, [cursor, epicId, lost]);
  // A directory still loading has not yet said which hosts can relay.
  const noRelay = directory !== undefined && relayHostIds.length === 0;
  const history = commGraphHistoryState(
    caughtUp,
    !cloudAuthorized || noRelay || UNDELIVERABLE_STATUSES.has(relayStatus),
  );
  const settled = useMemo(
    () => settledByFeed(cloudSettled, directory),
    [cloudSettled, directory],
  );
  return useMemo(
    () => ({ snapshot, history, isComplete, isWhole, settled }),
    [history, isComplete, isWhole, settled, snapshot],
  );
}

const NOTHING_SETTLED: CommGraphSettled = { version: 0, hostIds: new Set() };

/**
 * The feed the shared one has settled, and how far. It keeps one cursor whoever
 * relays it, so its version counts in a feed only while every host that moved
 * it is known to read that one.
 */
function settledByFeed(
  { version, hostIds }: CommGraphSettled,
  directory: ReadonlyArray<HostDirectoryEntry> | undefined,
): ReadonlyMap<string, number> {
  const feeds = new Set(
    Array.from(hostIds, (hostId) => commGraphFeedOf(hostId, directory)),
  );
  const [feed] = feeds;
  return feeds.size === 1 && feed !== null
    ? new Map([[feed, version]])
    : new Map();
}

/**
 * The rows the task's shared feed already holds, for a reader that cannot read
 * for itself: it opens nothing (`commGraphCloudFeedWatch`).
 */
export function useHeldCommGraphEvents(
  epicId: string,
): ReadonlyArray<CommGraphEvent> {
  const watch = useMemo(() => commGraphCloudFeedWatch(epicId), [epicId]);
  return useSyncExternalStore(
    watch.subscribe,
    watch.getSnapshot,
    () => EMPTY_COMM_GRAPH_SNAPSHOT,
  ).events;
}

/**
 * A feed that cannot deliver says so even over history it already holds: its
 * rows stay, but nothing new reaches them until it recovers.
 */
function commGraphHistoryState(
  caughtUp: boolean,
  undeliverable: boolean,
): CommGraphHistoryState {
  if (undeliverable) return "unavailable";
  return caughtUp ? "complete" : "loading";
}

function dialableHostIdsOf(
  directory: readonly HostDirectoryEntry[] | undefined,
  hasReadySessionFor: (hostId: string) => boolean,
): string[] {
  return (directory ?? [])
    .filter(
      (entry) =>
        dialableHostEndpointFor(entry, hasReadySessionFor(entry.hostId)) !==
        null,
    )
    .map((entry) => entry.hostId);
}

/**
 * The computers that can relay the feed: every dialable directory host, the
 * task session's host first; the task's own hosts in ID order while the
 * directory has none to dial.
 */
function computerRelayHostIds(
  dialableHostIds: ReadonlyArray<string>,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): string[] {
  if (dialableHostIds.length === 0) {
    return Array.from(new Set(hostIds)).sort();
  }
  const orderedHostIds = Array.from(new Set(dialableHostIds)).sort();
  if (tabHostId === null || !orderedHostIds.includes(tabHostId)) {
    return orderedHostIds;
  }
  return [
    tabHostId,
    ...orderedHostIds.filter((hostId) => hostId !== tabHostId),
  ];
}
