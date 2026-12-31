import type {
  HostBusyBreakdown,
  HostStatusUpdateOperation,
  HostStatusUpdateProgress,
  HostUpdateTransactionCapability,
} from "@traycer/protocol/host/status/index";
import {
  isTerminalPhase,
  HOST_UPDATE_REFUSES_RPC_CODE,
  type HostUpdateAttemptPhase,
  type HostUpdateTrigger,
} from "@traycer/protocol/config/host-update-attempt";
import type { LocalAttemptLiveness } from "@traycer-clients/shared/platform/runner-host";
import type { LegacyUpdateFacts } from "@/lib/host/fleet-update/legacy-update-facts";

/**
 * The pure projection every update surface reads — landing banner, Settings
 * selector badge, and selected-host Overview all derive from this one function,
 * so the three cannot disagree about what a host is doing.
 *
 * Nothing here reads a clock, a query, or a store: the caller supplies the
 * observation and `nowMs`. That is what makes the staleness rules testable
 * without fake timers and what keeps the same input rendering the same view on
 * every surface.
 *
 * THE RULE THIS MODULE EXISTS TO ENFORCE, stated once because every arm below
 * is a consequence of it: **absence of evidence is never evidence of absence.**
 * A peer that said nothing, a poll that did not come back, and a record that
 * could not be read are three different kinds of "we do not know", and none of
 * them may render as "no update is running" or as "the update failed".
 */

/** Where an observation came from. Presentation and telemetry only. */
export type FleetUpdateSource =
  /** This computer's own host, over the local runner/host path. */
  | "local"
  /** The Settings-scoped host, over its own live connection. */
  | "selected"
  /** A remote row read over a BORROWED ready session — never a dial. */
  | "borrowed"
  /** Directory/registry coarse state only; no live read happened. */
  | "registry";

/**
 * One `host.status` read, stamped with client-local freshness.
 *
 * `observedAtMs` / `freshUntilMs` are **presentation only** and must never
 * order attempt state — that is `attemptId + generation + sequence`, which is
 * why no timestamp crosses the wire at all. Two clients with skewed clocks have
 * to be unable to disagree about which attempt is newer; stamping locally on
 * receipt keeps the freshness question (a local one) away from the ordering
 * question (a distributed one).
 */
export interface FleetUpdateWireObservation {
  readonly hostId: string;
  readonly source: FleetUpdateSource;
  readonly observedAtMs: number;
  /** After this instant the read is stale and projects `unknown`. */
  readonly freshUntilMs: number;
  /**
   * `null` means the PEER did not report — it is pre-`host.status@1.3`. It does
   * NOT mean "no update": see {@link projectFleetUpdateView}'s `unknown` arm.
   */
  readonly operation: HostStatusUpdateOperation | null;
  /**
   * The version the host is RUNNING, from `host.status`'s `hostVersion` — the
   * SAME read that produced {@link operation}.
   *
   * That sameness is the whole value of carrying it here rather than letting a
   * consumer join a version from some other query: the one question it answers
   * is "is the machine already serving what this attempt was trying to
   * install", and pairing a version from one instant with a phase from another
   * would answer it about two different moments. Identical discipline to
   * `busySessionCount`'s note in the wire contract.
   *
   * Non-nullable because `hostVersion` is required at every `host.status`
   * minor from @1.0 — there is no peer that answers a status without one, so a
   * `null` arm here would be an unreachable branch inviting a fabricated
   * default.
   */
  readonly runningVersion: string;
  /** `null` = peer did not say. Every transaction gate fails closed on it. */
  readonly transaction: HostUpdateTransactionCapability | null;
  /**
   * The released two-state marker (`host.status@1.1`'s `updateProgress`),
   * carried BESIDE the attempt rather than folded into it.
   *
   * It is the only update signal the shipped legacy path emits: `traycer host
   * update` writes `update-progress.json` around download → swap → restart →
   * health probe and never a schema-v2 attempt record while the executor
   * cohort is shadow-disabled. A @1.3 host running that path answers
   * `updateOperation: {kind:"none"}` (it read the record; there is none) AND
   * `updateProgress: {state:"updating"}` at the same time, and only this field
   * lets the projector tell that host apart from a genuinely quiet one.
   *
   * `null` when the peer reported nothing in that field.
   */
  readonly coarseProgress: HostStatusUpdateProgress | null;
  /**
   * What the install and staged RECORDS say about a parked legacy update
   * (`legacy-update-facts.ts`), derived by the caller from
   * `host.getInstallationInfo` beside this same `host.status` read.
   *
   * The legacy updater WITHDRAWS its marker when a busy host makes it stop, so
   * for the two parks it can leave behind — bytes installed but not running,
   * bytes staged and waiting — the coarse field says nothing and these facts
   * are the only signal. Consulted after the coarse marker and before `idle`.
   *
   * `null` when the caller had no installation read to derive from: the
   * borrowed fleet leg, the landing banner (which keeps its own desktop-status
   * debt arm), and a surface whose installation query has not answered. Like
   * every other `null` on this record it means "not observed", never "no
   * park".
   */
  readonly legacyFacts: LegacyUpdateFacts | null;
}

/**
 * Evidence available from local disk while the host is down.
 *
 * ## Why this is a second arm rather than a synthesized `operation`
 *
 * A failed record can supply a cause, but cannot establish current execution,
 * progress or busy counts. Liveness requires an independent holder probe.
 *
 * ## What it is NOT
 *
 * A fresh status read outranks a record because the host can report its
 * current state ({@link preferLiveOverRecord}).
 */
