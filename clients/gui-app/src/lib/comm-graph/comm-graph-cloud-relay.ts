/**
 * Which host relays a cloud feed, and when the next one takes over.
 *
 * It knows nothing of the rows. Whoever owns it opens what a host's turn is for.
 */
import type { CommGraphCloudSubscriptionHandle } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphHostStatus } from "@/lib/comm-graph/comm-graph-events";
import { appLogger } from "@/lib/logger";

const RECONNECTING_RELAY_FAILOVER_MS = 15_000;

/** What one directory update says of the hosts, installed together. */
export interface CommGraphRelayReconciliation {
  readonly hostIds: ReadonlyArray<string>;
  readonly readinessKeys: ReadonlyMap<string, string>;
  /**
   * By host, the feed it reads (`commGraphFeedsOf`), of those not listed in
   * `hostIds` too. A host without one is not asked.
   */
  readonly feeds: ReadonlyMap<string, string>;
}

/** One host's turn as the relay, over once it is closed or another begins. */
export interface CommGraphRelayTurn {
  readonly hostId: string;
  /** The feed its host reads. One that is said to read another is dialed anew. */
  readonly feed: string;
  readonly isCurrent: () => boolean;
  /** What the host's stream says of itself. A turn that is over is not heard. */
  readonly report: (status: CommGraphHostStatus) => void;
}

export class CommGraphCloudRelay {
  private readonly epicId: string;
  private readonly openTurn: (
    turn: CommGraphRelayTurn,
  ) => CommGraphCloudSubscriptionHandle;
  private readonly onChange: () => void;
  private readonly onTurnLost: (() => void) | null;
  private relayHostIds: ReadonlyArray<string> = [];
  private relayReadinessKeys = new Map<string, string>();
  private feeds: ReadonlyMap<string, string> = new Map();
  private rejectedRelayHostIds = new Set<string>();
  private unsupportedRelayHostIds = new Set<string>();
  private relayHostId: string | null = null;
  private relayStatus: CommGraphHostStatus = "connecting";
  private handle: CommGraphCloudSubscriptionHandle | null = null;
  private reconnectingFailoverTimer: number | null = null;
  private generation = 0;
  private attached = false;
  /** The last look for a host to ask found every one of them refused. */
  private noneLeft = false;

  constructor(
    epicId: string,
    openTurn: (turn: CommGraphRelayTurn) => CommGraphCloudSubscriptionHandle,
    onChange: () => void,
    onTurnLost: (() => void) | null,
  ) {
    this.epicId = epicId;
    this.openTurn = openTurn;
    this.onChange = onChange;
    this.onTurnLost = onTurnLost;
  }

  setRelayHostIds(hostIds: ReadonlyArray<string>): void {
    const next = Array.from(new Set(hostIds));
    if (sameOrderedHostIds(next, this.relayHostIds)) return;
    this.relayHostIds = next;
    this.retainVerdictsForListedHosts(next);
    if (this.relayHostId !== null && next.includes(this.relayHostId)) {
      this.scheduleReconnectingFailover(this.relayHostId);
      return;
    }
    this.closeCurrent();
    if (this.attached) this.openNextRelay();
    this.onChange();
  }

