/**
 * The watchdog of one automatic return: one object per (task, candidate
 * computer), owned by the controller's record and outliving every run, blocker
 * and pool handle. It decides whether the candidate computer made progress and,
 * when it did not, how long to wait before redialing that candidate.
 *
 * The bound it keeps, whatever the cloud side is doing: from the computer being
 * reachable, a return that makes no progress is retried no later than 90 s
 * after its last progress and no later than 15 s after an attempt starts
 * without a snapshot.
 *
 * Nothing here knows about the pool, the selection or a run. A run attaches the
 * candidate it is establishing and detaches it when it ends; the deadline, the
 * ladder and the progress watermark stay.
 */

export const RETURN_SNAPSHOT_LIMIT_MS = 15_000;
export const RETURN_PROGRESS_BUDGET_MS = 90_000;
const RETRY_LADDER_MS: readonly number[] = [0, 5_000, 15_000, 30_000];

/** What a candidate has proven so far; each field only grows. */
export interface ReturnProof {
  readonly snapshot: boolean;
  readonly transportOpen: boolean;
  readonly cloudConnected: boolean;
  readonly served: readonly string[];
  /**
   * Positions of the documents still short of what they must hold. A position
   * that moves on a document already caught up is not progress.
   */
  readonly behindPositions: ReadonlyMap<string, number>;
  /** Documents that hold what they must; reaching it once counts as progress. */
  readonly caughtUp: readonly string[];
}

export interface ReturnRetry {
  /** One-based count of retries of this record, this one included. */
  readonly attempt: number;
  readonly delayMs: number;
}

export interface WatchedCandidate {
  readonly readProof: () => ReturnProof;
  /** False while the candidate is mid-install or the pool cannot be left. */
  readonly eligible: () => boolean;
  /** The watchdog judged the candidate stalled; release it, the pool stays. */
  readonly discard: (retry: ReturnRetry) => void;
}

export interface ReturnWatchdogTimers {
  readonly now: () => number;
  readonly setTimer: (action: () => void, delayMs: number) => number;
  readonly clearTimer: (timer: number) => void;
}

export interface ReturnWatchdog {
  /** Judges `candidate` from now on; the returned function detaches it. */
  readonly attach: (candidate: WatchedCandidate) => () => void;
  /** Records the attached candidate's progress and settles a held verdict. */
  readonly observe: () => void;
  /** A failure the run found itself: the next attempt climbs the ladder. */
  readonly retry: () => ReturnRetry;
  /** Whether a delayed redial is pending, so no candidate may be built yet. */
  readonly holdsRedial: () => boolean;
  readonly attempts: () => number;
  readonly dispose: () => void;
}

interface Watermark {
  snapshot: boolean;
  transportOpen: boolean;
  cloudConnected: boolean;
  readonly served: Set<string>;
  readonly behindPositions: Map<string, number>;
  readonly caughtUp: Set<string>;
}

function emptyWatermark(): Watermark {
  return {
    snapshot: false,
    transportOpen: false,
    cloudConnected: false,
    served: new Set(),
    behindPositions: new Map(),
    caughtUp: new Set(),
  };
}

/** Folds `proof` into `mark`; true when it held anything the mark lacked. */
function absorb(mark: Watermark, proof: ReturnProof): boolean {
  let newer = false;
  if (proof.snapshot && !mark.snapshot) {
    mark.snapshot = true;
    newer = true;
  }
  if (proof.transportOpen && !mark.transportOpen) {
    mark.transportOpen = true;
    newer = true;
  }
  if (proof.cloudConnected && !mark.cloudConnected) {
    mark.cloudConnected = true;
    newer = true;
  }
  for (const artifactId of proof.served) {
    if (!mark.served.has(artifactId)) {
      mark.served.add(artifactId);
      newer = true;
    }
  }
  for (const [artifactId, position] of proof.behindPositions) {
    if (mark.caughtUp.has(artifactId)) continue;
    const previous = mark.behindPositions.get(artifactId);
    if (previous === undefined || position > previous) {
      mark.behindPositions.set(artifactId, position);
      newer = true;
    }
  }
  for (const artifactId of proof.caughtUp) {
    if (mark.caughtUp.has(artifactId)) continue;
    mark.caughtUp.add(artifactId);
    // Reaching the required position after being behind is the last progress
    // that document can make; a document first seen caught up proves nothing
    // beyond being served.
    if (mark.behindPositions.has(artifactId)) newer = true;
  }
  return newer;
}