export interface FleetUpdateRecordObservation {
  readonly hostId: string;
  /** Discriminant. Never one of {@link FleetUpdateSource} — no live read happened. */
  readonly source: "durable-record";
  readonly observedAtMs: number;
  readonly attemptId: string;
  readonly targetVersion: string;
  /** The phase the record names, already narrowed at the read boundary. */
  readonly phase: HostUpdateAttemptPhase;
  /**
   * The cause a `failed` record carries, `null` on every other phase. The
   * record is the only evidence of it once the host is down, so the retained
   * `failed` view carries it the way the stale coarse marker's does.
   */
  readonly errorMessage: string | null;
  readonly errorCode: string | null;
  /**
   * What the READER's own holder probe established (D13), never something
   * derived from the record's contents.
   *
   * This is the one fact the record cannot supply about itself: a file saying
   * `restarting` proves an executor once wrote that, never that one is still
   * carrying it. `live` is minted only from a `holder-live` probe whose record
   * identity was unchanged across a bracketing re-read; `interrupted` and
   * `unknown` are conclusions this projector keeps OUTSIDE the lifecycle gate.
   */
  readonly liveness: LocalAttemptLiveness;
  /**
   * The PROBER's clock at the probe that produced {@link liveness}, or `null`
   * when no probe ran (parked and terminal records are never probed).
   *
   * A positive proof has to be allowed to expire, which is why this travels
   * beside the verdict rather than being folded into it. The controller query
   * that carries these facts keeps its last value indefinitely
   * (`staleTime: Infinity`) and the publisher stops publishing when its read
   * fails, so `live` with no deadline would hold a lifecycle gate open forever
   * on a payload nothing is refreshing.
   */
  readonly livenessObservedAtMs: number | null;
  /**
   * The record's OWN last-write timestamp (ISO 8601), as the record states it.
   *
   * Ordering-only, and only across DIFFERENT attempts — see
   * {@link preferLiveOverRecord}. Not a freshness signal: how old the record is
   * says nothing about whether anything is still working on it.
   */
  readonly updatedAt: string;
  /**
   * The record's position, which is what orders two observations of the SAME
   * attempt. Monotone per attempt by the writer's construction, and — unlike
   * any timestamp — comparable across the two readers (the host's observer and
   * this machine's own read) without trusting either one's clock.
   */
  readonly generation: number;
  readonly sequence: number;
}

/**
 * How long a POSITIVE holder probe may still be presented as proof (D13).
 *
 * Five seconds: comfortably above the 750 ms cadence a live record is
 * published at, so an ordinary publication always renews the proof before it
 * lapses, and short enough that a publisher which has stopped publishing
 * cannot hold the lifecycle gate for more than one blink.
 *
 * Measured against a clock that TICKS on its own — never against the last
 * `host.status` success, which stops advancing exactly when the host goes
 * down, which is precisely when this proof is load-bearing.
 */
export const LOCAL_LIVENESS_PROOF_MS = 5_000;

/**
 * How far a probe stamp may sit in this reader's FUTURE before it stops
 * counting as proof.
 *
 * The rule D13 states is `0 ≤ nowMs - livenessObservedAtMs`, and a strict `0`
 * would be wrong here for a reason that has nothing to do with clocks
 * disagreeing: `nowMs` comes from a one-second renderer tick, so it lags real
 * time by up to that interval, while the stamp is written at the instant of
 * the probe. A record published 200 ms after the last tick therefore carries a
 * stamp "ahead" of `nowMs` every single time — refusing it would reject
 * exactly the freshest proofs.
 *
 * So the lower bound is one tick's worth of slack, which is what the
 * quantisation can produce and nothing more. A real backward wall-clock step —
 * the `lock.ts` TTL pitfall this bound exists for — moves the clock by seconds
 * or minutes and is still refused.
 */
export const LOCAL_LIVENESS_CLOCK_SLACK_MS = 1_000;

/**
 * The two instants the local (wire + record) projection is evaluated against.
 *
 * They are separate because the two legs measure different things and one
 * clock cannot answer both. Passing the same value for both is a legitimate
 * thing for a test to do, but a production call site that does it has a bug in
 * one leg or the other — see {@link preferLiveOverRecord} for which.
 */
export interface LocalUpdateClock {
  /**
   * The instant the WIRE read was taken at (the query's `dataUpdatedAt`).
   *
   * A healthy read must be fresh by construction, because its deadline was
   * derived from this same instant plus the query's health. Anything that
   * advances independently turns "the round trip was slow" into "the host
   * stopped reporting", which is a different and much louder claim.
   */
  readonly wireNowMs: number;
  /**
   * A clock that TICKS, for the RECORD leg alone.
   *
   * The record's proof expires on its own, and every timestamp attached to the
   * record stops advancing in exactly the situation the record is read in — so
   * only a clock nobody has to refresh can retire it.
   */
  readonly recordNowMs: number;
}

/**
 * Everything the projector accepts.
 *
 * Discriminated on `source`, and the record arm's literal is deliberately
 * OUTSIDE `FleetUpdateSource` so the two can never be confused by a widening
 * of that union — a new live source is still a live source, and adding one
 * must not silently make it record-derived.
 */
export type FleetUpdateObservation =
  | FleetUpdateWireObservation
  | FleetUpdateRecordObservation;

/** Narrowing helper, so no consumer re-derives the discriminant test. */
export function isRecordObservation(
  observation: FleetUpdateObservation,
): observation is FleetUpdateRecordObservation {
  return observation.source === "durable-record";
}

/**
 * Measured progress, with the three quantities kept INDEPENDENT because the
 * wire makes them independent: `percent`, `bytes` and `totalBytes` are each
 * separately nullable, and a host that streams an unsized body reports bytes
 * with no percentage at all.
 */
export type FleetUpdateProgress =
  | { readonly kind: "none" }
  /**
   * Running, and the host cannot express it as a fraction. The BAR renders
   * indeterminate; any counters here are still true and still rendered.
   */
  | {
      readonly kind: "indeterminate";
      readonly bytes: number | null;
      readonly totalBytes: number | null;
    }
  | {
      readonly kind: "determinate";
      readonly percent: number;
      readonly bytes: number | null;
      readonly totalBytes: number | null;
    };

export type FleetUpdateViewKind =
  /**
   * We do not know. Covers a pre-1.3 peer, a stale or missing poll, and a lost
   * session. NEVER collapses into `idle` or `failed`.
   */
  | "unknown"
  /** Read cleanly; this host has no attempt. */
  | "idle"
  /**
   * An update is in flight and the host can say nothing finer than that. The
   * legacy `traycer host update` path reports through the coarse
   * `updateProgress` marker alone, which has no phase, no target and no
   * percentage — so this kind exists for exactly that signal, and a surface
   * renders it as a generic, indeterminate "Updating host". A live phase from
   * the attempt record always outranks it.
   */
  | "updating"
  | "downloading"
  | "preparing"
  | "applying"
  | "waiting-for-work"
  | "waiting-to-activate"
  | "restarting"
  | "reconnecting"
  | "verifying"
  | "complete"
  | "failed"
  /**
   * Treat interrupted verification with the target running as success.
   * The CLI verifies installed and running versions on the intended host
   * before writing completion. A rejected or non-durable write can leave the
   * record open without a failure stamp. The next update run reconciles it.
   * No lifecycle gate or fast poll is needed for bookkeeping.
   */
  | "finalizing-record"
  /**
   * The host came up and ANSWERED — with a refusal. Bytes are installed at the
   * target, the process is serving, and it rejected the CLI's authenticated
   * check, so verification never completed. Two consecutive UNAUTHORIZED or
   * FORBIDDEN responses end verification with host-refuses-rpc. The host
   * answered, but verification did not establish success.
   *
   * Diagnostic and repairable, like `unavailable`, and carries that kind's
   * affordance set rather than the failure arm's.
   */
  | "verification-refused"
  /** Fail-closed record evidence. Diagnostic and repairable, NOT a failure. */
  | "unavailable";

