import { useMemo } from "react";
import { outdatedTimeout } from "y-protocols/awareness";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { AgentActivityStreamClient } from "@traycer-clients/shared/host-transport/agent-activity-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  AgentActivityByEpic,
  AgentActivityCloudSyncStatus,
  AgentActivityPlaneSelector,
  AgentActivityServedBy,
} from "@traycer/protocol/host/agent/activity";
import {
  EMPTY_AGENT_ACTIVITY_BY_EPIC,
  EMPTY_EPIC_AGENT_ACTIVITY,
  mergeEpicAgentActivity,
  reconcileAgentActivityByEpic,
  type AgentActivityCoverage,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import {
  isReopenableHostStreamClose,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/**
 * One host's agent-activity view.
 *
 * ## Why the store gained a host dimension (`s5-parity-gaps` gap 1)
 *
 * There used to be ONE flat `byEpic` map, fed by ONE stream that production
 * hard-coded to the local host. Every `state` frame is a full REPLACEMENT, so
 * a second stream could only clobber the first - the store literally could not
 * hold two hosts' activity at once. That is why "a remote host running an
 * agent on a cloud-homed epic" rendered as nothing happening, and why a test
 * for it could not even be written: the shape had nowhere to put the fact.
 *
 * Keying by host makes each stream's replacement scoped to its own slice, so
 * the reads below can union across hosts. It also keeps the plane fact
 * per-host, which it always was - `servedBy` is stamped by the host that sent
 * the frame, and collapsing two hosts' planes into one field was only safe
 * while there was exactly one host.
 *
 * The slice KEY is the host the stream was opened against. Upstream's flat
 * store carried that as a separate `servingHostId` field so a consumer holding
 * a session bound to a DIFFERENT host could tell a narrow union apart from one
 * that happens to cover it; here that question is answered by looking the
 * host's own slice up ({@link agentActivityPlaneCoversHost}).
 */
export interface HostAgentActivity {
  readonly servedBy: AgentActivityServedBy | null;
  readonly connectionStatus: StreamConnectionStatus;
  /**
   * The host's cloud-link status stamped on the latest `state` frame. `null`
   * is NO CLAIM - local plane, a `1.0` host that predates the field, or no
   * frame yet - and must never be read as "connected". A `reconnecting` /
   * `disconnected` value means the union below was built while the host could
   * not see other hosts' agents: it is a true statement about what the host
   * saw, not about who is working.
   *
   * Read WITH `servedBy`: a merged-plane host that holds a room whose link is
   * down sends its origin-store view as `servedBy: "local"` under that link
   * stamp. The local half is authoritative for the host's own agents
   * ({@link hostSliceCoversItsOwnHost}); the stamp names the half that is
   * missing. Only a `"cloud"` frame stamped `connected` reaches the fleet.
   */
  readonly cloudSyncStatus: AgentActivityCloudSyncStatus | null;
  readonly byEpic: ReadonlyMap<string, EpicAgentActivity>;
  /**
   * Whether a `state` frame has landed in this subscription cycle. A held
   * subscription retains its cycle; a rebuild needs a new frame.
   *
   * The union's attestation marker, and deliberately not inferred from any
   * other field. `servedBy` and `byEpic` outlive both a stream REPLACEMENT
   * (the cloud union is per-user and survives a host switch) and an in-place
   * RECONNECT (a dropped socket goes `open` -> `reconnecting` -> `open` with
   * no `closed` in between, so nothing clears them) - in both windows the
   * union on record was attested by a connection that is no longer the one
   * being read. Anything that reads this store as evidence of what is
   * happening NOW - the cap's busy gate - must gate on the frame.
   *
   * Only a `state` frame sets this true. A new subscription cycle clears it;
   * a held stream keeps it while `connectionStatus` withholds its vouch. The status
   * is written through {@link noteAgentActivityConnectionStatus} /
   * {@link markAgentActivityReconnecting} and never with a bare `setState` -
   * a caller that moves the status by hand leaves a stale attestation behind,
   * which is the whole defect this field exists to close.
   */
  readonly stateFrameSeenThisEpoch: boolean;
  /**
   * Whether this host's stream has ever settled: a `state` frame landed, or
   * the stream dropped or closed. Until one host's has, the plane has neither
   * answered nor failed - it is still being asked - so nothing may report
   * that a check failed ({@link useActivityFleetCoverage}'s `pending`). Set
   * once and kept for the slice.
   */
  readonly settled: boolean;
}

const EMPTY_HOST_ACTIVITY: HostAgentActivity = Object.freeze({
  servedBy: null,
  connectionStatus: "connecting",
  cloudSyncStatus: null,
  byEpic: EMPTY_AGENT_ACTIVITY_BY_EPIC,
  stateFrameSeenThisEpoch: false,
  settled: false,
});

const EMPTY_BY_HOST: ReadonlyMap<string, HostAgentActivity> = new Map<
  string,
  HostAgentActivity
>();

/**
 * Per serving host, the other machines' agents its last fleet-spanning frame
 * named, kept while its frames have stopped spanning the fleet.
 *
 * A host whose union stops reaching the fleet (one activity room's socket
 * redialing is enough) sends its own agents alone, and that frame replaces
 * the slice: every agent on another machine leaves `byEpic` at once and is
 * back with the next fleet-spanning frame, usually within two seconds. Read
 * as-is, a task worked only on another machine drops to idle and returns.
 *
 * So the agents that left are kept here for {@link FLEET_CARRY_MS}, and only
 * the surfaces that PLACE a task read them ({@link useEpicAgentActivityWithFleetCarry}).
 * They are last-known, not attested: `byEpic`, the coverage predicates and
 * every gate that acts on "is anything running" never see them.
 *
 * - An agent a narrow frame names is that host's own, which the frame speaks
 *   for, so it leaves the carry and follows the frame from then on.
 * - A fleet-spanning frame ends the carry at once, so an agent that really
 *   stopped reads idle with the first frame that can say so.
 * - A stream closed for good, and a host reset, drop it with the slice.
 */
type FleetCarryByHost = ReadonlyMap<
  string,
  ReadonlyMap<string, EpicAgentActivity>
>;

const EMPTY_FLEET_CARRY: FleetCarryByHost = new Map<
  string,
  ReadonlyMap<string, EpicAgentActivity>
>();

/**
 * How long another machine's last-known agents are shown without a frame that
 * reaches it: as long as the fleet-spanning plane itself believes a host that
 * has stopped renewing its entry.
 */
const FLEET_CARRY_MS = outdatedTimeout;

interface AgentActivityState {
  readonly byHost: ReadonlyMap<string, HostAgentActivity>;
  readonly fleetCarryByHost: FleetCarryByHost;
  reset(): void;
  resetHost(hostId: string): void;
}

export const useAgentActivityStore = create<AgentActivityState>()((set) => ({
  byHost: EMPTY_BY_HOST,
  fleetCarryByHost: EMPTY_FLEET_CARRY,
  reset: () => {
    for (const hostId of [...fleetCarryExpiries.keys()]) {
      clearFleetCarryExpiry(hostId);
    }
    set({ byHost: EMPTY_BY_HOST, fleetCarryByHost: EMPTY_FLEET_CARRY });
  },
  resetHost: (hostId) => {
    clearFleetCarryExpiry(hostId);
    set((state) => {
      if (!state.byHost.has(hostId) && !state.fleetCarryByHost.has(hostId)) {
        return state;
      }
      const next = new Map(state.byHost);
      next.delete(hostId);
      return {
        byHost: next,
        fleetCarryByHost: withoutFleetCarry(state.fleetCarryByHost, hostId),
      };
    });
  },
}));

function withoutFleetCarry(
  carry: FleetCarryByHost,
  hostId: string,
): FleetCarryByHost {
  if (!carry.has(hostId)) return carry;
  const next = new Map(carry);
  next.delete(hostId);
  return next.size === 0 ? EMPTY_FLEET_CARRY : next;
}

/** `from` without the agents `frame` names; `null` when none is left. */
function agentsNotInFrame(
  from: ReadonlyMap<string, EpicAgentActivity>,
  frame: ReadonlyMap<string, EpicAgentActivity>,
): ReadonlyMap<string, EpicAgentActivity> | null {
  const left = new Map<string, EpicAgentActivity>();
  for (const [epicId, bucket] of from) {
    const named = frame.get(epicId)?.working;
    const working = new Set(
      [...bucket.working].filter((id) => named?.has(id) !== true),
    );
    if (working.size === 0) continue;
    left.set(epicId, {
      working,
      turn: new Set([...bucket.turn].filter((id) => working.has(id))),
      // A doing line is a working agent's, so it goes with the agent.
      doing: new Map([...bucket.doing].filter(([id]) => working.has(id))),
    });
  }
  return left.size === 0 ? null : left;
}

const fleetCarryExpiries = new Map<string, number>();

/**
 * The `byEpic` maps a fleet-spanning frame wrote. A slice keeps its map
 * across a stream replacement and a reopenable close, which clear the plane
 * fields a frame is otherwise judged by, so the map itself is the record of
 * what the last frame reached.
 */
const fleetSpanningUnions = new WeakSet<
  ReadonlyMap<string, EpicAgentActivity>
>();

function clearFleetCarryExpiry(hostId: string): void {
  const timer = fleetCarryExpiries.get(hostId);
  if (timer === undefined) return;
  window.clearTimeout(timer);
  fleetCarryExpiries.delete(hostId);
}

function dropFleetCarry(hostId: string): void {
  clearFleetCarryExpiry(hostId);
  useAgentActivityStore.setState((state) => {
    const next = withoutFleetCarry(state.fleetCarryByHost, hostId);
    return next === state.fleetCarryByHost ? state : { fleetCarryByHost: next };
  });
}

/**
 * One host's `state` frame: a full replacement of its slice, and the one
 * place its fleet carry starts, shrinks and ends.
 */
function applyHostStateFrame(
  hostId: string,
  servedBy: AgentActivityServedBy,
  byEpic: AgentActivityByEpic,
  cloudSyncStatus: AgentActivityCloudSyncStatus | null,
): void {
  const state = useAgentActivityStore.getState();
  const current = state.byHost.get(hostId) ?? EMPTY_HOST_ACTIVITY;
  const nextByEpic = reconcileAgentActivityByEpic(byEpic, current.byEpic);
  const spansFleet = servedBy === "cloud" && cloudSyncStatus === "connected";
  const heldCarry = state.fleetCarryByHost.get(hostId);
  // The frame on record spanned the fleet and this one does not: what it
  // named and this one leaves out is on another machine.
  const carrySource =
    heldCarry ??
    (fleetSpanningUnions.has(current.byEpic) ? current.byEpic : null);
  const carried =
    spansFleet || carrySource === null
      ? null
      : agentsNotInFrame(carrySource, nextByEpic);
  if (spansFleet) fleetSpanningUnions.add(nextByEpic);
  else fleetSpanningUnions.delete(nextByEpic);

  let fleetCarryByHost = withoutFleetCarry(state.fleetCarryByHost, hostId);
  if (carried !== null) {
    const next = new Map(fleetCarryByHost);
    next.set(hostId, carried);
    fleetCarryByHost = next;
  }
  const byHost = new Map(state.byHost);
  byHost.set(hostId, {
    ...current,
    servedBy,
    cloudSyncStatus,
    byEpic: nextByEpic,
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
  useAgentActivityStore.setState({ byHost, fleetCarryByHost });

  if (carried === null) {
    clearFleetCarryExpiry(hostId);
  } else if (heldCarry === undefined) {
    clearFleetCarryExpiry(hostId);
    fleetCarryExpiries.set(
      hostId,
      window.setTimeout(() => {
        dropFleetCarry(hostId);
      }, FLEET_CARRY_MS),
    );
  }
}

function patchHost(
  hostId: string,
  patch: (current: HostAgentActivity) => HostAgentActivity,
): void {
  useAgentActivityStore.setState((state) => {
    const current = state.byHost.get(hostId) ?? EMPTY_HOST_ACTIVITY;
    const updated = patch(current);
    if (updated === current) return state;
    const next = new Map(state.byHost);
    next.set(hostId, updated);
    return { byHost: next };
  });
}

/**
 * Retire ONE host's current epoch's health claim: what is on record was
 * reported by a session that is no longer the one being read. Called at both
 * ends of a replacement - opening the next epoch and disposing this one - so
 * neither leaves a live-looking reading behind.
 *
 * `servedBy` and `byEpic` deliberately survive (see the field docs); the
 * frame marker is what says the surviving union has not been re-attested.
 */
function retireHostEpochHealthClaim(hostId: string): void {
  patchHost(hostId, (current) => ({
    ...current,
    connectionStatus: "connecting",
    cloudSyncStatus: null,
    stateFrameSeenThisEpoch: false,
  }));
}

/**
 * THE way a host slice's connection status moves. Every caller goes through
 * it, because the status and the union's attestation marker are one fact in
 * two fields and only this function keeps them consistent:
 *
 * - A PERMANENT `closed` retires the whole reading. The union is per-user,
 *   but a closed stream is the one state in which the host explicitly stops
 *   standing behind it, so `byEpic` empties here and nowhere else.
 * - A `closed` the reopen scheduler is about to dial through means the socket
 *   died, not that the agents stopped - replacing the authoritative snapshot
 *   with an empty map there turns lost visibility into observed idleness, the
 *   exact false-idle this multi-host stream exists to prevent. The retained
 *   snapshot keeps its rows but loses its plane (`servedBy`) and its
 *   attestation; the reopened session's own frame replaces it.
 * - Any other non-`open` status (`connecting`, `reconnecting`) keeps the
 *   union - a dropped socket does not stop agents from working, and the
 *   presence surfaces would flicker - but drops the attestation unless the
 *   subscription is held and will continue without another snapshot.
 * - `open` alone attests nothing. It is a socket, not an answer; the `state`
 *   frame is what sets the marker.
 *
 * The wipe is scoped to THIS host. Wiping the whole map would make one remote
 * host's disconnect erase the local host's live agents, which is the mirror
 * image of the defect the host dimension fixed.
 */
export function noteAgentActivityConnectionStatus(
  hostId: string,
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
  continuity: StreamContinuity,
): void {
  patchHost(hostId, (current) => {
    // A held subscription keeps its state-frame proof, but the status gate
    // withholds its vouch until the same subscription continues.
    // `connecting` and `open` are still asking; any other status is an
    // answer of its own: the stream dropped or closed.
    const settled =
      current.settled || (status !== "connecting" && status !== "open");
    if (status === "open" || continuity === "held") {
      return { ...current, connectionStatus: status, settled };
    }
    if (status !== "closed") {
      return {
        ...current,
        connectionStatus: status,
        stateFrameSeenThisEpoch: false,
        settled,
      };
    }
    if (isReopenableHostStreamClose(reason)) {
      return {
        ...current,
        connectionStatus: status,
        servedBy: null,
        stateFrameSeenThisEpoch: false,
        settled,
      };
    }
    return {
      connectionStatus: status,
      servedBy: null,
      cloudSyncStatus: null,
      byEpic: EMPTY_AGENT_ACTIVITY_BY_EPIC,
      stateFrameSeenThisEpoch: false,
      settled,
    };
  });
  if (status === "closed" && !isReopenableHostStreamClose(reason)) {
    dropFleetCarry(hostId);
  }
}

/**
 * Everything {@link openAgentActivityStream} needs, as one object because the
 * positional form had reached five parameters. Every field is REQUIRED: the
 * two nullable ones carry a decision (`null` means "no handler" and "host
 * chooses the plane"), and an optional field would let a caller omit that
 * decision and inherit it silently - which is exactly the class of defect the
 * `hostId` parameter was added to close.
 */
export interface OpenAgentActivityStreamInput {
  readonly hostId: string;
  /**
   * THE reconnect policy for this stream's host (redesign P4.1),
   * acquired from the connection registry by the one
   * place that opens these streams. This store no longer constructs its own
   * scheduler: the constants, the terminal-close classification and the
   * backoff shape live once, in the engine, and each stream still gets its
   * own independent lane so a sibling stream's refusal cannot pace it.
   */
  readonly reconnectEngine: HostReconnectEngine;
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly onAuthError: (() => void) | null;
  /**
   * The plane this session may ask for. `"local-only"` is for a session with
   * no cloud verdict; `null` leaves the choice to the host, which is what the
   * verified cohort does.
   *
   * Captured once and reused by every REOPEN below - a reconnect must not
   * quietly widen a local-only subscription back to the host's own choice.
   * The caller closes and reopens the stream on a verdict change, so a cohort
   * move is a new stream rather than a mutation of this one.
   */
  readonly plane: AgentActivityPlaneSelector | null;
}

/** One reopen per open activity stream, for {@link rereadAgentActivity}. */
const liveStreamRereads = new Set<() => void>();

/**
 * Reopens every open activity stream now, so each serving host sends a fresh
 * state frame: the person's Retry on `Couldn't check running tasks.`.
 */
export function rereadAgentActivity(): void {
  for (const reread of [...liveStreamRereads]) reread();
}

/**
 * Opens the activity stream for ONE host and writes into that host's slice.
 *
 * `hostId` is required and is the whole point of the change: without it the
 * second caller silently replaced the first caller's data. It is also what
 * {@link agentActivityPlaneCoversHost} answers from, so it is known before
 * the socket does anything and needs no re-assertion on a reopen - the reopen
 * lane dials into the same slice.
 */
export function openAgentActivityStream(
  input: OpenAgentActivityStreamInput,
): () => void {
  const { hostId, reconnectEngine, wsStreamClient, onAuthError, plane } = input;
  // A new stream epoch makes NO health claim until its own session speaks.
  //
  // Neither end of a replacement publishes one otherwise: `IStreamSession`'s
  // `onStatusChange` only stores the handler (it never replays the current
  // status), and the disposer below nulls `currentClient` before closing, so
  // the outgoing session's `closed` callback is rejected by its own identity
  // guard. A same-host client swap - the app-wide liveness rebuild, which
  // keeps the replica on purpose - therefore left `open` + a `connected`
  // stamp from the DEAD session readable while the new one was still
  // connecting, and a replacement that hung before its first transition kept
  // them readable indefinitely. The presence indicator that reads this state
  // would have stayed quiet through exactly the outage it exists to report.
  //
  // `byEpic` is deliberately NOT cleared here: the cloud union is per-user and
  // stays valid across a host switch (see `resetHostReplica`). Only the health
  // of the stream that reported it belongs to the epoch.
  retireHostEpochHealthClaim(hostId);
  let disposed = false;
  let currentClient: AgentActivityStreamClient | null = null;
  const reopenScheduler = reconnectEngine.openReopenLane(() => {
    const client = currentClient;
    currentClient = null;
    client?.close();
    openClient();
  }, isReopenableHostStreamClose);

  function openClient(): void {
    if (disposed) return;
    let client: AgentActivityStreamClient | null = null;
    client = new AgentActivityStreamClient({
      wsStreamClient,
      plane,
      callbacks: {
        onState: (servedBy, byEpic, cloudSyncStatus) => {
          if (currentClient !== client) return;
          // A host-stamped state frame is the usable-session proof. A raw
          // transport open can still be followed by resolver initialization
          // failure, so it must not collapse the retry backoff.
          reopenScheduler.resetBackoff();
          applyHostStateFrame(hostId, servedBy, byEpic, cloudSyncStatus);
        },
        onConnectionStatus: (status, reason, _retryCause, continuity) => {
          if (currentClient !== client) return;
          noteAgentActivityConnectionStatus(hostId, status, reason, continuity);
          if (status === "closed") {
            reopenScheduler.scheduleAfterClose(reason);
            if (isUnauthorized(reason)) onAuthError?.();
          }
        },
      },
    });
    currentClient = client;
  }

  openClient();
  const reread = (): void => {
    redialHostForRetry(hostId);
    const client = currentClient;
    currentClient = null;
    client?.close();
    openClient();
  };
  liveStreamRereads.add(reread);
  return () => {
    disposed = true;
    liveStreamRereads.delete(reread);
    reopenScheduler.dispose();
    const client = currentClient;
    currentClient = null;
    client?.close();
    // The close above is swallowed by the identity guard (`currentClient` is
    // already null), so retire the epoch's health explicitly rather than
    // leaving the last live reading behind for whatever opens next.
    retireHostEpochHealthClaim(hostId);
  };
}

function isUnauthorized(reason: StreamCloseReason | null): boolean {
  return (
    reason?.kind === "fatalError" && reason.details.code === "UNAUTHORIZED"
  );
}

/**
 * This epic's activity, UNIONED across every host reporting it.
 *
 * An epic is cloud-homed and can be worked from more than one machine, so the
 * question "is anything running on this epic" is not any single host's to
 * answer. The union is also what keeps the read side's signature unchanged
 * for the dozen consumers that never needed to know a host was involved.
 */
export function useEpicAgentActivity(epicId: string | null): EpicAgentActivity {
  const selector = useMemo(() => makeSelectEpicAgentActivity(epicId), [epicId]);
  return useAgentActivityStore(selector);
}

function makeSelectEpicAgentActivity(
  epicId: string | null,
): (state: AgentActivityState) => EpicAgentActivity {
  return (state: AgentActivityState): EpicAgentActivity =>
    selectEpicAgentActivity(state.byHost, epicId);
}

/**
 * {@link useEpicAgentActivity} plus the fleet carry: where a task is PLACED
 * and what its row draws, so a task worked on another machine keeps its place
 * while the serving host's view of that machine is briefly gone. Not evidence
 * that anything is running; a decision that acts on activity reads
 * {@link useEpicAgentActivity} or an attested read.
 */
export function useEpicAgentActivityWithFleetCarry(
  epicId: string | null,
): EpicAgentActivity {
  return useAgentActivityStore((state) =>
    epicId === null
      ? EMPTY_EPIC_AGENT_ACTIVITY
      : selectEpicAgentActivityWithFleetCarry(state, epicId),
  );
}

/** {@link useEpicAgentActivityWithFleetCarry} read once, for a selector over many tasks. */
export function getEpicAgentActivityWithFleetCarry(
  epicId: string,
): EpicAgentActivity {
  return selectEpicAgentActivityWithFleetCarry(
    useAgentActivityStore.getState(),
    epicId,
  );
}

/**
 * Merged results per (`byHost`, carry) pair, so a selector returns one object
 * for one state: both maps are replaced on every write to them.
 */
const carriedActivityCache = new WeakMap<
  ReadonlyMap<string, HostAgentActivity>,
  WeakMap<FleetCarryByHost, Map<string, EpicAgentActivity>>
>();

function selectEpicAgentActivityWithFleetCarry(
  state: Pick<AgentActivityState, "byHost" | "fleetCarryByHost">,
  epicId: string,
): EpicAgentActivity {
  const attested = selectEpicAgentActivity(state.byHost, epicId);
  const carry = state.fleetCarryByHost;
  if (carry.size === 0) return attested;
  let perCarry = carriedActivityCache.get(state.byHost);
  if (perCarry === undefined) {
    perCarry = new WeakMap();
    carriedActivityCache.set(state.byHost, perCarry);
  }
  let perEpic = perCarry.get(carry);
  if (perEpic === undefined) {
    perEpic = new Map<string, EpicAgentActivity>();
    perCarry.set(carry, perEpic);
  }
  const cached = perEpic.get(epicId);
  if (cached !== undefined) return cached;
  let merged = attested;
  for (const carried of carry.values()) {
    const bucket = carried.get(epicId);
    if (bucket !== undefined) merged = mergeEpicAgentActivity(merged, bucket);
  }
  perEpic.set(epicId, merged);
  return merged;
}

/**
 * Merged multi-host results, keyed by the `byHost` map that produced them.
 *
 * `selectEpicAgentActivity` runs as a Zustand selector and Zustand compares
 * selector output with `Object.is`. The single-host path returns the bucket
 * itself, so it is already identity-stable; the union path allocates. Without
 * this cache EVERY unrelated write to `byHost` - a `connectionStatus` change
 * on any host, a frame from any other host - produced a fresh merged object
 * for every two-host epic, re-rendering every consumer and rebuilding
 * `agentActivityTiers` (which keys its cache by activity identity).
 *
 * `byHost` is replaced on every write, so keying on it is exactly the right
 * invalidation, and a WeakMap lets superseded maps and their merges go away.
 */
const mergedActivityByHostMap = new WeakMap<
  ReadonlyMap<string, HostAgentActivity>,
  Map<string, EpicAgentActivity>
>();

const attestedActivityByHostMap = new WeakMap<
  ReadonlyMap<string, HostAgentActivity>,
  ReadonlyMap<string, HostAgentActivity>
>();

function attestedActivityHosts(
  byHost: ReadonlyMap<string, HostAgentActivity>,
): ReadonlyMap<string, HostAgentActivity> {
  const cached = attestedActivityByHostMap.get(byHost);
  if (cached !== undefined) return cached;
  const attested = new Map(
    [...byHost].filter(([, host]) => hostSliceCoversItsOwnHost(host)),
  );
  attestedActivityByHostMap.set(byHost, attested);
  return attested;
}

export function useAttestedEpicAgentActivity(
  epicId: string,
): EpicAgentActivity {
  return useAgentActivityStore((state) =>
    selectEpicAgentActivity(attestedActivityHosts(state.byHost), epicId),
  );
}

export function useAttestedEpicsWorkingCounts(
  epicIds: ReadonlyArray<string>,
): ReadonlyArray<number> {
  return useAgentActivityStore(
    useShallow((state) =>
      epicIds.map(
        (epicId) =>
          selectEpicAgentActivity(attestedActivityHosts(state.byHost), epicId)
            .working.size,
      ),
    ),
  );
}

/**
 * Working-agent counts for many epics, unioned across hosts the way a single
 * epic's `useEpicAgentActivity` is, of the agents `counts` admits. One
 * subscription, so a list of every task does not mount a hook per row.
 */
export function useEpicsWorkingCounts(
  epicIds: ReadonlyArray<string>,
  counts: (epicId: string, agentId: string) => boolean,
): ReadonlyArray<number> {
  return useAgentActivityStore(
    useShallow((state) =>
      epicIds.map((epicId) => {
        let count = 0;
        const { working } = selectEpicAgentActivity(state.byHost, epicId);
        for (const agentId of working) {
          if (counts(epicId, agentId)) count += 1;
        }
        return count;
      }),
    ),
  );
}

function selectEpicAgentActivity(
  byHost: ReadonlyMap<string, HostAgentActivity>,
  epicId: string | null,
): EpicAgentActivity {
  if (epicId === null) return EMPTY_EPIC_AGENT_ACTIVITY;
  let merged: EpicAgentActivity | null = null;
  let contributors = 0;
  for (const host of byHost.values()) {
    const bucket = host.byEpic.get(epicId);
    if (bucket === undefined) continue;
    contributors += 1;
    // Identity is preserved for the single-host case, which is still the
    // overwhelmingly common one - a fresh object every read would re-render
    // every activity consumer on every unrelated store write.
    if (merged === null) {
      merged = bucket;
      continue;
    }
    if (contributors === 2) {
      const cached = mergedActivityByHostMap.get(byHost)?.get(epicId);
      if (cached !== undefined) return cached;
    }
    merged = mergeEpicAgentActivity(merged, bucket);
  }
  if (merged === null) return EMPTY_EPIC_AGENT_ACTIVITY;
  if (contributors < 2) return merged;
  let perEpic = mergedActivityByHostMap.get(byHost);
  if (perEpic === undefined) {
    perEpic = new Map<string, EpicAgentActivity>();
    mergedActivityByHostMap.set(byHost, perEpic);
  }
  perEpic.set(epicId, merged);
  return merged;
}

export function getEpicAgentActivity(epicId: string): EpicAgentActivity {
  return selectEpicAgentActivity(
    useAgentActivityStore.getState().byHost,
    epicId,
  );
}

export function subscribeAgentActivity(listener: () => void): () => void {
  let previous = useAgentActivityStore.getState().byHost;
  return useAgentActivityStore.subscribe((state) => {
    if (state.byHost === previous) return;
    previous = state.byHost;
    listener();
  });
}

/**
 * How much of the fleet's activity the plane vouches for: all of it, part of
 * it, or none - and `pending` while no host's stream has settled yet, which
 * is not a failure: nothing has been answered or refused.
 */
export type ActivityFleetCoverage = "fleet" | "partial" | "none" | "pending";

export function useActivityFleetCoverage(): ActivityFleetCoverage {
  return useAgentActivityStore((state) => {
    if (selectPlaneSpansFleet(state.byHost)) return "fleet";
    if (selectPlaneAnswers(state.byHost)) return "partial";
    for (const host of state.byHost.values()) if (host.settled) return "none";
    return "pending";
  });
}

/**
 * Marks every known host's view as reconnecting.
 *
 * The host-replica disconnect hook used to write one flat `connectionStatus`.
 * With a slice per host there is no single field to write, and "every view we
 * hold is now stale" is what that hook actually means. Moving off `open` also
 * drops each slice's attestation, exactly as
 * {@link noteAgentActivityConnectionStatus} does for one host: a hand-written
 * status write would leave the cap's busy gate vouching with a union the
 * dropped connection attested.
 */
export function markAgentActivityReconnecting(): void {
  useAgentActivityStore.setState((state) => {
    if (state.byHost.size === 0) return state;
    // Identity is load-bearing here, so a no-op write is not free: `patchHost`
    // already skips them, and the merge cache is keyed on the `byHost`
    // snapshot. Replacing every slice when they all already read
    // `reconnecting` discards that cache and re-renders every activity
    // consumer with unchanged data - once per callback, and a flapping link
    // delivers a stream of them.
    let changed = false;
    for (const host of state.byHost.values()) {
      if (
        host.connectionStatus !== "reconnecting" ||
        host.stateFrameSeenThisEpoch
      ) {
        changed = true;
        break;
      }
    }
    if (!changed) return state;
    const next = new Map<string, HostAgentActivity>();
    for (const [hostId, host] of state.byHost) {
      next.set(hostId, {
        ...host,
        connectionStatus: "reconnecting",
        stateFrameSeenThisEpoch: false,
        settled: true,
      });
    }
    return { byHost: next };
  });
}

/**
 * Whether ONE host's slice can currently vouch for what it reports: its
 * stream is open, that stream has re-attested its union with a frame of its
 * own (a raw transport open proves nothing, and both a replacement stream and
 * an in-place reconnect leave the previous connection's `servedBy` and
 * `byEpic` on record - see `stateFrameSeenThisEpoch`), and the host did not
 * stamp the union with a cloud link that was `reconnecting` / `disconnected`
 * (other hosts' agents are dropped from the union the instant that socket
 * closes, so an epic served elsewhere reads idle).
 *
 * A `null` cloud stamp still ANSWERS: it is a true statement about the host
 * that made it, and refusing it would make every install without a cloud link
 * read as blind. What it does not do is prove the union reaches other hosts -
 * that is {@link agentActivityPlaneSpansFleet}, which the caller consults
 * separately for anything that may live on another machine.
 */
function hostActivityAnswers(host: HostAgentActivity): boolean {
  return (
    host.connectionStatus === "open" &&
    host.stateFrameSeenThisEpoch &&
    host.cloudSyncStatus !== "reconnecting" &&
    host.cloudSyncStatus !== "disconnected"
  );
}

/**
 * Whether the activity plane can currently vouch for "no agent is working in
 * this epic" - true when at least one host's slice answers
 * ({@link hostActivityAnswers}). Which hosts that answer actually reaches is
 * {@link agentActivityPlaneCoversHost}'s question; this one is the gate every
 * caller reads first.
 *
 * Read by the epic session registry's cap-eviction guard: an unreadable plane
 * must answer "busy" for every epic, because the alternative is evicting an
 * epic whose agent is mid-turn on the strength of an empty map that only
 * says the stream closed.
 */
export function agentActivityPlaneAnswers(): boolean {
  return selectPlaneAnswers(useAgentActivityStore.getState().byHost);
}

/**
 * Whether some union the plane is vouching with covers the whole fleet, not
 * just the host's own agents.
 *
 * A host builds its union, so it can only include another host's agents when
 * it can reach the cloud, and ONE value says it did: a `connected` stamp.
 * Everything else is narrow, `null` included - that is NO CLAIM, covering a
 * host with no cloud link and a host on `agent.activity.subscribe@1.0`, which
 * predates the field and cannot report a link it has lost. `servedBy` is not
 * consulted either: a `"cloud"` plane on that older minor arrives with the
 * same absent stamp, so reading it as fleet-wide would trust exactly the
 * frame that cannot say otherwise. Callers asking about an entity that may
 * live on ANOTHER host must treat a narrow union's silence as "unknown",
 * never as "idle".
 *
 * Only an ANSWERING slice's stamp counts. Upstream's flat store could leave
 * that to the caller's `agentActivityPlaneAnswers` gate because there was one
 * slice; with several, a `connected` stamp left on a slice whose stream has
 * since dropped to `reconnecting` must not vouch for the fleet while a
 * different host's slice is what makes the plane answer.
 *
 * Deliberately separate from {@link agentActivityPlaneAnswers}: a narrow union
 * is perfectly good evidence about the host that built it, and folding this
 * into the health predicate would make every install without a cloud link
 * read as blind.
 */
export function agentActivityPlaneSpansFleet(): boolean {
  return selectPlaneSpansFleet(useAgentActivityStore.getState().byHost);
}

function selectPlaneSpansFleet(
  byHost: ReadonlyMap<string, HostAgentActivity>,
): boolean {
  for (const host of byHost.values()) {
    // `servedBy` is part of the claim, not decoration: a merged-plane host
    // sends `servedBy: "local"` under a real link stamp whenever its union
    // does NOT reach the fleet (awareness mid-rebuild, link flapping), and
    // that frame must not be read as fleet coverage on the strength of the
    // stamp alone. A cloud-plane host of any released line stamps only its
    // `"cloud"` frames, so nothing it sends changes answer here.
    if (
      hostActivityAnswers(host) &&
      host.servedBy === "cloud" &&
      host.cloudSyncStatus === "connected"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether this host's slice vouches for ITS OWN agents. Wider than
 * {@link hostActivityAnswers} by exactly one arm: a `servedBy: "local"` frame
 * is the host's origin store and is authoritative for the machine it came
 * from whatever its cloud link is doing - a merged-plane host keeps sending
 * it, stamped with the real link status, while its room is down. That stamp
 * still withholds fleet coverage (see {@link selectPlaneSpansFleet}) and the
 * "nobody is working" vouch ({@link agentActivityPlaneAnswers}); it only
 * stops the host's own rows from reading as unknown during a socket flap.
 */
function hostSliceCoversItsOwnHost(host: HostAgentActivity): boolean {
  if (host.connectionStatus !== "open" || !host.stateFrameSeenThisEpoch) {
    return false;
  }
  return host.servedBy === "local" || hostActivityAnswers(host);
}

/** A turn in a currently attested slice, excluding rows retained across reconnects. */
export function agentActivityPlaneReportsEpicTurn(epicId: string): boolean {
  for (const host of useAgentActivityStore.getState().byHost.values()) {
    if (
      hostSliceCoversItsOwnHost(host) &&
      (host.byEpic.get(epicId)?.turn.size ?? 0) > 0
    ) {
      return true;
    }
  }
  return false;
}

function selectPlaneAnswers(
  byHost: ReadonlyMap<string, HostAgentActivity>,
): boolean {
  for (const host of byHost.values()) {
    if (hostActivityAnswers(host)) return true;
  }
  return false;
}

/**
 * {@link AgentActivityCoverage} for ONE host, from a `byHost` snapshot.
 *
 * The three arms are exactly {@link agentActivityPlaneCoversHost}'s question
 * split into the two ways it can answer "no", because those two are what the
 * predicate's boolean throws away and what a rendering surface needs:
 *
 * - the plane covers this host -> `covered`;
 * - the plane ANSWERS but not for this host -> `unserved`, the arm that must
 *   render unknown rather than idle;
 * - nothing answers at all -> `indeterminate`, which is the pill's story and
 *   not a per-entity one (see the type's doc).
 *
 * A `null` host cannot detect EXCLUSION - a surface that cannot name the machine
 * an entity lives on has no entity for a narrow union to have excluded - so it
 * answers `indeterminate` and keeps the reading it already had.
 *
 * With ONE exception, and it is above the null check rather than inside it: a
 * FLEET-SPANNING union answers `covered` for a null host too, because a union
 * that reaches everywhere reaches wherever this entity is. The exception is why
 * this paragraph no longer says "indeterminate by construction" - it was written
 * when the null arm fell through to the exclusion line, and it described the
 * intent of that arm rather than the function's whole answer.
 */
export function selectAgentActivityCoverage(
  byHost: ReadonlyMap<string, HostAgentActivity>,
  hostId: string | null,
): AgentActivityCoverage {
  if (selectPlaneSpansFleet(byHost)) return "covered";
  // `unserved` is the claim "the plane answers, and NOT about this entity" -
  // exclusion. Without a host there is no entity to be excluded, so a narrow
  // union that answers for some other machine said nothing either way and the
  // honest arm is `indeterminate`. This used to fall through to the line
  // below, which read a local union's answer as evidence of exclusion and
  // rendered unknown where the doc above promises the surface keeps the
  // reading it already had - and where three static call sites
  // (`chat-progress-icon`, `tab-strip-item`, `epics-list-shared`) already pass
  // `indeterminate` by hand for this same no-host case.
  if (hostId === null) return "indeterminate";
  const host = byHost.get(hostId);
  if (host !== undefined && hostSliceCoversItsOwnHost(host)) return "covered";
  return selectPlaneAnswers(byHost) ? "unserved" : "indeterminate";
}

/**
 * {@link AgentActivityCoverage} for something whose agents may be on ANY of
 * the account's machines - a task, or the account as a whole. Which machines
 * a cold task uses is unknown, so it is covered only when the union reaches
 * all of them:
 *
 * - a fleet-spanning union -> `covered`, the shortcut;
 * - the directory has not settled (`knownHostIds` is `null`) or lists no
 *   host -> `indeterminate`: no claim about which machines exist;
 * - every known host's own slice covers it -> `covered`, which is what lets a
 *   one-host account on a local plane (free tier, cloud sync off) read idle;
 * - otherwise a known host the plane does not reach -> `unserved`, unless
 *   nothing answers at all, which stays `indeterminate`.
 */
export function selectKnownHostsActivityCoverage(
  byHost: ReadonlyMap<string, HostAgentActivity>,
  knownHostIds: readonly string[] | null,
): AgentActivityCoverage {
  if (selectPlaneSpansFleet(byHost)) return "covered";
  if (knownHostIds === null || knownHostIds.length === 0) {
    return "indeterminate";
  }
  let unserved = false;
  for (const hostId of knownHostIds) {
    const coverage = selectAgentActivityCoverage(byHost, hostId);
    if (coverage === "indeterminate") return "indeterminate";
    if (coverage === "unserved") unserved = true;
  }
  return unserved ? "unserved" : "covered";
}

/**
 * Reactive {@link selectAgentActivityCoverage}. Returns a primitive, so
 * Zustand's `Object.is` comparison re-renders a consumer only when the answer
 * itself flips - never on the unrelated `byHost` replacements every frame and
 * every status change produce.
 */
export function useAgentActivityCoverage(
  hostId: string | null,
): AgentActivityCoverage {
  return useAgentActivityStore((state) =>
    selectAgentActivityCoverage(state.byHost, hostId),
  );
}

/**
 * Whether the current union is evidence about `hostId` specifically - either
 * because some answering union spans the fleet
 * ({@link agentActivityPlaneSpansFleet}), or because `hostId`'s OWN slice is
 * answering: that host built its union itself.
 *
 * The registry can hold sessions bound to hosts other than the ones serving
 * an activity stream, and a narrow union says nothing about any of them - so
 * this is the predicate a caller with a SPECIFIC session's host in hand
 * should read, never `agentActivityPlaneSpansFleet` alone (which answers a
 * host-agnostic "does this reach everywhere", not "does this reach HERE").
 */
export function agentActivityPlaneCoversHost(hostId: string): boolean {
  return (
    selectAgentActivityCoverage(
      useAgentActivityStore.getState().byHost,
      hostId,
    ) === "covered"
  );
}

/**
 * A turn verdict for one host-bound agent, or `null` when no current activity
 * frame covers that host. GUI agents are registered under their chat ids, so
 * the chat retention gate can read its host's turn tier here.
 *
 * Prefer the host's own local frame over a fleet union: chat ids are minted
 * per host and can collide after a host clone. A cloud union can only name the
 * id, so a collision may conservatively retain the other host's chat; it can
 * never make a running chat look idle. Read one store snapshot throughout so
 * coverage and membership cannot come from different stream epochs.
 */
export function agentActivityTurnForHost(
  epicId: string,
  agentId: string,
  hostId: string,
): boolean | null {
  const byHost = useAgentActivityStore.getState().byHost;
  const own = byHost.get(hostId);
  const ownCovered = own !== undefined && hostSliceCoversItsOwnHost(own);
  if (ownCovered) {
    if (own.byEpic.get(epicId)?.turn.has(agentId)) return true;
    if (own.servedBy === "local") return false;
  }

  let fleetCovered = false;
  for (const host of byHost.values()) {
    if (
      !hostActivityAnswers(host) ||
      host.servedBy !== "cloud" ||
      host.cloudSyncStatus !== "connected"
    ) {
      continue;
    }
    fleetCovered = true;
    if (host.byEpic.get(epicId)?.turn.has(agentId)) return true;
  }
  if (fleetCovered || ownCovered) return false;
  return null;
}

/**
 * Fires when {@link agentActivityPlaneAnswers} or
 * {@link agentActivityPlaneSpansFleet} flips, in either direction. Separate
 * from {@link subscribeAgentActivity} because that one fires on EVERY
 * `byHost` replacement - a stream re-open with an empty union moves only the
 * health fields, and a working-set change moves neither predicate. Both
 * predicates are here because the cap's busy gate reads both, and a consumer
 * woken for one and not the other would sit on a stale verdict until an
 * unrelated write.
 *
 * `agentActivityPlaneCoversHost` is deliberately not a third tracked field:
 * a slice only starts answering through a status-and-frame pair that flips
 * `answers` or `spansFleet` for the plane as a whole, or - when another slice
 * already answers - through a write the caller's own `subscribeAgentActivity`
 * subscription sees (the same `byHost` replacement).
 */
export function subscribeAgentActivityPlaneHealth(
  listener: () => void,
): () => void {
  let previousAnswers = agentActivityPlaneAnswers();
  let previousSpansFleet = agentActivityPlaneSpansFleet();
  return useAgentActivityStore.subscribe(() => {
    const nextAnswers = agentActivityPlaneAnswers();
    const nextSpansFleet = agentActivityPlaneSpansFleet();
    if (
      nextAnswers === previousAnswers &&
      nextSpansFleet === previousSpansFleet
    ) {
      return;
    }
    previousAnswers = nextAnswers;
    previousSpansFleet = nextSpansFleet;
    listener();
  });
}

/** The host id the single-stream test harness writes under. */
export const TEST_LOCAL_ACTIVITY_HOST_ID = "test-local-host";

export function __setAgentActivityStateForTests(
  byEpic: AgentActivityByEpic,
  servedBy: AgentActivityServedBy,
  cloudSyncStatus: AgentActivityCloudSyncStatus | null,
): void {
  __setHostAgentActivityStateForTests(
    TEST_LOCAL_ACTIVITY_HOST_ID,
    byEpic,
    servedBy,
    cloudSyncStatus,
  );
}

/**
 * Drives ONE named host's slice - including a remote one. Counts as that
 * host's own `state` frame, so it attests the union it writes.
 */
export function __setHostAgentActivityStateForTests(
  hostId: string,
  byEpic: AgentActivityByEpic,
  servedBy: AgentActivityServedBy,
  cloudSyncStatus: AgentActivityCloudSyncStatus | null,
): void {
  applyHostStateFrame(hostId, servedBy, byEpic, cloudSyncStatus);
}

/**
 * Puts the plane in the state a live cloud-connected app is in: the local
 * test host's stream open, this epoch's own `state` frame received, and a
 * union that spans the fleet. Exists because the cap's busy gate fails CLOSED
 * on a plane that cannot vouch, so any suite that exercises eviction has to
 * say the plane is answering - and saying it by hand means restating a truth
 * table that only this module owns. A suite about the NARROW-union arm sets
 * the fields itself through {@link __setHostAgentActivityHealthForTests}.
 */
export function __setAgentActivityPlaneAnsweringForTests(): void {
  __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
    connectionStatus: "open",
    servedBy: "cloud",
    cloudSyncStatus: "connected",
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
}

/**
 * Writes ONE host's health fields directly, creating the slice on first use.
 * For suites pinning the plane predicates' truth table; production moves these
 * fields only through the stream callbacks above.
 */
export function __setHostAgentActivityHealthForTests(
  hostId: string,
  patch: Partial<Omit<HostAgentActivity, "byEpic">> & {
    readonly byEpic?: ReadonlyMap<string, EpicAgentActivity>;
  },
): void {
  patchHost(hostId, (current) => ({ ...current, ...patch }));
}

export function __resetAgentActivityStoreForTests(): void {
  useAgentActivityStore.getState().reset();
}