export function createReturnWatchdog({
  timers,
  wake,
}: {
  readonly timers: ReturnWatchdogTimers;
  /** Called when a delayed redial is due: build the candidate again. */
  readonly wake: () => void;
}): ReturnWatchdog {
  let attempts = 0;
  let phase: "snapshot" | "progress" = "snapshot";
  let dueAt = timers.now() + RETURN_SNAPSHOT_LIMIT_MS;
  let redialAt: number | null = null;
  let lastProgressAt = timers.now();
  let mark = emptyWatermark();
  let candidate: WatchedCandidate | null = null;
  let verdictHeld = false;
  let timer: number | null = null;
  let disposed = false;

  function disarm(): void {
    if (timer !== null) timers.clearTimer(timer);
    timer = null;
  }

  function arm(): void {
    disarm();
    if (disposed) return;
    const at = redialAt ?? dueAt;
    timer = timers.setTimer(fire, Math.max(0, at - timers.now()));
  }

  function fire(): void {
    timer = null;
    if (disposed) return;
    const now = timers.now();
    if (redialAt !== null) {
      if (now < redialAt) {
        arm();
        return;
      }
      redialAt = null;
      dueAt = now + RETURN_SNAPSHOT_LIMIT_MS;
      arm();
      wake();
      return;
    }
    if (now < dueAt) {
      arm();
      return;
    }
    verdictHeld = true;
    settleVerdict();
  }

  function retry(): ReturnRetry {
    const now = timers.now();
    const delayMs =
      RETRY_LADDER_MS[Math.min(attempts, RETRY_LADDER_MS.length - 1)] ?? 30_000;
    attempts += 1;
    phase = "snapshot";
    mark = emptyWatermark();
    lastProgressAt = now;
    verdictHeld = false;
    dueAt = now + delayMs + RETURN_SNAPSHOT_LIMIT_MS;
    if (delayMs === 0) {
      redialAt = null;
      queueMicrotask(() => {
        if (!disposed) wake();
      });
    } else redialAt = now + delayMs;
    arm();
    return { attempt: attempts, delayMs };
  }

  function record(): void {
    if (candidate === null) return;
    const now = timers.now();
    if (!absorb(mark, candidate.readProof())) return;
    lastProgressAt = now;
    if (phase === "snapshot" && mark.snapshot) {
      phase = "progress";
      dueAt = now + RETURN_PROGRESS_BUDGET_MS;
      if (redialAt === null) arm();
    }
  }

  /** Decides a due verdict as soon as the attached candidate may be judged. */
  function settleVerdict(): void {
    if (!verdictHeld || candidate === null || !candidate.eligible()) return;
    record();
    const now = timers.now();
    if (now < dueAt) {
      verdictHeld = false;
      return;
    }
    if (phase === "progress") {
      const limit = lastProgressAt + RETURN_PROGRESS_BUDGET_MS;
      if (now < limit) {
        verdictHeld = false;
        dueAt = limit;
        arm();
        return;
      }
    }
    verdictHeld = false;
    const stalled = candidate;
    const next = retry();
    stalled.discard(next);
  }

  arm();

  return {
    attach(next) {
      candidate = next;
      if (verdictHeld && phase === "snapshot" && !mark.snapshot) {
        // The attempt's own candidate did not exist while the verdict fell
        // due: it gets the snapshot limit from its start.
        verdictHeld = false;
        dueAt = timers.now() + RETURN_SNAPSHOT_LIMIT_MS;
        arm();
      }
      record();
      settleVerdict();
      return () => {
        if (candidate === next) candidate = null;
      };
    },
    observe() {
      record();
      settleVerdict();
    },
    retry,
    holdsRedial: () => redialAt !== null,
    attempts: () => attempts,
    dispose() {
      disposed = true;
      candidate = null;
      disarm();
    },
  };
}