/**
 * WHERE in an attempt's history an observation sat — the two thirds of the
 * ordering key that are not the attempt's id.
 *
 * An attempt can advance and park again under the same ID. Bind dispatch to
 * the generation and sequence the user saw, keeping the ID separate to avoid
 * storing it twice.
 */
export interface FleetUpdateAttemptPosition {
  readonly generation: number;
  readonly sequence: number;
}

/**
 * The one place this pair is minted, so the two observation legs and the
 * staleness comparison cannot drift into three spellings of it.
 */
function attemptPositionOf(source: FleetUpdateAttemptPosition): {
  readonly generation: number;
  readonly sequence: number;
} {
  return { generation: source.generation, sequence: source.sequence };
}

export interface FleetUpdateView {
  readonly kind: FleetUpdateViewKind;
  /** The attempt this view describes, when there is one to name. */
  readonly attemptId: string | null;
  /**
   * Which position of {@link FleetUpdateView.attemptId} this view describes.
   *
   * `null` exactly when `attemptId` is: a view with no attempt has no position
   * in one. The two are set together at every site that builds a view, which is
   * what a consumer reading both is entitled to assume.
   */
  readonly attemptPosition: FleetUpdateAttemptPosition | null;
  readonly targetVersion: string | null;
  readonly progress: FleetUpdateProgress;
  /**
   * True when the view describes evidence we could not refresh — a stale poll,
   * or a live phase whose liveness the host could not establish.
   *
   * Surfaces MUST qualify a view carrying this ("last seen …") rather than
   * presenting it as current. It is deliberately separate from `kind`: a
   * `downloading` that has gone stale is still the last thing we knew, and
   * throwing that away would replace a qualified truth with nothing.
   */
  readonly qualified: boolean;
  /**
   * The phase we last actually OBSERVED, when `kind` has since decayed to
   * `unknown` — and `null` in every other case.
   *
   * A non-null lastKnownKind requires kind === "unknown". Lifecycle gates
   * and polling use the current kind. Polling also checks qualified. A
   * retained phase must never block recovery or trigger fast polling.
   *
   * Surfaces MUST qualify it explicitly ("last seen …"). Rendering it bare is
   * indistinguishable from claiming it is current.
   */
  readonly lastKnownKind: FleetUpdateViewKind | null;
  /** When {@link lastKnownKind} was observed. `null` whenever that is. */
  readonly lastObservedAtMs: number | null;
  /**
   * Live work blocking the update, from the SAME read as the phase. `null`
   * means the host did not report a count — never a fabricated zero.
   *
   * Non-null with a positive count is what entitles a surface to show
   * **Force restart…**.
   */
  readonly blockingSessionCount: number | null;
  readonly blockingBreakdown: HostBusyBreakdown | null;
  /** Phase-specific cause, for the `failed` arm only. */
  readonly errorMessage: string | null;
  /** Machine-readable failure code, when the attempt reported one. */
  readonly errorCode: string | null;
  /** Who started the attempt, or `null` where no live attempt says so. */
  readonly trigger: HostUpdateTrigger | null;
}

/**
 * "We know nothing", as a value.
 *
 * Exported so no caller has to hand-write this literal. Two already did, and a
 * hand-written copy is a maintenance trap with a delay fuse: adding
 * `lastKnownKind`/`lastObservedAtMs` to {@link FleetUpdateView} would have
 * broken each copy in a different file, and the tempting fix at each site is to
 * paste the missing fields rather than to notice there should only ever have
 * been one of these.
 */
export const UNKNOWN_FLEET_UPDATE_VIEW: FleetUpdateView = {
  kind: "unknown",
  attemptId: null,
  attemptPosition: null,
  targetVersion: null,
  progress: { kind: "none" },
  qualified: true,
  lastKnownKind: null,
  lastObservedAtMs: null,
  blockingSessionCount: null,
  blockingBreakdown: null,
  errorMessage: null,
  errorCode: null,
  trigger: null,
};

export interface FleetUpdateViewInput {
  /** `null` when nothing has been observed for this host yet. */
  readonly observation: FleetUpdateObservation | null;
  readonly nowMs: number;
  /**
   * Whether this client currently has a live route to the host.
   *
   * Used for exactly one thing: telling `restarting` from `reconnecting`. The
   * host says `restarting` — that is its phase — and a client that has since
   * lost the connection is the only party that can observe the *reconnect*
   * half. A client that never saw the restart shows generic offline/unknown
   * instead, which is the accepted cost of having no cloud progress journal.
   */
  readonly connected: boolean;
}

/**
 * Projects an observation into the one view every surface renders from.
 *
 * Missing observations yield unknown. The record path has its own liveness
 * rules. For null and none, check coarse progress before legacy parks.
 * With neither signal, a fresh none yields idle and null stays unknown.
 *
 * Stale wire phases become last-seen history. Unavailable records remain
 * visible for repair. Nonfailed terminal attempts yield to outstanding parks.
 * For fresh attempts, check refusal and liveness before trusting the phase.
 */
