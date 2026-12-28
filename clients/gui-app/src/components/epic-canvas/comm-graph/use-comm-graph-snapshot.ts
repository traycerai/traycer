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
  useCallback,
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
  type CommGraphHostState,
  type CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphRelayReconciliation } from "@/lib/comm-graph/comm-graph-cloud-relay";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import {
  EMPTY_PUBLISHED_CLOUD_GRAPH,
  normalizeCloudEvent,
  type CommGraphCloudPorts,
  type CommGraphCloudSubscriptionManager,
  type CommGraphCloudWindow,
  type PublishedGraph,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type {
  CommGraphDetailsSource,
  CommGraphPairPageReader,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import {
  mergeCommGraphPairPages,
  readTeamPairPage,
} from "@/lib/comm-graph/comm-graph-pair-history";
import type { StretchRow } from "@/lib/comm-graph/held-stretch";
import { readCommGraphEventDetails } from "@/lib/comm-graph/comm-graph-event-details";
import { readCommGraphPairPage } from "@/lib/comm-graph/comm-graph-pair-page";
import { readStretchPage } from "@/lib/comm-graph/held-stretch-page";
import {
  heldRangeFromMemory,
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  commGraphFeedsOf,
  isPersonCommGraphFeed,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  acquireCommGraphCloudSubscription,
  getCommGraphCloudSubscriptionManager,
  releaseCommGraphCloudSubscription,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  useCommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  getCommGraphCloudPageReaderOverride,
  getCommGraphCloudSubscriptionOpenerOverride,
} from "@/lib/comm-graph/comm-graph-opener-override";
import {
  dialableHostEndpointFor,
  hostTransportKeyFor,
} from "@/lib/host/transport-key";
import {
  hostUnavailability,
  isRemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useHostDiscoveryFailed } from "@/hooks/host/use-host-discovery-concluded";
import { useListedHosts } from "@/hooks/host/use-listed-hosts";
import { useRemoteSessionsPollReadiness } from "@/hooks/host/use-remote-sessions-poll-readiness";
import {
  readCommGraphTimelineEpicState,
  reconcileCommGraphCloudAuthorityCursor,
  returnCommGraphToLive,
  useCommGraphCursor,
  useCommGraphHasPendingSteps,
} from "@/stores/epics/comm-graph-timeline-store";
import {
  commGraphRowsAround,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import { environmentArmGraphRows } from "@/lib/comm-graph/compose-comm-graph-events";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";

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

/** Who can relay a task's cloud graph feed. */
export interface CommGraphRelays {
  /** In the order they are asked, each with the feed it reads. */
  readonly relays: CommGraphRelayReconciliation;
  /**
   * The first list of computers is still on its way. Only the pool is asked
   * until it is in, as nobody can say whose messages any other computer would
   * bring. Once a read of the list has failed that still holds, but there is
   * nothing to wait for any more, and this is `false`.
   */
  readonly awaitsList: boolean;
  /**
   * Nobody is known to be there to dial. The task's own hosts then stand in, if
   * it has any that are listed.
   */
  readonly noneDialable: boolean;
}

/**
 * The hosts that can relay the task's cloud graph feed, in the order the feed
 * tries them: the task session's host first, then every other dialable host,
 * the pool ahead of all when the session is the pool's.
 *
 * They do not all serve the same history: which feed each one reads is
 * `commGraphFeedsOf`'s to say.
 */
export function useCommGraphRelays(
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphRelays {
  const directory = useListedHosts();
  const listFailed = useHostDiscoveryFailed();
  const feeds = useMemo(() => commGraphFeedsOf(directory), [directory]);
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
    () => (directory ?? []).map((entry) => entry.hostId),
    [directory],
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
  const dialableHostIds = useMemo(
    () => dialableHostIdsOf(directory, hasReadySessionFor),
    [directory, hasReadySessionFor],
  );
  const relayHostIds = useMemo(() => {
    const computerHostIds = computerRelayHostIds(
      dialableHostIds,
      hostIds,
      tabHostId,
    ).filter((hostId) => feeds.has(hostId));
    return tabHostId === POOL_HOST_ID
      ? [POOL_HOST_ID, ...computerHostIds]
      : computerHostIds;
  }, [dialableHostIds, feeds, hostIds, tabHostId]);
  // The ID set does not change when a host publishes its endpoint late or
  // upgrades in place. Keep that transport identity separately so a retained
  // cloud manager can retry a prior dial/compatibility failure for the same
  // host ID, without reopening on an equivalent directory re-emit.
  const readinessKeys = useMemo(() => {
    const entriesByHostId = new Map(
      directory?.map((entry) => [entry.hostId, entry]),
    );
    return new Map(
      relayHostIds.map((hostId) => {
        const entry = entriesByHostId.get(hostId);
        // The pool, which is no row.
        if (entry === undefined) return [hostId, ""] as const;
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
  const relays = useMemo(
    () => ({ hostIds: relayHostIds, readinessKeys, feeds }),
    [feeds, readinessKeys, relayHostIds],
  );
  return {
    relays,
    awaitsList: directory === null && !listFailed,
    // The cloud needs no row to be there.
    noneDialable: dialableHostIds.length === 0 && tabHostId !== POOL_HOST_ID,
  };
}

/**
 * Who relays the shared graph, of all that could. In a build with a pool its
 * arms bring every team's messages (`useEnvironmentArmGraphEvents`), so the
 * relay reads the person's feed alone: through the person's own computers, and
 * the pool behind them where it does not lead. A team's computer would bring
 * another feed, in which the cursor of this one means nothing.
 */
export function sharedGraphRelays(
  relays: CommGraphRelayReconciliation,
  awaitsList: boolean,
): CommGraphRelayReconciliation {
  if (readProcessHostRpcTierPlan().pool === null) return relays;
  const hostIds = relays.hostIds.filter((hostId) =>
    isPersonCommGraphFeed(relays.feeds.get(hostId) ?? ""),
  );
  return {
    ...relays,
    // Where the pool leads, its second place counts for nothing.
    hostIds: awaitsList ? hostIds : [...hostIds, POOL_HOST_ID],
  };
}

/**
 * The newest of `arrivals`, each the last of one feed, by when it got here. When
 * it was sent does not say: a message can be brought after a later one of
 * another feed. One that goes with its feed leaves none, as an older one of
 * another feed would read as having just happened.
 */
function useNewestArrival(
  arrivals: ReadonlyArray<CommGraphEvent | null>,
): CommGraphEvent | null {
  const [known, setKnown] = useState(() => ({
    arrivals,
    newest: arrivals.find((arrival) => arrival !== null) ?? null,
  }));
  if (
    known.arrivals.length === arrivals.length &&
    known.arrivals.every((arrival, index) => arrival === arrivals[index])
  ) {
    return known.newest;
  }
  const newest =
    arrivals.find(
      (arrival) => arrival !== null && !known.arrivals.includes(arrival),
    ) ?? (arrivals.includes(known.newest) ? known.newest : null);
  setKnown({ arrivals, newest });
  return newest;
}

export interface CommGraphArmWindow {
  readonly key: string;
  readonly range: HeldRange;
  readonly source: object;
}

export interface CommGraphComposition {
  readonly window: CommGraphCloudWindow | null;
  readonly arms: ReadonlyArray<CommGraphArmWindow>;
  readonly feedScope: object | null;
  readonly deletedBelow: number;
  readonly pendingEdges: PublishedGraph["pendingEdges"];
  readonly onlyArms: boolean;
  readonly isMissingArms: boolean;
  readonly asked: CommGraphTimeCursor | null;
  readonly lastArrival: CommGraphEvent | null;
  readonly hosts: ReadonlyArray<CommGraphHostState>;
  readonly state: CommGraphHeldState;
  readonly retry: () => void;
  readonly readDetails: CommGraphDetailsSource | null;
  readonly readPairPage: CommGraphPairPageReader | null;
  /** Another object once nothing counts that a panel read of either feed. */
  readonly pairScope: object | null;
}

/** Claims the task's shared stretch. Environment arms retain their own history. */
export function useCommGraphComposition(
  epicId: string,
  hostIds: ReadonlyArray<string>,
  tabHostId: string | null,
): CommGraphComposition {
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
  const binding = useHostBinding();
  const session = useMaybeOpenEpicHandle();
  const pageOverride = getCommGraphCloudPageReaderOverride();
  const ports = useMemo(
    (): CommGraphCloudPorts => ({
      open: cloudOpener,
      read:
        pageOverride ??
        ((hostId, request, signal) => {
          const client = resolveNamedHostClient(binding, hostId);
          if (client === null)
            return Promise.reject(new Error("No graph relay client"));
          return readStretchPage(client, epicId, request, signal);
        }),
      isKnownChat: (id) =>
        session !== null &&
        Object.hasOwn(session.store.getState().chats.byId, id),
    }),
    [binding, cloudOpener, epicId, pageOverride, session],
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
  const cloudTask = useCommGraphCloudTask(epicId);
  const cloudManager = useMemo(
    () => getCommGraphCloudSubscriptionManager(cloudTask),
    [cloudTask],
  );

  const { relays: everyRelay, awaitsList } = useCommGraphRelays(
    hostIds,
    tabHostId,
  );
  const relays = useMemo(
    () => sharedGraphRelays(everyRelay, awaitsList),
    [awaitsList, everyRelay],
  );

  // Read through a ref so acquiring does not re-run (and re-claim) every time
  // the host set changes - the claim only needs the set that is current at the
  // moment it attaches.
  const relayHostIdsRef = useRef(relays.hostIds);
  useEffect(() => {
    relayHostIdsRef.current = relays.hostIds;
  }, [relays]);

  // ONE effect for every part of a directory update, and BEFORE the claim
  // below, so a manager never opens against half-installed state. The parts
  // are recomputed by the same render and describe the same directory; pushing
  // them through separate setters let each one dial on another part's stale
  // value.
  useEffect(() => {
    cloudManager.reconcileRelays(relays);
  }, [cloudManager, relays]);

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
    observeCommGraphCloudSubscription(cloudTask, cloudClaim);
    return () => {
      releaseCommGraphCloudObserver(cloudTask, cloudClaim);
    };
  }, [cloudClaim, cloudManager, cloudTask]);

  useEffect(() => {
    if (!cloudAuthorized) return;
    acquireCommGraphCloudSubscription(
      cloudTask,
      cloudClaim,
      ports,
      relayHostIdsRef.current,
    );
    const stopWatching = session?.store.subscribe((state, previous) => {
      const current = state.chats.byId;
      const prior = previous.chats.byId;
      if (current === prior) return;
      cloudManager.refreshKnownChats(
        (chatId) =>
          Object.hasOwn(current, chatId) !== Object.hasOwn(prior, chatId),
      );
    });
    return () => {
      stopWatching?.();
      releaseCommGraphCloudSubscription(cloudTask, cloudClaim);
    };
  }, [cloudAuthorized, cloudClaim, cloudManager, ports, cloudTask, session]);

  useEffect(() => {
    cloudManager.setOriginHostIds(hostIds);
  }, [cloudManager, hostIds]);

  const cloud = useSyncExternalStore(
    (listener) => cloudManager.subscribe(listener),
    () => cloudManager.getPublishedGraph(),
    () => EMPTY_PUBLISHED_CLOUD_GRAPH,
  );
  const { snapshot: cloudSnapshot, window } = cloud;
  const arm = useEnvironmentArmGraphEvents(epicId);

  const lastArrival = useNewestArrival([
    cloudSnapshot.lastArrival,
    ...arm.arrivals,
  ]);
  const asked = useCommGraphCursor(epicId);
  const indexedArms = useMemo(
    () =>
      arm.histories.map(({ key, events }) => ({
        key,
        rows: environmentArmGraphRows(events),
      })),
    [arm.histories],
  );
  const arms = useMemo(
    () =>
      indexedArms.map(({ key, rows }) => ({
        key,
        source: rows,
        range: heldRangeFromMemory(rows, asked),
      })),
    [asked, indexedArms],
  );
  const teamRows = useRef<ReadonlyArray<ReadonlyArray<StretchRow>>>([]);
  useEffect(() => {
    teamRows.current = indexedArms.map(({ rows }) => rows);
  }, [indexedArms]);
  const armMembership = JSON.stringify(indexedArms.map(({ key }) => key));
  const pairScope = useMemo(
    () => ({
      person: cloud.readScope,
      armMembership,
    }),
    [armMembership, cloud.readScope],
  );
  const settled = asked === cloud.asked && cloud.settled;
  const pendingSteps = useCommGraphHasPendingSteps(epicId);
  const replayed = cloudAuthorized && cloudSnapshot.initialHistoryCaughtUp;
  const armsSettled = arm.historySettled && !arm.pending;
  const beforeFirst = isBeforeFirstGraphRow(window, asked, arms);
  useResolveGraphPlace({
    arms,
    armsSettled,
    asked,
    beforeFirst,
    cloudEvents: cloudSnapshot.events,
    epicId,
    pendingSteps,
    replayed,
    settled,
  });

  const unavailable =
    !cloudAuthorized || (!awaitsList && relays.hostIds.length === 0);
  const { onlyArms, state } = composedHistoryState({
    cloud,
    unavailable,
    hasArmRows: arms.some(({ range }) => range.rows.length > 0),
    armHistoryRead: arm.historyRead,
    armHistorySettled: armsSettled,
    armListFailed: arm.failed,
    beforeFirst,
    replayed,
    settled,
  });
  const retry = useCallback(() => cloudManager.retry(), [cloudManager]);
  const { readDetails, readPairPage } = useGraphPanelReaders({
    binding,
    cloudAuthorized,
    cloudManager,
    epicId,
    relayHostId: cloud.relayHostId,
    scope: cloud.readScope,
    onlyArms,
    teamRows,
  });
  return {
    window,
    arms,
    feedScope: cloud.feedScope,
    deletedBelow: cloud.deletedBelow,
    pendingEdges: cloud.pendingEdges,
    onlyArms,
    isMissingArms: arm.failed,
    asked,
    lastArrival,
    hosts: cloudSnapshot.hosts,
    state,
    retry,
    readDetails,
    readPairPage,
    pairScope: cloudAuthorized && cloud.readScope !== null ? pairScope : null,
  };
}

function isBeforeFirstGraphRow(
  window: CommGraphCloudWindow | null,
  asked: CommGraphTimeCursor | null,
  arms: ReadonlyArray<CommGraphArmWindow>,
): boolean {
  return (
    asked !== null &&
    asked !== COMM_GRAPH_FIRST_POSITION &&
    window?.asked === asked &&
    window.stretch.older.kind === "end" &&
    commGraphRowsAround(window.stretch.rows, asked).after === 0 &&
    arms.every(
      ({ range }) =>
        range.older.kind === "end" &&
        commGraphRowsAround(range.rows, asked).after === 0,
    )
  );
}

function useResolveGraphPlace(input: {
  readonly arms: ReadonlyArray<CommGraphArmWindow>;
  readonly armsSettled: boolean;
  readonly asked: CommGraphTimeCursor | null;
  readonly beforeFirst: boolean;
  readonly cloudEvents: ReadonlyArray<CommGraphEvent>;
  readonly epicId: string;
  readonly pendingSteps: boolean;
  readonly replayed: boolean;
  readonly settled: boolean;
}): void {
  const {
    arms,
    armsSettled,
    asked,
    beforeFirst,
    cloudEvents,
    epicId,
    pendingSteps,
    replayed,
    settled,
  } = input;
  useEffect(() => {
    if (!settled || !replayed || asked === COMM_GRAPH_FIRST_POSITION) return;
    if (asked !== null && asked.eventId === undefined) {
      // A place saved by an older version can belong to the person or an arm.
      reconcileCommGraphCloudAuthorityCursor(epicId, cloudEvents, false);
      if (readCommGraphTimelineEpicState(epicId).cursor === asked) {
        reconcileCommGraphCloudAuthorityCursor(
          epicId,
          mergeHeldRanges(arms.map(({ range }) => range)).rows,
          armsSettled && !pendingSteps,
        );
      }
    }
    if (
      beforeFirst &&
      armsSettled &&
      !pendingSteps &&
      readCommGraphTimelineEpicState(epicId).cursor === asked
    ) {
      returnCommGraphToLive(epicId);
    }
  }, [
    arms,
    armsSettled,
    asked,
    beforeFirst,
    cloudEvents,
    epicId,
    pendingSteps,
    replayed,
    settled,
  ]);
}

function useGraphPanelReaders(input: {
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly cloudAuthorized: boolean;
  readonly cloudManager: CommGraphCloudSubscriptionManager;
  readonly epicId: string;
  readonly relayHostId: string | null;
  readonly scope: object | null;
  readonly onlyArms: boolean;
  readonly teamRows: {
    readonly current: ReadonlyArray<ReadonlyArray<StretchRow>>;
  };
}): Pick<CommGraphComposition, "readDetails" | "readPairPage"> {
  const {
    binding,
    cloudAuthorized,
    cloudManager,
    epicId,
    relayHostId,
    scope,
    onlyArms,
    teamRows,
  } = input;
  return useMemo<
    Pick<CommGraphComposition, "readDetails" | "readPairPage">
  >(() => {
    if (!cloudAuthorized || scope === null)
      return { readDetails: null, readPairPage: null };
    const client =
      relayHostId !== null && binding !== null
        ? resolveNamedHostClient(binding, relayHostId)
        : null;
    const checkScope = (): void => {
      if (cloudManager.isDisposed() || cloudManager.getReadScope() !== scope) {
        throw new Error("The graph feed changed");
      }
    };
    const readDetails: CommGraphDetailsSource = {
      scope,
      read:
        client === null
          ? null
          : async (ids, signal) => {
              checkScope();
              const details = await readCommGraphEventDetails(
                client,
                epicId,
                ids,
                signal,
              );
              checkScope();
              return details;
            },
    };
    const readPairPage: CommGraphPairPageReader | null =
      client === null && !onlyArms
        ? null
        : async (sides, before, signal) => {
            checkScope();
            if (onlyArms || client === null)
              return readTeamPairPage(teamRows.current, sides, before);
            const answer = await readCommGraphPairPage({
              client,
              epicId,
              sides,
              before,
              signal,
            });
            checkScope();
            if (answer.result === "unavailable") throw new Error(answer.reason);
            const person = {
              rows: answer.events.map((event) => ({
                ...normalizeCloudEvent(event),
                eventId: event.eventId,
              })),
              next: answer.next,
            };
            return mergeCommGraphPairPages(
              person,
              readTeamPairPage(teamRows.current, sides, before),
            );
          };
    return { readDetails, readPairPage };
  }, [
    binding,
    cloudAuthorized,
    cloudManager,
    epicId,
    onlyArms,
    relayHostId,
    scope,
    teamRows,
  ]);
}

/**
 * The events the task's shared feed already holds, for a reader that cannot
 * read for itself. It opens nothing.
 */
export function useHeldCommGraphEvents(
  epicId: string,
): ReadonlyArray<CommGraphEvent> {
  const cloudTask = useCommGraphCloudTask(epicId);
  const [observer] = useState<object>(() => ({}));
  useEffect(() => {
    observeCommGraphCloudSubscription(cloudTask, observer);
    return () => {
      releaseCommGraphCloudObserver(cloudTask, observer);
    };
  }, [cloudTask, observer]);
  return useSyncExternalStore(
    useCallback(
      (listener) =>
        getCommGraphCloudSubscriptionManager(cloudTask).subscribe(listener),
      [cloudTask],
    ),
    () => getCommGraphCloudSubscriptionManager(cloudTask).getSnapshot().events,
    () => EMPTY_COMM_GRAPH_SNAPSHOT.events,
  );
}

function composedHistoryState(input: {
  readonly cloud: PublishedGraph;
  readonly unavailable: boolean;
  readonly hasArmRows: boolean;
  readonly armHistoryRead: boolean;
  readonly armHistorySettled: boolean;
  readonly armListFailed: boolean;
  readonly beforeFirst: boolean;
  readonly replayed: boolean;
  readonly settled: boolean;
}): { onlyArms: boolean; state: CommGraphHeldState } {
  const { cloud, unavailable } = input;
  const onlyArms =
    !cloud.supplied &&
    input.armHistoryRead &&
    input.armHistorySettled &&
    input.hasArmRows &&
    (cloud.exhausted || unavailable);
  const armsPermitPlayback =
    input.armListFailed ||
    (input.armHistorySettled && (!input.beforeFirst || input.replayed));
  return {
    onlyArms,
    state: heldState({
      settled: (input.settled && armsPermitPlayback) || onlyArms,
      unavailable,
      exhausted: cloud.exhausted,
      unsupported: cloud.unsupported,
      away: UNDELIVERABLE_STATUSES.has(cloud.relayStatus),
    }),
  };
}

function heldState(input: {
  readonly settled: boolean;
  readonly unavailable: boolean;
  readonly exhausted: boolean;
  readonly unsupported: boolean;
  readonly away: boolean;
}): CommGraphHeldState {
  if (input.settled) return "ready";
  if (input.unavailable) return "unavailable";
  if (input.exhausted) return input.unsupported ? "unsupported" : "failed";
  return input.away ? "unavailable" : "loading";
}

function dialableHostIdsOf(
  directory: CommGraphDirectory,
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
