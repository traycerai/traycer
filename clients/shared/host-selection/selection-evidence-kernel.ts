/**
 * The per-window evidence kernel (connection registry §1b, P1.1) - the shim
 * that sits in a window's transport layer, REPORTS what its own transports
 * observed to the selection authority, and RENDERS from the authority's
 * aggregated verdict.
 *
 * The division of labour it exists to enforce (registry §1b, mechanism 10):
 *
 *  - A window never derives its own effective host. It has no vote. When its
 *    local evidence disagrees with the authority's verdict (its socket died
 *    while another window's lives), that is a per-lease CONDITION it reports
 *    and renders - never a reason to fail over alone.
 *  - The confirmed-death counter counts THE APP's attempts. This kernel
 *    contributes attempts; it never counts them.
 *
 * ## Dial classification: the one rule that must not be got wrong
 *
 * `confirmed-refusal` means THIS ATTEMPT was terminally refused by the
 * transport itself - connection refused, a Noise/relay handshake rejection, a
 * relay attach refusal. It is deliberately NOT
 * `isConfirmedTransportRefusal(entry, hasReadyLiveSession)` from
 * `host-client/remote-fetcher.ts`: that helper is a PRE-DIAL directory gate
 * that folds the cloud-DTO verdict (`offline`) into its
 * answer, so feeding it here would let a DTO flip advance the death counter -
 * exactly what invariant 5 forbids, and exactly the false-Offline window the
 * audit measured (≤4 h relay fuse).
 *
 * That rule is enforced STRUCTURALLY rather than by review: this kernel has
 * no "classify this error" entry point at all. A caller states the outcome it
 * observed through one of the four `reportDial*` methods. There is no argument
 * you can pass that turns a directory verdict into a refusal.
 *
 * ## Producers
 *
 * P1.1 landed the kernel, its inventory and its attach choreography with the
 * producers deliberately unwired; P1.3 wired them through
 * {@link TransportEvidenceReporter}, which this class declares `implements`
 * against so a signature drift fails the build rather than silently orphaning
 * a producer. The transports feeding it are the remote session's connect loop
 * (`host-transport/remote/remote-session.ts` - one `reportDial*` per connect
 * generation, `sessionEstablished` at its ready boundary, `sessionLost` at its
 * teardown funnel), the local WS transport's refcounted per-host connectivity
 * (`host-transport/ws-rpc-client.ts`), and the compat probe
 * (`reportCompatVerdict`). `reportRestartIntent` has two producers, both named
 * `reportRestartIntentIfPresent` and both reacting to a fatal-error frame's
 * `restartIntent` tombstone: the streaming transport
 * (`host-transport/ws-stream-client.ts`) and the remote session
 * (`host-transport/remote/remote-session.ts`). The unary `/rpc` plane
 * (`ws-rpc-client.ts`) deliberately has none - the host does not publish
 * tombstones there.
 */
import {
  normalizeSelectionServing,
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostLeaseSnapshot,
  type LiveSessionAnnouncement,
  type NoPeerPresentation,
  type SelectionAttachResult,
  type SelectionAuthorityClient,
  type SelectionAuthoritySnapshot,
  type SelectionFleetMembership,
  type SelectionChange,
  type SelectionFinalStopEvidence,
  type SelectionIncompatibility,
  type SelectionSubscription,
  type SelectionTransportKind,
  type ServingPeer,
} from "./selection-authority-contract";
import {
  RESTART_INTENT_EPISODE_MS,
  WAKE_SETTLE_MS,
  type AuthorityLog,
} from "./selection-authority-engine";
import { SleepGapReader, clockOffset, sleptSince } from "./sleep-gap";
import { type TransportEvidenceReporter } from "./transport-evidence";

/**
 * What the window renders from. `selection` is null until the first attach
 * succeeds; `leases` is the authority's aggregate, never this window's own
 * view of its sockets.
 */