export function projectFleetUpdateView(
  input: FleetUpdateViewInput,
): FleetUpdateView {
  const { observation, nowMs } = input;
  if (observation === null) {
    return UNKNOWN_FLEET_UPDATE_VIEW;
  }

  // A record alone cannot prove progress. Only a fresh holder probe can
  // establish a live restart. Retain other phases from the disconnected
  // perspective so a last-seen restart reads as reconnecting.
  if (isRecordObservation(observation)) {
    return recordObservationView(observation, nowMs);
  }

  const stale = nowMs > observation.freshUntilMs;
  const operation = observation.operation;

  // Keep null separate from none. A pre-@1.3 host cannot report attempts
  // and may remain on that version indefinitely under manual updates.
  // Only none confirms the host looked and found no attempt.
  if (operation === null) {
    // The @1.1 progress marker can still report a legacy update or failure.
    const coarseView = coarseProgressView(observation, stale);
    if (coarseView !== null) return coarseView;
    // Same order as the `none` arm below: a park the RECORDS describe is
    // rendered for this cohort too, because a pre-@1.3 host's legacy updater
    // parks in exactly the same way as a current one's.
    const parkedView = legacyFactsView(observation, stale);
    if (parkedView !== null) return parkedView;
    return UNKNOWN_FLEET_UPDATE_VIEW;
  }

  if (operation.kind === "none") {
    // The legacy updater can report progress without writing an attempt.
    // Check its marker first so neither work nor failure is hidden.
    const coarseView = coarseProgressView(observation, stale);
    if (coarseView !== null) return coarseView;
    // Busy hosts can lose the marker while installation or staging records
    // still show work awaiting a restart or idle time.
    const parkedView = legacyFactsView(observation, stale);
    if (parkedView !== null) return parkedView;
    // A stale read of a quiet host is still unknown rather than idle: the
    // absence of an attempt was true when we looked, and we have since stopped
    // looking. Claiming "up to date" from a reading we cannot refresh is the
    // same class of error as claiming an update is running from one.
    //
    // The retained phase is `idle` because that IS what we last saw, and the
    // offline row in the experience contract wants exactly that ("last known
    // version; live update state unknown"). Whether a surface says so is the
    // surface's call — this layer's job is not to throw the fact away.
    if (stale) {
      return {
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        lastKnownKind: "idle",
        lastObservedAtMs: observation.observedAtMs,
      };
    }
    return { ...UNKNOWN_FLEET_UPDATE_VIEW, kind: "idle", qualified: false };
  }

  if (operation.kind === "unavailable") {
    // Deliberately NOT downgraded by staleness. This is a durable fact about a
    // file on that host, not a live reading: a corrupt record does not repair
    // itself because our poll lapsed, and hiding it behind `unknown` would take
    // the repair path off the screen.
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      kind: "unavailable",
      qualified: stale,
    };
  }

  return attemptOperationView({
    operation,
    observation,
    stale,
    connected: input.connected,
  });
}

/**
 * What the DURABLE RECORD projects on its own (D13).
 *
 * Two arms, and the split is exactly the difference between evidence and
 * inference:
 *
 *  - **`restarting` with a FRESH positive holder probe** projects the live
 *    `restarting` kind — indeterminate bar, lifecycle gate held, exactly as a
 *    live wire `restarting` does. Nothing is invented: the probe read the
 *    sibling lock's holder and found it alive, which is the same join the
 *    host's own observer performs, and this is the one window in which no host
 *    exists to perform it. `connected` is not consulted (the wire arm's
 *    restarting/reconnecting split is about whether OUR connection survived
 *    the restart; here the executor's liveness is the observed fact, and it is
 *    observed locally).
 *
 *  - **everything else** keeps the qualified-stale shape it has always had:
 *    `kind: "unknown"` with the phase retained as `lastKnownKind`, so a
 *    surface says "last seen preparing v2.0.0" and every gate and cadence
 *    decision — all of which read `kind` — treats this host as one we know
 *    nothing current about. `interrupted` and `unknown` liveness land here, and
 *    so does a `live` verdict whose proof has aged out, stepped backward, or
 *    arrived without a usable stamp.
 *
 * On expiry the observation does NOT disappear: it returns to the second arm,
 * keeping its last-seen history while the gate releases.
 */
function recordObservationView(
  observation: FleetUpdateRecordObservation,
  nowMs: number,
): FleetUpdateView {
  const identity = {
    attemptId: observation.attemptId,
    attemptPosition: attemptPositionOf(observation),
    targetVersion: observation.targetVersion,
  };
  if (
    observation.phase === "restarting" &&
    localLivenessProofHolds(observation, nowMs)
  ) {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      ...identity,
      kind: "restarting",
      // Indeterminate, never `none`: a restart is motion with nothing to
      // measure, and the wire's own `restarting` frame draws the same bar.
      progress: { kind: "indeterminate", bytes: null, totalBytes: null },
      qualified: false,
    };
  }
  return {
    ...UNKNOWN_FLEET_UPDATE_VIEW,
    ...identity,
    lastKnownKind: phaseKind(observation.phase, false),
    lastObservedAtMs: observation.observedAtMs,
    // Same slot the stale coarse marker fills: a retained `failed` with its
    // cause, so the host-down window can say WHY, not only that it failed.
    errorMessage: observation.errorMessage,
    errorCode: observation.errorCode,
  };
}

/**
 * Whether a positive holder probe may still be presented as proof.
 *
 * Three ways to fail, all of them projecting `unknown` rather than a phase:
 * the verdict was never `live`; the stamp is absent or not a finite instant
 * (nothing to age it against — refusing beats guessing); or the age is outside
 * `[-LOCAL_LIVENESS_CLOCK_SLACK_MS, LOCAL_LIVENESS_PROOF_MS]`.
 *
 * The lower bound is the half worth stating. A cached positive that never
 * expires is the defect this whole mechanism exists for, and a wall-clock step
 * BACKWARD is how a bounded proof silently becomes an unbounded one — the same
 * pitfall the attempt lock's TTL already guards. Ageing a stamp against a clock
 * that has moved backward produces a negative age, which reads as "even fresher
 * than new" to any check that only looks at the upper bound.
 */
function localLivenessProofHolds(
  observation: FleetUpdateRecordObservation,
  nowMs: number,
): boolean {
  if (observation.liveness !== "live") return false;
  const observedAtMs = observation.livenessObservedAtMs;
  if (observedAtMs === null) return false;
  if (!Number.isFinite(observedAtMs) || !Number.isFinite(nowMs)) return false;
  const ageMs = nowMs - observedAtMs;
  return (
    ageMs >= -LOCAL_LIVENESS_CLOCK_SLACK_MS && ageMs <= LOCAL_LIVENESS_PROOF_MS
  );
}

/**
 * What the coarse `updateProgress` marker says, as a view kind — or `null`
 * when it says nothing, which is the only case that may fall through to `idle`.
 *
 * `updating` is the marker's whole vocabulary for "in flight": the legacy
 * updater sets it before the download and clears it after the post-restart
 * health probe, so it covers every phase without naming one. `failed` carries
 * the cause the updater terminated the marker with — the health-check failure
 * that used to be invisible on a @1.3 peer, because the Overview only read the
 * coarse field for peers that could not report an attempt.
 */