  /**
   * Installs a relay list, its readiness keys and its hosts' feeds as ONE
   * update, with every dial-affecting side effect deferred until all are
   * installed.
   *
   * Pushed one after another, two halves of a single directory change make the
   * relay act on half-installed state: it decides on the first against the
   * other half's stale value, and a terminal verdict the opener reports
   * SYNCHRONOUSLY during that open (the replay `openNextRelay` guards below) is
   * then wiped by the second's readiness sweep, so the relay it just refused
   * becomes a candidate again.
   *
   * Every verdict edit here therefore happens BEFORE any open, which is what
   * makes a verdict produced during this reconcile survive it.
   */
  reconcileRelays(reconciliation: CommGraphRelayReconciliation): void {
    const nextHostIds = Array.from(new Set(reconciliation.hostIds));
    const hostIdsUnchanged = sameOrderedHostIds(nextHostIds, this.relayHostIds);
    const changedHostIds = new Set([
      ...changedKeys(this.relayReadinessKeys, reconciliation.readinessKeys),
      ...changedKeys(this.feeds, reconciliation.feeds),
    ]);
    // The hook rebuilds the reconciliation by identity on every directory
    // re-emit, and one that moves no value changes nothing.
    if (hostIdsUnchanged && changedHostIds.size === 0) return;

    this.relayHostIds = nextHostIds;
    this.relayReadinessKeys = new Map(reconciliation.readinessKeys);
    this.feeds = reconciliation.feeds;
    // Retry the hosts whose transport identity moved, then drop the verdicts
    // of hosts that are no longer candidates at all. Clearing while detached
    // is inert rather than a widening: `attach` discards both sets wholesale.
    this.clearVerdictsFor(changedHostIds);
    this.retainVerdictsForListedHosts(nextHostIds);

    // One decision for the incumbent. Relay preference applies at SELECTION:
    // a healthy relay is not torn down because a higher-priority candidate
    // appeared ahead of it, nor because an unrelated host's readiness moved.
    // Only its OWN transport identity or feed changing, or its removal from the
    // list, reopens - and the reopen then picks up the new order. `openNextRelay`
    // no-ops while a handle is held, so the single call below is the whole
    // decision: reopen after a close, open when nothing is held, keep
    // otherwise.
    const incumbentHostId = this.relayHostId;
    if (
      incumbentHostId !== null &&
      (!nextHostIds.includes(incumbentHostId) ||
        changedHostIds.has(incumbentHostId))
    ) {
      this.closeCurrent();
    }
    this.openNextRelay();

    // An incumbent that has been `reconnecting` with nowhere to fail over arms
    // no deadline, so a newly listed alternative - or one whose `unsupported`
    // verdict the readiness change above just cleared - has to be able to arm
    // the timer that was previously ineligible. The call preserves an
    // already-armed deadline, so a pure reorder never restarts the budget.
    if (this.relayHostId !== null) {
      this.scheduleReconnectingFailover(this.relayHostId);
    }
    this.onChange();
  }

  /**
   * Installs a list made while nobody is known to be there to dial. It says who
   * is asked next. The host in use can be restarting, so it keeps its turn as it
   * was dialed, as long as it reads the feed that turn is for.
   */
  reconcileSuccessors(reconciliation: CommGraphRelayReconciliation): void {
    const { hostIds, readinessKeys, feeds } = reconciliation;
    const current = this.relayHostId;
    if (current === null || feeds.get(current) !== this.feeds.get(current)) {
      this.reconcileRelays(reconciliation);
      return;
    }
    this.reconcileRelays({
      hostIds: [current, ...hostIds],
      readinessKeys: new Map([
        ...readinessKeys,
        ...[...this.relayReadinessKeys].filter(
          ([hostId]) => hostId === current,
        ),
      ]),
      feeds,
    });
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    // Unsupported and failed are verdicts for a single retained dial cycle,
    // not permanent facts about a host. A close/reopen must retry the current
    // set so a restarted or upgraded host can become the cloud relay.
    this.rejectedRelayHostIds.clear();
    this.unsupportedRelayHostIds.clear();
    this.openNextRelay();
  }

  /** Starts a new dial cycle after exhaustion without publishing a detach. */
  retry(): void {
    if (!this.isExhausted()) return;
    this.rejectedRelayHostIds.clear();
    this.unsupportedRelayHostIds.clear();
    this.openNextRelay();
    this.onChange();
  }