export interface SelectionKernelSnapshot {
  readonly departedHostIds?: readonly string[];
  readonly returnWatchHostIds?: readonly string[];
  readonly fleetMembership?: SelectionFleetMembership;
  readonly attached: boolean;
  readonly preferredHostId: string | null;
  /**
   * The fleet-wide selection target: preferred, or the local host when preferred
   * is null (M5), or null when neither exists. Canonical wording lives on
   * `SelectionChange.targetHostId` in `selection-authority-contract.ts`.
   *
   * ⚠ NOT the epic-session `targetHostId`, which is a different concept two
   * layers away: the host a single epic session is being established on, paired
   * there with `originalHostId` (`lib/registries/epic-session-registry.ts`,
   * `providers/epic-session-provider.tsx`). Nine declarations share this
   * identifier across the two meanings, and two careful readers reached a wrong
   * shared conclusion from it inside a day - which is why every declaration of
   * this one now says which it is at the point of declaration, rather than
   * relying on the reader knowing the layer they are in.
   */
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  /** Part of the selection slice; see `ServingPeer`. */
  readonly servingPeer: ServingPeer | null;
  readonly noPeerPresentation: NoPeerPresentation | null;
  readonly leases: readonly HostLeaseSnapshot[];
  /**
   * The authority revision this window's SELECTION slice reflects, or -1 while
   * detached. Published because a consumer that also watches the raw event
   * stream (the bridge does, for `cause`, which no snapshot carries) otherwise
   * has no way to tell whether the kernel has already adopted the revision it
   * is holding - and acting on an event the window has not applied yet
   * narrates a move against stale state.
   */
  readonly selectionRevision: number;
}

const DETACHED_SNAPSHOT: SelectionKernelSnapshot = {
  attached: false,
  preferredHostId: null,
  targetHostId: null,
  effectiveHostId: null,
  servingPeer: null,
  noPeerPresentation: null,
  leases: [],
  selectionRevision: -1,
};

export interface SelectionEvidenceKernelOptions {
  readonly client: SelectionAuthorityClient;
  /**
   * Stamps the diagnostic `at` on every report. Identity and ordering come
   * from attemptIds and authority revisions, never from this clock.
   */
  readonly now: () => number;
  readonly log: AuthorityLog;
}

interface KernelSessionRecord {
  readonly announcement: Omit<LiveSessionAnnouncement, "sessionId">;
  /** {@link SelectionEvidenceKernel.sleeps} when this session opened. */
  readonly sleepsBeforeOpen: number;
}

/**
 * A report about a host held through a wake settle. `release` reports it as
 * it was observed; `settle` reports what it means once the host has answered
 * after the wake.
 */
interface HeldReport {
  readonly hostId: string;
  /** The relay connection a held host-absent report names, so its end waits too. */
  readonly absentParkId: string | null;
  readonly release: () => void;
  readonly settle: () => void;
}

/**
 * One window's kernel. Construct one per renderer load; `start()` registers
 * the authority subscriptions and performs the attach that carries the
 * window's complete live-session inventory.
 */
export class SelectionEvidenceKernel implements TransportEvidenceReporter {
  private readonly options: SelectionEvidenceKernelOptions;
  /**
   * The window's live sessions, keyed by the reporter-generated sessionId.
   * This IS the inventory an attach transfers atomically, which is why it is
   * kept here rather than recomputed from the transports at attach time: a
   * re-announce step after the claim would leave an observable empty-session
   * window in which concurrent refusals could count against sockets that
   * survived (decision 8).
   */
  private readonly sessions = new Map<string, KernelSessionRecord>();
  private readonly pendingFinalStops: SelectionFinalStopEvidence[] = [];

  /**
   * Restart tombstones observed while this window had no accepted
   * incarnation, keyed by host and flushed once the attach lands.
   *
   * The mirror of `sessions` for a different kind of window-knowledge: both
   * are things this window learned that the authority must be told across an
   * attach boundary, and neither survives it on its own. Cleared by proof of
   * life (see `sessionEstablished`) so the two holders of this fact - here and
   * the transport relay - are incapable of disagreeing.
   */
  private readonly retainedRestartIntents = new Map<
    string,
    {
      readonly tombstoneId: string;
      readonly expiresAt: number | null;
      readonly at: number;
    }
  >();