function coarseProgressView(
  observation: FleetUpdateWireObservation,
  stale: boolean,
): FleetUpdateView | null {
  const coarse = coarseKind(observation.coarseProgress);
  if (coarse === null) return null;
  if (stale) {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      lastKnownKind: coarse.kind,
      lastObservedAtMs: observation.observedAtMs,
      errorMessage: coarse.errorMessage,
      errorCode: null,
    };
  }
  return {
    ...UNKNOWN_FLEET_UPDATE_VIEW,
    kind: coarse.kind,
    qualified: false,
    // Indeterminate, never `none`: the marker proves motion and nothing
    // about how far along it is, and a surface draws that as a moving bar
    // rather than as an operation with no progress to show.
    progress:
      coarse.kind === "updating"
        ? { kind: "indeterminate", bytes: null, totalBytes: null }
        : { kind: "none" },
    errorMessage: coarse.errorMessage,
    errorCode: null,
  };
}

/**
 * The view a parked legacy update projects from the RECORDS, or `null` when
 * the caller derived no park (or had nothing to derive from).
 *
 * The two kinds already exist for the schema-v2 attempt's own parks and carry
 * exactly the right copy, gates and cadence: `waiting-to-activate` ("Update
 * installed — restart host to finish") and `waiting-for-work` ("Update
 * waits for N sessions to finish", with **Force** when the count is
 * positive). Neither holds the lifecycle gate nor earns the fast poll — a park
 * can sit for days, and the restart it waits for must stay pressable.
 *
 * Debt outranks the staged wait when both hold (rc.3 installed, rc.4 staged,
 * rc.2 running and busy): the restart is the smaller, always-available step,
 * and the stage is applied by the next run once the host is idle anyway.
 *
 * Consulted AFTER the coarse marker on purpose. A live `updating` means an
 * updater is working right now and its park, if any, is still ahead of it; a
 * retained `failed` is real evidence about the last run that a derived park
 * must not paper over — the Overview keeps the failure text and offers
 * Restart from the debt fact directly, off the view kind.
 */
function legacyPark(facts: LegacyUpdateFacts): {
  readonly kind: "waiting-to-activate" | "waiting-for-work";
  readonly targetVersion: string;
  readonly blockingSessionCount: number | null;
} | null {
  if (facts.activationDebt !== null) {
    return {
      kind: "waiting-to-activate",
      targetVersion: facts.activationDebt.installedVersion,
      blockingSessionCount: null,
    };
  }
  if (facts.stagedWait !== null) {
    return {
      kind: "waiting-for-work",
      targetVersion: facts.stagedWait.stagedVersion,
      blockingSessionCount: facts.stagedWait.blockingSessionCount,
    };
  }
  return null;
}

function legacyFactsView(
  observation: FleetUpdateWireObservation,
  stale: boolean,
): FleetUpdateView | null {
  const facts = observation.legacyFacts;
  if (facts === null) return null;
  const park = legacyPark(facts);
  if (park === null) return null;
  if (stale) {
    return {
      ...UNKNOWN_FLEET_UPDATE_VIEW,
      targetVersion: park.targetVersion,
      lastKnownKind: park.kind,
      lastObservedAtMs: observation.observedAtMs,
    };
  }
  return {
    ...UNKNOWN_FLEET_UPDATE_VIEW,
    kind: park.kind,
    targetVersion: park.targetVersion,
    blockingSessionCount: park.blockingSessionCount,
    qualified: false,
  };
}

/**
 * Project the host's attempt using its freshness and liveness evidence.
 */
function attemptOperationView(input: {
  readonly operation: Extract<HostStatusUpdateOperation, { kind: "attempt" }>;
  readonly observation: FleetUpdateWireObservation;
  readonly stale: boolean;
  readonly connected: boolean;
}): FleetUpdateView {
  const { operation, observation, stale } = input;
  // A completed or superseded attempt may leave installed bytes awaiting a
  // restart or staged bytes awaiting idle time. Check both parks here because
  // the host may still report the terminal attempt. Preserve failed attempts
  // for their cause and keep the original outcome when neither park applies.
  //
  // Installation and status reads age separately. Even if installation data
  // is current, legacyFactsView retains only the last-seen park on stale
  // status, just as it does for an explicit none.
  if (isTerminalPhase(operation.phase) && operation.phase !== "failed") {
    const parkedView = legacyFactsView(observation, stale);
    if (parkedView !== null) return parkedView;
  }

  const base = {
    attemptId: operation.attemptId,
    attemptPosition: attemptPositionOf(operation),
    targetVersion: operation.targetVersion,
    progress: projectProgress(operation),
    blockingSessionCount: operation.busySessionCount,
    blockingBreakdown: operation.busyBreakdown,
    errorMessage: operation.error?.message ?? null,
    errorCode: operation.error?.code ?? null,
    trigger: operation.trigger,
  } satisfies Omit<
    FleetUpdateView,
    "kind" | "qualified" | "lastKnownKind" | "lastObservedAtMs"
  >;
  const noRetainedPhase = {
    lastKnownKind: null,
    lastObservedAtMs: null,
  } satisfies Pick<FleetUpdateView, "lastKnownKind" | "lastObservedAtMs">;

  if (stale) {
    return {
      ...base,
      kind: "unknown",
      qualified: true,
      // Keep the observed success after expiry; the record's verifying phase
      // alone loses the running-version evidence from the same status read.
      lastKnownKind: concludesAsFinalizingRecord(operation, observation)
        ? "finalizing-record"
        : phaseKind(operation.phase, input.connected),
      lastObservedAtMs: observation.observedAtMs,
    };
  }

  // A recorded refusal means verification never finished. Check it before
  // inferring success from state, even if the eligible phases change.
  if (refusesAuthenticatedCheck(operation)) {
    return {
      ...base,
      ...noRetainedPhase,
      kind: "verification-refused",
      qualified: false,
    };
  }

  // Liveness is the host's read-side conclusion joining the attempt lock's
  // holder, and a client cannot re-derive it — so it outranks the phase.
  if (operation.liveness === "interrupted") {
    // An unwritable record cannot carry a failure code. Both a rejected
    // completion and a durability failure can leave verification open. Use
    // the running version and phase from one status read to distinguish
    // bookkeeping from a genuine interruption.
    if (concludesAsFinalizingRecord(operation, observation)) {
      return {
        ...base,
        ...noRetainedPhase,
        kind: "finalizing-record",
        qualified: false,
        // No cause to show: nothing failed. The `errorMessage` slot is for the
        // `failed` arm, and carrying a refusal reason here would put a red
        // sentence's worth of alarm into a success card.
        errorMessage: null,
        errorCode: null,
      };
    }
    // The ONLY route to `failed` that the phase alone does not carry: a
    // non-terminal, non-parked attempt with positive proof its executor is
    // gone. `indeterminate` deliberately does not reach here.
    return {
      ...base,
      ...noRetainedPhase,
      kind: "failed",
      qualified: false,
      errorMessage: base.errorMessage ?? "The update was interrupted.",
    };
  }

  const view = {
    ...base,
    ...noRetainedPhase,
    kind: phaseKind(operation.phase, input.connected),
  };
  // `indeterminate` means the host could not establish whether the executor is
  // alive. The phase is still the best thing we have, so it is shown — and
  // qualified, so no surface presents it as confirmed-live.
  //
  // No retained phase here even though this view IS qualified: `kind` is the
  // live phase, so there is nothing in the past that `kind` is not already
  // saying. `lastKnownKind` is populated only where `kind` decayed to
  // `unknown` — that is the invariant the field's doc states.
  return { ...view, qualified: operation.liveness === "indeterminate" };
}