  /** Ends the turn and tells nobody: the owner has its own state to reset first. */
  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.closeCurrent();
    // Retained cloud rows remain readable while authorization is unavailable,
    // but a detached relay must not advertise them as a live feed. This marks
    // retained data as non-live; retries resume only on attach. Feed-health UI
    // gates on isAttached(), so detaching does not claim an active retry.
    this.relayStatus = "reconnecting";
  }

  redialHosts(hostIds: ReadonlyArray<string>): void {
    if (
      !this.attached ||
      this.relayHostId === null ||
      !hostIds.includes(this.relayHostId)
    ) {
      return;
    }
    this.closeCurrent();
    this.openNextRelay();
    this.onChange();
  }

  isAttached(): boolean {
    return this.attached;
  }

  /** Whose turn it is, or `null` while no host can be asked. */
  getRelayHostId(): string | null {
    return this.relayHostId;
  }

  getRelayStatus(): CommGraphHostStatus {
    return this.relayStatus;
  }

  /** Every host has been asked, and none is left to ask. */
  isExhausted(): boolean {
    return this.attached && this.noneLeft;
  }

  /** Every host has said that it does not serve the feed. */
  isUnsupported(): boolean {
    return (
      this.isExhausted() &&
      this.relayHostIds.every((candidate) =>
        this.unsupportedRelayHostIds.has(candidate),
      )
    );
  }

  /**
   * Retries the hosts whose transport identity moved. Both verdicts are
   * per-dial-cycle judgements about a specific transport, so a host that
   * published late, restarted, upgraded or was re-enrolled gets another turn.
   */
  private clearVerdictsFor(hostIds: ReadonlySet<string>): void {
    for (const hostId of hostIds) {
      this.rejectedRelayHostIds.delete(hostId);
      this.unsupportedRelayHostIds.delete(hostId);
    }
  }

  /** Drops the verdicts of hosts that are no longer candidates at all. */
  private retainVerdictsForListedHosts(hostIds: ReadonlyArray<string>): void {
    this.rejectedRelayHostIds = new Set(
      Array.from(this.rejectedRelayHostIds).filter((hostId) =>
        hostIds.includes(hostId),
      ),
    );
    this.unsupportedRelayHostIds = new Set(
      Array.from(this.unsupportedRelayHostIds).filter((hostId) =>
        hostIds.includes(hostId),
      ),
    );
  }

  private openNextRelay(): void {
    if (!this.attached || this.handle !== null) return;
    const next = this.nextCandidate();
    this.noneLeft = next === null && this.relayHostIds.length > 0;
    if (next === null) {
      this.onChange();
      return;
    }
    const { hostId, feed } = next;
    this.relayHostId = hostId;
    this.relayStatus = "connecting";
    this.generation += 1;
    const generation = this.generation;
    const isCurrent = (): boolean =>
      this.relayHostId === hostId && this.generation === generation;
    try {
      const handle = this.openTurn({
        hostId,
        feed,
        isCurrent,
        report: (status) => {
          if (isCurrent()) this.applyStatus(hostId, status);
        },
      });
      // A LogicalStream can replay a terminal status while the opener is
      // still returning. That status may synchronously fail over to another
      // relay, whose handle must not be overwritten by this stale one.
      if (isCurrent()) {
        this.handle = handle;
      } else {
        this.closeHandle(handle, hostId);
      }
    } catch (cause) {
      this.relayStatus = "failed";
      // A synchronous dial failure has no handle to emit an `unreachable`
      // status. Reject this candidate ourselves before continuing through the
      // remaining scoped relays; otherwise the unchanged relay set would keep
      // the relay wedged on this null-handle host indefinitely.
      this.rejectedRelayHostIds.add(hostId);
      this.relayHostId = null;
      appLogger.error(
        "[comm-graph] cloud relay dial failed",
        { epicId: this.epicId, hostId },
        cause,
      );
      this.openNextRelay();
      this.onChange();
    }
  }

  /** The first host that has not been refused, of those whose feed is known. */
  private nextCandidate(): Pick<CommGraphRelayTurn, "hostId" | "feed"> | null {
    for (const hostId of this.relayHostIds) {
      const feed = this.feeds.get(hostId);
      if (feed === undefined || this.rejectedRelayHostIds.has(hostId)) continue;
      return { hostId, feed };
    }
    return null;
  }

  private applyStatus(hostId: string, status: CommGraphHostStatus): void {
    this.relayStatus = status;
    if (status !== "reconnecting") this.clearReconnectingFailover();
    if (status === "unsupported" || status === "unreachable") {
      this.rejectedRelayHostIds.add(hostId);
      if (status === "unsupported") this.unsupportedRelayHostIds.add(hostId);
      this.closeCurrent();
      this.openNextRelay();
      return;
    }
    if (status === "reconnecting") {
      this.scheduleReconnectingFailover(hostId);
    }
    this.onChange();
  }

  private scheduleReconnectingFailover(hostId: string): void {
    const hasUntriedAlternative = this.relayHostIds.some(
      (candidate) =>
        candidate !== hostId && !this.rejectedRelayHostIds.has(candidate),
    );
    const hasRetryableRejectedAlternative = this.relayHostIds.some(
      (candidate) =>
        candidate !== hostId &&
        this.rejectedRelayHostIds.has(candidate) &&
        !this.unsupportedRelayHostIds.has(candidate),
    );
    if (
      this.relayStatus !== "reconnecting" ||
      this.reconnectingFailoverTimer !== null ||
      (!hasUntriedAlternative && !hasRetryableRejectedAlternative)
    ) {
      return;
    }
    this.reconnectingFailoverTimer = window.setTimeout(() => {
      this.reconnectingFailoverTimer = null;
      if (
        !this.attached ||
        this.relayHostId !== hostId ||
        this.relayStatus !== "reconnecting"
      ) {
        return;
      }
      this.rejectedRelayHostIds.add(hostId);
      this.closeCurrent();
      // Once every candidate in this dial cycle has timed out, begin another
      // bounded cycle. Earlier reconnecting/unreachable relays may have
      // recovered while the later candidates were being tried; retaining all
      // rejection marks would otherwise leave the cloud-authoritative graph
      // stale forever. An explicit `unsupported` verdict remains sticky for
      // this attachment and is never retried by the timeout cycle.
      if (
        this.relayHostIds.every((candidate) =>
          this.rejectedRelayHostIds.has(candidate),
        )
      ) {
        this.rejectedRelayHostIds = new Set(this.unsupportedRelayHostIds);
      }
      this.openNextRelay();
      this.onChange();
    }, RECONNECTING_RELAY_FAILOVER_MS);
  }

  private clearReconnectingFailover(): void {
    if (this.reconnectingFailoverTimer === null) return;
    window.clearTimeout(this.reconnectingFailoverTimer);
    this.reconnectingFailoverTimer = null;
  }

  private closeCurrent(): void {
    this.clearReconnectingFailover();
    this.generation += 1;
    const handle = this.handle;
    this.handle = null;
    const hadTurn = this.relayHostId !== null;
    this.relayHostId = null;
    if (hadTurn) this.onTurnLost?.();
    if (handle === null) return;
    this.closeHandle(handle, null);
  }

  private closeHandle(
    handle: CommGraphCloudSubscriptionHandle,
    hostId: string | null,
  ): void {
    try {
      handle.close();
    } catch (cause) {
      appLogger.error(
        "[comm-graph] cloud relay close failed",
        { epicId: this.epicId, hostId },
        cause,
      );
    }
  }
}

/**
 * ORDERED identity, deliberately not set identity: a pure reorder IS a change
 * to these callers, because the list is a preference order and its head is the
 * next candidate `openNextRelay` picks. Comparing as sets would let a reorder
 * take an early return and never reach the incumbent decision.
 */
export function sameOrderedHostIds(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return (
    left.length === right.length &&
    left.every((hostId, index) => hostId === right[index])
  );
}

/**
 * The hosts whose value moved, taken over the UNION of both maps - so a host
 * that appears and one that disappears each count as changed, not just the ones
 * present in both.
 */
function changedKeys(
  previous: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>,
): Set<string> {
  const changed = new Set<string>();
  for (const hostId of new Set([...previous.keys(), ...next.keys()])) {
    if (previous.get(hostId) !== next.get(hostId)) changed.add(hostId);
  }
  return changed;
}