  /**
   * Whether this window is asleep (the app left the foreground, the machine
   * slept). A frozen window's sockets die with the freeze, and its timers
   * keep counting: neither says anything about a host.
   */
  private asleep = false;
  /**
   * How many times this window has gone to sleep. A count rather than a
   * time, so a clock change cannot reorder a session and a sleep.
   */
  private sleeps = 0;
  /**
   * The wake settle. Every connection a window had before a sleep reopens
   * after the wake, in no fixed order, and a computer that slept too only
   * re-attaches after its own backoff. Deciding on the first answers would
   * move the window on half the evidence. So, for each host that had a session
   * before the sleep (`settlingHosts`), its session loss and its dial failures
   * are held (`held`, in arrival order) until the first of:
   *
   *  - that host's first session after the wake: the session is reported, then
   *    the held loss, and the held failures are reported as indeterminate;
   *  - {@link WAKE_SETTLE_MS} awake after the wake: everything held is
   *    reported as observed, in order.
   *
   * Meanwhile the engine still counts the session from before the sleep, so
   * neither the serving peer nor the target moves until the outcomes are in.
   */
  private readonly settlingHosts = new Set<string>();
  private readonly held: HeldReport[] = [];
  private cancelSettle: (() => void) | null = null;
  /**
   * A sleep can also be read off the clocks (`sleep-gap.ts`), for a window
   * nothing tells of it; `sleepGap` is this window's own reading of them.
   */
  private readonly sleepGap = new SleepGapReader();
  /**
   * The platform's own report of an inferred sleep may still arrive, late. A
   * suspend within the settle of an inferred wake puts the window to sleep as
   * any suspend does: in a browser tab it may be a new backgrounding, of any
   * length. It is noted here (the clock offset when it came, and the inferred
   * wake's start), and decided at its resume: no sleep between the two, and
   * the settle not over, and the pair was that sleep's report, so the first
   * settle goes on for what it had left and no second one starts.
   */
  private inferredWakeAt: number | null = null;
  private lateSuspend: {
    readonly offset: number;
    readonly inferredWakeAt: number;
  } | null = null;

  private current: SelectionKernelSnapshot = DETACHED_SNAPSHOT;
  /**
   * The highest authority revision applied PER SLICE.
   *
   * Two counters, not one, because the events are PARTIAL: `selectionChanged`
   * carries the selection tuple and `leasesChanged` carries the leases, each
   * merged against whatever the other slice already held. The client replays
   * buffered events before the attach promise settles, so the snapshot
   * arrives LAST and at a LOWER revision than what was replayed - and a
   * single high-water mark then discarded the WHOLE snapshot, including the
   * slice the replay never carried. A lone `leasesChanged` at R+1 replayed
   * onto the detached state left the selection null forever even though the
   * snapshot at R knew the target; the mirror case left the leases empty (or,
   * on a re-attach, showed the outgoing identity's). Per-slice revisions let
   * the snapshot fill in exactly the slices nothing newer has superseded.
   */
  private appliedSelectionRevision = -1;
  private appliedLeasesRevision = -1;
  /**
   * Which attach attempt is current. A rotation (identity transition) starts a
   * new one while the previous claim may still be in flight; only the latest
   * attempt may publish, and none may publish after dispose.
   */
  private attachAttempt = 0;
  private started = false;
  private disposed = false;
  private readonly subscriptions: SelectionSubscription[] = [];
  private readonly listeners = new Set<
    (snapshot: SelectionKernelSnapshot) => void
  >();

  constructor(options: SelectionEvidenceKernelOptions) {
    this.options = options;
  }