/**
 * The phases from which a dead executor may still have LANDED the update.
 *
 * Exactly one, and the narrowness is the point. `verifying` is the only phase
 * an executor can be in after the bytes are committed and the new host has been
 * proven healthy — it is the phase the CLI writes before its evidence loop, and
 * the completion write is the very next thing that happens after that loop
 * breaks. Every earlier phase (`downloading`, `preparing`, `applying`) dies
 * with work genuinely unfinished, and a version match there means something
 * else entirely: a host that was ALREADY on the target when a redundant attempt
 * was started, which is a different situation with its own answer
 * (`E_HOST_UPDATE_NOT_NEWER` → `superseded` → `idle`) and must not be dressed
 * up as a completed update.
 *
 * `restarting` is deliberately excluded too, tempting though it looks: a host
 * that reports the target version during a restart phase has not yet been
 * verified — the running process may be the new one with the install record
 * still disagreeing, which is the activation-debt shape, not this one.
 */
const FINALIZING_RECORD_PHASES: ReadonlySet<HostUpdateAttemptPhase> =
  new Set<HostUpdateAttemptPhase>(["verifying"]);

/**
 * Whether this terminal record says the host refused the authenticated check
 * — the code Q19 stamps when the freshly started target host answers the
 * verify leg's authenticated RPC with two consecutive UNAUTHORIZED/FORBIDDEN
 * frames.
 *
 * Both halves are required. The PHASE guard is not ceremony: a code is only
 * meaningful on a record that actually concluded, and reading one off a
 * non-terminal record would let a mid-flight attempt that happens to carry a
 * stale error jump to a terminal rendering.
 *
 * Still a WIRE read, which the import does not change: `error.code` is a free
 * `string` on the schema, so this is a comparison against a value a writer
 * this reader predates may not send, not a narrowing of the record vocabulary.
 * Renaming the constant is free; changing its VALUE would silently stop every
 * already-written record being recognised as a refusal, which is why the
 * protocol pins it as a wire string and this module does not restate it.
 */
function refusesAuthenticatedCheck(
  operation: Extract<HostStatusUpdateOperation, { kind: "attempt" }>,
): boolean {
  if (operation.phase !== "failed") return false;
  return operation.error?.code === HOST_UPDATE_REFUSES_RPC_CODE;
}

/**
 * Whether a dead executor left behind a SUCCESS rather than a failure.
 *
 * Both facts come off one `host.status` read, and both are required: the phase
 * establishes that the executor had got as far as proving the host healthy, and
 * the version establishes that the host it proved healthy is the one still
 * running. Either alone is not evidence — a `verifying` corpse on a host still
 * serving the OLD version is the genuine verify failure this must not swallow.
 */
function concludesAsFinalizingRecord(
  operation: Extract<HostStatusUpdateOperation, { kind: "attempt" }>,
  observation: FleetUpdateWireObservation,
): boolean {
  if (operation.liveness !== "interrupted") return false;
  if (!FINALIZING_RECORD_PHASES.has(operation.phase)) return false;
  return observation.runningVersion === operation.targetVersion;
}

function coarseKind(coarse: HostStatusUpdateProgress | null): {
  readonly kind: "updating" | "failed";
  readonly errorMessage: string | null;
} | null {
  if (coarse === null) return null;
  if (coarse.state === "updating") {
    return { kind: "updating", errorMessage: null };
  }
  return {
    kind: "failed",
    errorMessage:
      coarse.error ?? "The last update attempt failed on this host.",
  };
}

/**
 * Whether a view has nothing a person needs to see about an update.
 *
 * `idle` is a fresh read with no attempt; `unknown` with no retained phase (or
 * a retained `idle`) is a host we cannot currently ask and last saw quiet.
 * Neither is a claim about the catalog — "Host is up to date" is a sentence
 * about VERSIONS, which this projection knows nothing about — so a surface that
 * also renders the catalog's own answer ("v2.0.0 is available.") must not put
 * this view beside it. The landing banner and the Overview both hide on this
 * predicate; it lives here so they cannot drift on where "quiet" begins.
 */
export function isQuietUpdateView(view: FleetUpdateView): boolean {
  if (view.kind === "idle") return true;
  if (view.kind !== "unknown") return false;
  return (
    view.lastKnownKind === null ||
    view.lastKnownKind === "idle" ||
    view.lastKnownKind === "unknown"
  );
}

/** Share the phase mapping so record and wire views agree on restarts. */
function phaseKind(
  phase: HostUpdateAttemptPhase,
  connected: boolean,
): FleetUpdateViewKind {
  switch (phase) {
    case "downloading":
      return "downloading";
    case "preparing":
      return "preparing";
    case "applying":
      return "applying";
    case "waiting-for-work":
      return "waiting-for-work";
    case "waiting-to-activate":
      return "waiting-to-activate";
    case "restarting":
      // The one place the client's own vantage changes the answer. Same host
      // phase, two honest renderings: still connected means the restart has
      // been promised but not yet taken the connection down; connection lost
      // means we are waiting for it to come back.
      return connected ? "restarting" : "reconnecting";
    case "verifying":
      return "verifying";
    case "complete":
      return "complete";
    case "failed":
      return "failed";
    case "superseded":
      // A superseded attempt is terminal bookkeeping: the request it recorded
      // was WITHDRAWN. THREE causes, one rendering, and the record carries no
      // discriminator between them.
      //
      //  1. A NEWER attempt replaced it, and that attempt is what the record
      //     now describes - showing the old one would put a dead target on
      //     screen beside the live one.
      //  2. The executor refused the request as not newer than what is
      //     already installed (`E_HOST_UPDATE_NOT_NEWER`, D-46). It withdraws
      //     its own marker rather than failing, because "you asked for a
      //     version you already have" is not a failure to report.
      //  3. Another actor delivered the requested version but the host is not
      //     RUNNING it (D-47). Nothing failed; the remedy is a restart, and a
      //     record must not carry an `error` for that.
      //
      // `idle` is right for all three as far as THIS projection goes - there
      // is no operation - and it is why this phase is dropped by
      // `recordObservationFromLocalAttempt` rather than memorialised the way
      // `failed` is.
      //
      // Cause 3 is the one where saying nothing is least acceptable, and the
      // answer is deliberately NOT here: `install.json` names the delivered
      // version and the runtime does not, which is the activation-debt park,
      // and `legacyFactsView` renders it with its Restart from the RECORDS
      // alone. Reaching that arm is not left to the host: D-49's terminal
      // fall-through above consults the parks BEFORE this mapping is ever
      // used, so the debt speaks whether or not the peer is still reporting
      // the terminal attempt. This `idle` is what remains when the records
      // have nothing to say - which for cause 1 and cause 2 is the whole
      // truth. Telling the three apart in COPY would need the record to carry
      // a cause, which is a CLI-side change and an accepted residual of the
      // cutover, not something to infer here.
      return "idle";
  }
}