  /**
   * Registers listeners first, then attaches - the order the buffering
   * protocol requires (module header rule 3): everything the authority emits
   * between the snapshot's capture and the listeners going live is buffered
   * by the client and replayed, so nothing can be lost in the gap.
   */
  start(): Promise<SelectionAttachResult> {
    if (this.started || this.disposed) {
      return Promise.resolve({ ok: false, kind: "superseded" });
    }
    this.started = true;
    // The baseline a later sleep is read against (`sleep-gap.ts`).
    this.sleepGap.take();
    const client = this.options.client;
    this.subscriptions.push(
      client.onSelectionChanged((event) => {
        this.applySelection(event.revision, event.change);
      }),
      client.onLeasesChanged((event) => {
        this.applyLeases(event.revision, event.change);
      }),
      client.onReattachRequired(() => {
        // The MANDATORY trigger: the client has already rotated to a fresh
        // generation, so this attach carries the same inventory onto the new
        // one atomically. What a wake settle held belongs to the outgoing
        // generation's account, so it is dropped, never reported to the next.
        this.cancelSettle?.();
        this.cancelSettle = null;
        this.held.length = 0;
        this.settlingHosts.clear();
        void this.attach();
      }),
    );
    return this.attach();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelSettle?.();
    this.cancelSettle = null;
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.subscriptions.length = 0;
    this.listeners.clear();
  }

  snapshot(): SelectionKernelSnapshot {
    return this.current;
  }