function projectProgress(
  operation: Extract<HostStatusUpdateOperation, { kind: "attempt" }>,
): FleetUpdateProgress {
  // Parked and terminal attempts are not making progress, so they carry none —
  // a bar frozen at 40% under "Waiting for work" reads as a stall.
  if (operation.execution !== "active") return { kind: "none" };
  const progress = operation.progress;
  const bytes = progress?.bytes ?? null;
  const totalBytes = progress?.totalBytes ?? null;
  if (progress === null || progress.percent === null) {
    // Active with nothing measured is explicitly INDETERMINATE, never 0%. A
    // zero-width determinate bar and an unmeasured one look identical for the
    // first instant and then diverge into a lie. That is about the BAR; the
    // counters ride along and are rendered beside it.
    return { kind: "indeterminate", bytes, totalBytes };
  }
  return {
    kind: "determinate",
    percent: clampPercent(progress.percent),
    bytes,
    totalBytes,
  };
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.max(0, Math.min(100, percent));
}

/**
 * Whether this view entitles a surface to offer **Force restart…**.
 *
 * Two conditions, both required. The attempt must be parked on live work
 * (`waiting-for-work`), and the host must have REPORTED a positive count from
 * the same read. A `null` count is not zero and not "probably fine": it means
 * no live source, and offering to end work we cannot count is how a button
 * promises "ends 2 sessions" and ends five.
 *
 * This never gates the host's own Restart control. As a standing
 * rule, update state is not a host-action mutex — the overflow Restart stays
 * available whatever this returns.
 */
export function offersForceRestart(view: FleetUpdateView): boolean {
  return (
    view.kind === "waiting-for-work" &&
    view.blockingSessionCount !== null &&
    view.blockingSessionCount > 0
  );
}

/**
 * Whether an update is genuinely EXECUTING right now — the only thing that may
 * hold a page-wide lifecycle gate.
 *
 * A coarse updating marker can describe parked work that survives a reboot.
 * Keep Restart available to finish activation. Unknown also fails open
 * because a conflicting mutation can be refused or queued, while stale
 * evidence could prevent recovery indefinitely.
 *
 * Note what this does NOT gate: starting a conflicting UPDATE. A parked attempt
 * absolutely should stop a second install being launched over it — that is the
 * contender boundary's job on the host, and it refuses with `already-updating`.
 * This predicate is only about the surrounding lifecycle controls.
 *
 * `updating` — the coarse `updateProgress` marker projected beside a `none`
 * attempt — is deliberately in the fail-open arm with `unknown`, for the same
 * reason `unknown` is. The marker is a file the legacy updater writes before
 * it starts and deletes when it finishes; it carries no liveness, and a host
 * keeps serving a fresh `{state:"updating"}` for as long as that file exists,
 * which after an updater crash or hang is forever. A gate held by it would be
 * the unrecoverable case above with a different name: Restart, Diagnostics
 * and the service verbs disabled indefinitely by an update nobody is running.
 * The marker informs (a card, a moving bar); it never stands between a
 * person and their host.
 *
 * `finalizing-record` is in the fail-open arm for the strongest form of that
 * reason: the update is OVER and the host is healthy and serving. A gate there
 * would disable Restart, Diagnostics and the service verbs on a perfectly good
 * machine for as long as an unconcluded record sits on disk — which is until
 * the next update RUN, not until any timer expires, and possibly never.
 */
const HOLDS_LIFECYCLE_GATE: Record<FleetUpdateViewKind, boolean> = {
  downloading: true,
  preparing: true,
  applying: true,
  restarting: true,
  verifying: true,
  updating: false,
  reconnecting: false,
  "waiting-for-work": false,
  "waiting-to-activate": false,
  complete: false,
  failed: false,
  "finalizing-record": false,
  "verification-refused": false,
  unavailable: false,
  idle: false,
  unknown: false,
};

export function holdsLifecycleGate(view: FleetUpdateView): boolean {
  return HOLDS_LIFECYCLE_GATE[view.kind];
}

/**
 * Whether this host is running an operation worth polling at the fast cadence.
 *
 * Only a genuinely ACTIVE, unqualified operation earns ~2s. A parked attempt
 * can sit for a week (`waiting-to-activate` survives a reboot by design), a
 * terminal one is retained for seven days, and a qualified one is evidence we
 * already know we cannot refresh — none of those justify polling a host every
 * two seconds, and doing so would be a retry storm.
 *
 * The 10s host.status baseline covers legacy updates. As with the lifecycle
 * gate, a lingering marker or a record awaiting the next update run gives
 * no evidence that faster polling will find progress.
 */
export function warrantsFastPoll(view: FleetUpdateView): boolean {
  if (view.qualified) return false;
  return kindWarrantsFastPoll(view.kind);
}

/** Require a polling decision at compile time for every new view kind. */
const WARRANTS_FAST_POLL: Record<FleetUpdateViewKind, boolean> = {
  downloading: true,
  preparing: true,
  applying: true,
  restarting: true,
  reconnecting: true,
  verifying: true,
  updating: false,
  unknown: false,
  idle: false,
  "waiting-for-work": false,
  "waiting-to-activate": false,
  complete: false,
  failed: false,
  "finalizing-record": false,
  "verification-refused": false,
  unavailable: false,
};

function kindWarrantsFastPoll(kind: FleetUpdateViewKind): boolean {
  return WARRANTS_FAST_POLL[kind];
}