  /** Lease/selection subscription surface consumed by P1.2+ surfaces. */
  onChange(
    listener: (snapshot: SelectionKernelSnapshot) => void,
  ): SelectionSubscription {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /** This window's own live-session count for a host (divergence display). */
  localSessionCount(hostId: string): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.announcement.hostId === hostId) count += 1;
    }
    return count;
  }

  // ----------------------------------------------------------- suspension

  /**
   * The window went to sleep: see {@link asleep}. A settle still running
   * stops; what it holds waits for the next wake. One reported within the
   * settle of an inferred wake is noted for its resume (see
   * {@link lateSuspend}).
   */
  noteSuspended(): void {
    if (this.asleep) return;
    const inferredWakeAt = this.inferredWakeAt;
    this.lateSuspend =
      inferredWakeAt !== null &&
      performance.now() - inferredWakeAt < WAKE_SETTLE_MS
        ? { offset: clockOffset(), inferredWakeAt }
        : null;
    this.fallAsleep();
  }

  /**
   * The window woke. Every host that had a session before the sleep settles
   * (see {@link settlingHosts}); from here on only what the transports find
   * after the wake can count against a host.
   */
  noteResumed(): void {
    if (!this.asleep) return;
    const late = this.lateSuspend;
    this.lateSuspend = null;
    this.sleepGap.take();
    if (
      late !== null &&
      !sleptSince(late.offset) &&
      performance.now() < late.inferredWakeAt + WAKE_SETTLE_MS
    ) {
      // The inferred sleep's own report: the first settle goes on.
      this.asleep = false;
      this.inferredWakeAt = late.inferredWakeAt;
      this.runSettle(late.inferredWakeAt + WAKE_SETTLE_MS - performance.now());
      return;
    }
    this.wake();
  }

  private fallAsleep(): void {
    this.sleepGap.take();
    this.inferredWakeAt = null;
    this.asleep = true;
    this.sleeps += 1;
    this.cancelSettle?.();
    this.cancelSettle = null;
  }

  /**
   * A sleep the clocks show and nothing reported (see `sleep-gap.ts`): the
   * window sleeps and wakes at once, before the report that found it is
   * handled, so the hosts it had sessions with settle.
   */
  private inferSleep(): void {
    if (this.asleep || this.sleepGap.take() === null) return;
    this.fallAsleep();
    this.wake();
    this.inferredWakeAt = performance.now();
  }

  private wake(): void {
    this.asleep = false;
    for (const session of this.sessions.values()) {
      if (session.sleepsBeforeOpen < this.sleeps)
        this.settlingHosts.add(session.announcement.hostId);
    }
    if (this.settlingHosts.size === 0) return;
    this.runSettle(WAKE_SETTLE_MS);
  }

  /**
   * Holds what settles for `ms` more, then reports it. With nothing left to
   * settle, what was held while asleep goes out now.
   */
  private runSettle(ms: number): void {
    if (this.settlingHosts.size === 0 || ms <= 0) {
      this.endSettle();
      return;
    }
    const timer = setTimeout(() => {
      this.cancelSettle = null;
      this.endSettle();
    }, ms);
    this.cancelSettle = () => {
      clearTimeout(timer);
    };
  }

  /** Reports everything held, as observed and in order. */
  private endSettle(): void {
    this.settlingHosts.clear();
    for (const report of this.held.splice(0)) report.release();
  }

  /** The host answered after the wake: it no longer settles. */
  private settleHost(hostId: string): void {
    if (!this.settlingHosts.delete(hostId)) return;
    const own: HeldReport[] = [];
    const others: HeldReport[] = [];
    for (const report of this.held)
      (report.hostId === hostId ? own : others).push(report);
    this.held.splice(0, this.held.length, ...others);
    for (const report of own) report.settle();
    if (this.settlingHosts.size > 0) return;
    this.cancelSettle?.();
    this.cancelSettle = null;
  }

  // -------------------------------------------------------------- sessions

  sessionEstablished(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | null | undefined,
  ): void {
    // A session opening is the window awake, whether or not the wake signal
    // arrived: a missed one must not leave every later failure inert. A sleep
    // nothing reported is found first, so this session opens after it.
    this.inferSleep();
    this.noteResumed();
    const announcement = {
      hostId,
      transportKind,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
    };
    this.sessions.set(sessionId, {
      announcement,
      sleepsBeforeOpen: this.sleeps,
    });
    // The host is back, so the restart it announced is over - the same rule
    // the relay applies, and it agrees with the engine by construction, since
    // this very evidence drives `onHostProvedAlive` there. Flushing a stale
    // intent after the host proved itself alive would hold a HEALTHY host out
    // of selection for a full episode.
    this.retainedRestartIntents.delete(hostId);
    void this.options.client.reportEvidence({
      kind: "session",
      ...announcement,
      sessionId,
      transition: "established",
      at: this.options.now(),
    });
    // After the new session, so the host never reads as without one.
    this.settleHost(hostId);
  }

  /**
   * A loss seen asleep, or of a host that still settles, waits for the settle:
   * the session it ends was opened before the sleep. A sleep nothing reported
   * is found first, while the session still counts, so its host settles.
   */
  sessionLost(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.inferSleep();
    this.sessions.delete(sessionId);
    if (this.asleep || this.settlingHosts.has(hostId)) {
      this.settlingHosts.add(hostId);
      const report = (): void => {
        this.reportSessionLost(hostId, sessionId, transportKind);
      };
      this.held.push({
        hostId,
        absentParkId: null,
        release: report,
        settle: report,
      });
      return;
    }
    this.reportSessionLost(hostId, sessionId, transportKind);
  }

  private reportSessionLost(
    hostId: string,
    sessionId: string,
    transportKind: SelectionTransportKind,
  ): void {
    void this.options.client.reportEvidence({
      kind: "session",
      hostId,
      sessionId,
      transition: "lost",
      transportKind,
      at: this.options.now(),
    });
  }

  // ----------------------------------------------------------------- dials

  /** A dial that reached the host. Clears the host's death streak. */
  reportDialSuccess(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    hostInstanceId: string | undefined,
  ): void {
    void this.options.client.reportEvidence({
      kind: "dial",
      hostId,
      attemptId,
      outcome: "success",
      absentParkId: null,
      ...(hostInstanceId === undefined ? {} : { hostInstanceId }),
      transportKind,
      at: this.options.now(),
    });
  }

  /**
   * A dial the TRANSPORT terminally refused. One made asleep describes the
   * sleep and is inert; one about a host that still settles waits for the
   * settle (see {@link settlingHosts}).
   */
  reportDialRefusal(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.reportRefusal(hostId, attemptId, transportKind, null);
  }

  /**
   * A refusal the relay gave by saying it holds no leg for the host. Inert
   * under the same sleep rule as any refusal.
   */
  reportDialHostAbsent(
    hostId: string,
    attemptId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.reportRefusal(hostId, attemptId, transportKind, parkId);
  }

  /**
   * The relay connection that reported `hostId` absent is gone. Reported
   * whatever the window's sleep state: it withdraws an observation rather
   * than making one. Only when that observation is itself still held does
   * this wait behind it, so the two reach the authority in order.
   */
  reportHostAbsenceEnded(
    hostId: string,
    parkId: string,
    transportKind: SelectionTransportKind,
  ): void {
    const report = (): void => {
      void this.options.client.reportEvidence({
        kind: "host-absence-ended",
        hostId,
        parkId,
        transportKind,
        at: this.options.now(),
      });
    };
    if (
      this.held.some(
        (held) => held.hostId === hostId && held.absentParkId === parkId,
      )
    ) {
      this.held.push({
        hostId,
        absentParkId: null,
        release: report,
        settle: report,
      });
      return;
    }
    report();
  }

  private reportRefusal(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    absentParkId: string | null,
  ): void {
    const report = (): void => {
      void this.options.client.reportEvidence({
        kind: "dial",
        hostId,
        attemptId,
        outcome: "confirmed-refusal",
        absentParkId,
        transportKind,
        at: this.options.now(),
      });
    };
    this.reportFailure(hostId, attemptId, transportKind, absentParkId, report);
  }

  /**
   * A dial that ran out of time without an answer. Death evidence, under the
   * same sleep and settle rules as a refusal.
   */
  reportDialTimeout(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.reportFailure(hostId, attemptId, transportKind, null, () => {
      this.reportDial(hostId, attemptId, transportKind, "timeout");
    });
  }

  /**
   * A dial failure made asleep is inert: it describes the sleep. One about a
   * host that still settles is held; if the host answers after the wake, it
   * is reported inert, and otherwise as observed when the settle ends.
   */
  private reportFailure(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    absentParkId: string | null,
    report: () => void,
  ): void {
    const inert = (): void => {
      this.reportDial(hostId, attemptId, transportKind, "indeterminate");
    };
    this.inferSleep();
    if (this.asleep) {
      inert();
      return;
    }
    if (this.settlingHosts.has(hostId)) {
      this.held.push({ hostId, absentParkId, release: report, settle: inert });
      return;
    }
    report();
  }

  /**
   * An attempt that says nothing about the host - a liveness read that
   * failed, an attempt abandoned for unrelated reasons (the window slept, the
   * credential rotated mid-dial). Inert by contract: it never advances a
   * counter, and reporting it is still worth doing for diagnostics.
   */
  reportDialIndeterminate(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
  ): void {
    this.reportDial(hostId, attemptId, transportKind, "indeterminate");
  }

  // ------------------------------------------------------- compat / restart

  reportCompatVerdict(input: {
    readonly hostId: string;
    readonly probedOnSessionId: string | null;
    readonly hostVersion: string | null;
    readonly incompatibility: SelectionIncompatibility | null;
  }): void {
    const at = this.options.now();
    if (input.incompatibility === null) {
      void this.options.client.reportEvidence({
        kind: "compat",
        hostId: input.hostId,
        probedOnSessionId: input.probedOnSessionId,
        hostVersion: input.hostVersion,
        verdict: "compatible",
        incompatibility: null,
        at,
      });
      return;
    }
    void this.options.client.reportEvidence({
      kind: "compat",
      hostId: input.hostId,
      probedOnSessionId: input.probedOnSessionId,
      hostVersion: input.hostVersion,
      verdict: "incompatible",
      incompatibility: input.incompatibility,
      at,
    });
  }

  /**
   * A restart tombstone observed on the liveness plane (P1.4's producer).
   * `expiresAt` is the HOST's clock and is display-only - the authority
   * bounds the episode with its own ceiling.
   */
  reportRestartIntent(
    hostId: string,
    tombstoneId: string,
    expiresAt: number | null,
  ): void {
    const at = this.options.now();
    if (!this.current.attached) {
      // RETAINED, because the client would otherwise drop this on the floor:
      // evidence produced before the attach BEGINS is discarded outright
      // (`attachStarted` is still false), and that window is exactly where a
      // replayed tombstone lands - the composition root binds the relay to
      // this kernel and only then calls `start()`.
      //
      // Sessions already survive that window and it is worth being precise
      // about why, because it is the reason intents did not: a session is
      // recorded in `this.sessions` and the ATTACH INVENTORY is read from
      // there, so the inventory carries it across the boundary. An intent has
      // no such carrier, so it needs this one. Same class of
      // window-knowledge, same treatment.
      //
      // Latest-per-host, matching the relay's own retention bound: a newer
      // tombstone describes the restart actually in progress, and the engine
      // would ignore the older id as a duplicate episode anyway.
      this.retainedRestartIntents.set(hostId, { tombstoneId, expiresAt, at });
      return;
    }
    void this.options.client.reportEvidence({
      kind: "restart-intent",
      hostId,
      tombstoneId,
      expiresAt,
      at,
    });
  }

  reportFinalStop(hostId: string, hostInstanceId: string): void {
    const report: SelectionFinalStopEvidence = {
      kind: "final-stop",
      hostId,
      hostInstanceId,
      at: this.options.now(),
    };
    if (this.current.attached) {
      void this.options.client.reportEvidence(report);
    } else {
      this.pendingFinalStops.push(report);
    }
  }

  // ------------------------------------------------------------- internals

  private reportDial(
    hostId: string,
    attemptId: string,
    transportKind: SelectionTransportKind,
    outcome: "timeout" | "indeterminate",
  ): void {
    void this.options.client.reportEvidence({
      kind: "dial",
      hostId,
      attemptId,
      outcome,
      absentParkId: null,
      transportKind,
      at: this.options.now(),
    });
  }

  private inventory(): readonly LiveSessionAnnouncement[] {
    const announcements: LiveSessionAnnouncement[] = [];
    for (const [sessionId, session] of this.sessions) {
      announcements.push({ ...session.announcement, sessionId });
    }
    return announcements;
  }

  private attach(): Promise<SelectionAttachResult> {
    this.attachAttempt += 1;
    const attempt = this.attachAttempt;
    return this.options.client
      .attach(SELECTION_AUTHORITY_CONTRACT_VERSION, this.inventory())
      .then((result) => {
        if (this.disposed || attempt !== this.attachAttempt) {
          // A superseded attempt (a re-attach already started) or a kernel
          // that has since been torn down. Publishing here would put the
          // OUTGOING account's snapshot on screen after its wipe.
          this.options.log.debug("[selection-kernel] stale attach ignored", {
            ok: result.ok,
          });
          return result;
        }
        if (!result.ok) {
          // Every failure arm is terminal for that generation: `superseded`
          // means a newer load already owns the reporter, and
          // `version-mismatch` / `malformed-request` mean this bundle can
          // never attach with the seq it was issued. Recovery is a fresh load
          // (or the next `reattachRequired`), never a retry loop here.
          this.options.log.warn("[selection-kernel] attach refused", {
            kind: result.kind,
          });
          this.appliedSelectionRevision = -1;
          this.appliedLeasesRevision = -1;
          this.publish(DETACHED_SNAPSHOT);
          return result;
        }
        this.installSnapshot(result.snapshot);
        // FIRST THING after the attach lands, before any post-attach evidence
        // can race it: a tombstone describes a host that is ALREADY going
        // down, so anything that arrives after it should be interpreted
        // against the episode, not ahead of it.
        this.flushRetainedRestartIntents();
        for (const report of this.pendingFinalStops.splice(0)) {
          void this.options.client.reportEvidence(report);
        }
        return result;
      });
  }

  /**
   * Hands the authority the restart intents this window observed while it had
   * no accepted incarnation, and forgets them.
   *
   * CONSUMED, not re-announced - the semantics are "these were observed while
   * nobody could hear them; deliver them once", and a later attach must not
   * re-open a settled episode. A redundant delivery would be inert anyway
   * (the engine keys episodes on `(hostId, tombstoneId)` and a duplicate can
   * never extend one), which is also why no third dedup mechanism is added
   * here if the relay's own retention and this one ever overlap: the engine
   * already bounds a double delivery.
   *
   * BOUNDED BY AGE, on this kernel's own clock. A retained value needs its own
   * expiry: the only releases were a successful attach and a `sessionEstablished`
   * for the host, so a refused first attach (`superseded` by a rotation) kept
   * an intent for as long as the window stayed unattached and then delivered
   * it at the next attach - where the engine stamps a FRESH episode from its
   * `now`, opening a 60 s `restarting-expected` hold on a host that had been
   * up the whole time and never re-announced a session to this kernel. An
   * intent older than one episode length describes an outage the authority
   * has already finished bounding; it is dropped, not delivered.
   */
  private flushRetainedRestartIntents(): void {
    const retained = Array.from(this.retainedRestartIntents);
    this.retainedRestartIntents.clear();
    const now = this.options.now();
    for (const [hostId, intent] of retained) {
      if (now - intent.at > RESTART_INTENT_EPISODE_MS) continue;
      void this.options.client.reportEvidence({
        kind: "restart-intent",
        hostId,
        tombstoneId: intent.tombstoneId,
        expiresAt: intent.expiresAt,
        at: intent.at,
      });
    }
  }

  private applySelection(revision: number, change: SelectionChange): void {
    if (revision <= this.appliedSelectionRevision) return;
    this.appliedSelectionRevision = revision;
    this.publish({
      attached: true,
      ...(change.departedHostIds === undefined
        ? {}
        : { departedHostIds: change.departedHostIds }),
      ...(change.returnWatchHostIds === undefined
        ? {}
        : { returnWatchHostIds: change.returnWatchHostIds }),
      ...(change.fleetMembership === undefined
        ? {}
        : { fleetMembership: change.fleetMembership }),
      preferredHostId: change.preferredHostId,
      targetHostId: change.targetHostId,
      effectiveHostId: change.effectiveHostId,
      ...normalizeSelectionServing(
        change.effectiveHostId,
        change.servingPeer,
        change.noPeerPresentation,
      ),
      leases: this.current.leases,
      selectionRevision: revision,
    });
  }

  private applyLeases(
    revision: number,
    leases: readonly HostLeaseSnapshot[],
  ): void {
    if (revision <= this.appliedLeasesRevision) return;
    this.appliedLeasesRevision = revision;
    this.publish({ ...this.current, leases });
  }

  /**
   * Merges the accepted attach snapshot into every slice nothing newer has
   * already superseded, then publishes ONCE. A slice already carrying a
   * higher revision keeps its value; a slice still below the snapshot takes
   * the snapshot's. `attached` latches either way - it is a fact about this
   * kernel's claim, not about authority state.
   */
  private installSnapshot(snapshot: SelectionAuthoritySnapshot): void {
    const selectionIsFresher =
      this.appliedSelectionRevision < snapshot.revision;
    const leasesAreFresher = this.appliedLeasesRevision < snapshot.revision;
    if (selectionIsFresher) this.appliedSelectionRevision = snapshot.revision;
    if (leasesAreFresher) this.appliedLeasesRevision = snapshot.revision;
    const departedHostIds = selectionIsFresher
      ? snapshot.departedHostIds
      : this.current.departedHostIds;
    const returnWatchHostIds = selectionIsFresher
      ? snapshot.returnWatchHostIds
      : this.current.returnWatchHostIds;
    const fleetMembership = selectionIsFresher
      ? snapshot.fleetMembership
      : this.current.fleetMembership;
    this.publish({
      attached: true,
      ...(departedHostIds === undefined ? {} : { departedHostIds }),
      ...(returnWatchHostIds === undefined ? {} : { returnWatchHostIds }),
      ...(fleetMembership === undefined ? {} : { fleetMembership }),
      preferredHostId: selectionIsFresher
        ? snapshot.preferredHostId
        : this.current.preferredHostId,
      targetHostId: selectionIsFresher
        ? snapshot.targetHostId
        : this.current.targetHostId,
      effectiveHostId: selectionIsFresher
        ? snapshot.effectiveHostId
        : this.current.effectiveHostId,
      ...(selectionIsFresher
        ? normalizeSelectionServing(
            snapshot.effectiveHostId,
            snapshot.servingPeer,
            snapshot.noPeerPresentation,
          )
        : {
            servingPeer: this.current.servingPeer,
            noPeerPresentation: this.current.noPeerPresentation,
          }),
      leases: leasesAreFresher ? snapshot.leases : this.current.leases,
      selectionRevision: this.appliedSelectionRevision,
    });
  }

  private publish(snapshot: SelectionKernelSnapshot): void {
    this.current = snapshot;
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(snapshot);
      } catch (error: unknown) {
        this.options.log.warn("[selection-kernel] listener threw", {
          error: String(error),
        });
      }
    }
  }
}