/**
 * Precedence between a live read and the durable record (ordering per D13).
 *
 * A FRESH wire observation always wins: a running host reporting on itself is
 * strictly better evidence than a file describing what it last wrote, and the
 * record arm exists for the host-down window. Once the wire read has gone stale
 * the record is better — it was read from this machine's disk just now, so it is
 * a current reading of a durable fact, where the stale wire observation is an
 * old reading of a live one. An unchanged, non-live record cannot replace a
 * success already established by the wire's running-version evidence.
 *
 * Deliberately NOT expressed as "whichever was observed most recently". That
 * rule looks equivalent and is not: the record is re-read on every tick, so its
 * `observedAtMs` is always newer, and a recency comparison would let it
 * outrank a perfectly good live read and permanently suppress real progress.
 * Neither observation's observedAtMs decides precedence. The clocks check
 * wire freshness, holder liveness and the record timestamp.
 *
 * ## Two instants, because those two questions are asked of different clocks
 *
 * See {@link LocalUpdateClock}. Wire freshness follows query health at
 * dataUpdatedAt. A slow round trip must not release the lifecycle gate or
 * slow polling. Use the renderer tick to expire holder proofs and check the
 * one-second future tolerance. A frozen query timestamp would make current
 * records look future-dated.
 *
 * What ORDERS the two once the wire is stale depends on whether they are even
 * talking about the same attempt:
 *
 *  - **Same attempt** → `(generation, sequence)`, the writer's own monotone
 *    position. A record BEHIND the last wire frame is a lagging copy of a story
 *    the wire already told better, so the wire keeps it; at or ahead, the record
 *    wins and brings its liveness with it. Equality normally goes to the
 *    record, which can still say something about a holder. The exception is
 *    an unchanged finalizing record without a live holder: the wire keeps
 *    its success evidence, explicitly qualified as stale.
 *  - **Different attempts**, or a wire frame naming no attempt at all → the
 *    record's own `updatedAt`, as a BOUND rather than as a comparison: there is
 *    nothing on the wire to compare it against (no timestamp crosses it, by
 *    design), so all it can do is establish that the record is not obvious
 *    nonsense. An unparseable or future-dated stamp is treated as unknown and
 *    the wire keeps the slot.
 *
 * The tie rule is what preserves the invariant a repeated read must not break:
 * re-reading ONE unchanged record produces the same `(generation, sequence)`
 * every time, so it can never climb over a healthy live frame of that attempt.
 */
export function preferLiveOverRecord(
  wire: FleetUpdateWireObservation | null,
  record: FleetUpdateRecordObservation | null,
  clock: LocalUpdateClock,
): FleetUpdateObservation | null {
  if (record === null) return wire;
  if (wire === null) return record;
  // A HEALTHY live read wins outright, whatever the record says. Handing the
  // slot to a record that happens to sit one `sequence` ahead — which it
  // routinely does, being re-read several times per `host.status` poll — would
  // replace a live phase and its percentage with "last seen …" for most of
  // every download, and then remove the fast poll that was keeping the wire
  // caught up. Progress the host is actively reporting is never improved by a
  // file that cannot report liveness.
  if (clock.wireNowMs <= wire.freshUntilMs) return wire;
  const wireAttempt = wireAttemptPosition(wire);
  if (wireAttempt !== null && wireAttempt.attemptId === record.attemptId) {
    const operation = wire.operation;
    // An unchanged record cannot erase success established by the same
    // position's status read. Retain that evidence as stale, while allowing
    // a newer record or a live executor to supersede it.
    if (
      record.generation === wireAttempt.generation &&
      record.sequence === wireAttempt.sequence &&
      !localLivenessProofHolds(record, clock.recordNowMs) &&
      operation?.kind === "attempt" &&
      record.phase === operation.phase &&
      concludesAsFinalizingRecord(operation, wire)
    ) {
      return wire;
    }
    return recordIsBehind(record, wireAttempt) ? wire : record;
  }
  return recordTimestampIsSane(record, clock.recordNowMs) ? record : wire;
}

/** The wire frame's attempt position, or `null` when it names no attempt. */
function wireAttemptPosition(wire: FleetUpdateWireObservation): {
  readonly attemptId: string;
  readonly generation: number;
  readonly sequence: number;
} | null {
  const operation = wire.operation;
  if (operation === null || operation.kind !== "attempt") return null;
  return { attemptId: operation.attemptId, ...attemptPositionOf(operation) };
}

/** Lexicographic on `(generation, sequence)`; equality is NOT behind. */
function recordIsBehind(
  record: FleetUpdateRecordObservation,
  wire: { readonly generation: number; readonly sequence: number },
): boolean {
  if (record.generation !== wire.generation) {
    return record.generation < wire.generation;
  }
  return record.sequence < wire.sequence;
}

/**
 * Whether a record observation projects differently at a later instant, which
 * is when the clock that ages it has to keep ticking. Two parts of the record
 * leg read the clock: a `live` holder proof, which expires
 * ({@link localLivenessProofHolds}), and the different-attempt bound, which
 * accepts an `updatedAt` once the clock is within the slack of it
 * ({@link recordTimestampIsSane}). A record written before it was observed
 * already passes that bound at any later reading, and one with no parseable
 * `updatedAt` never does. A parked or retained terminal record is never
 * `live`, so it projects the same however long it stays.
 */
export function recordObservationAgesWithTime(
  record: FleetUpdateRecordObservation | null,
): boolean {
  if (record === null) return false;
  if (record.liveness === "live") return true;
  const updatedAtMs = Date.parse(record.updatedAt);
  if (!Number.isFinite(updatedAtMs)) return false;
  return !(updatedAtMs <= record.observedAtMs);
}

/**
 * Whether the record's `updatedAt` is usable as the different-attempt bound.
 *
 * `Date.parse` on a non-timestamp yields `NaN`, which every comparison answers
 * `false` to — so the finiteness check is written out rather than relied upon
 * implicitly, because "invalid loses" and "invalid silently wins" differ by one
 * negated operator.
 *
 * The future allowance is {@link LOCAL_LIVENESS_CLOCK_SLACK_MS} for the same
 * reason the proof's lower bound has one: `nowMs` is a one-second tick and lags
 * real time, so a record written moments ago is routinely stamped after it.
 * Anything beyond that is a timestamp we cannot account for, and an
 * unaccountable timestamp orders nothing.
 */
function recordTimestampIsSane(
  record: FleetUpdateRecordObservation,
  nowMs: number,
): boolean {
  const updatedAtMs = Date.parse(record.updatedAt);
  if (!Number.isFinite(updatedAtMs) || !Number.isFinite(nowMs)) return false;
  return updatedAtMs - nowMs <= LOCAL_LIVENESS_CLOCK_SLACK_MS;
}
