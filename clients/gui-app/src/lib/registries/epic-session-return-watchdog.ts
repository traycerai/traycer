/**
 * One automatic return per task and local computer. A silent candidate has
 * at most 15 s to publish its snapshot. After the first snapshot, 90 s
 * without new candidate progress is a stall. A stall schedules a separate
 * redial delay of 0, 5, 15 or 30 s, capped at 30 s.
 *
 * Selection changes through the pool can replace the candidate but cannot
 * reset the attempt's deadlines, progress or retry count. A replacement
 * needs its own snapshot. Repeating the same proof buys no more time.
 */

const RETURN_SNAPSHOT_LIMIT_MS = 15_000;
const RETURN_PROGRESS_BUDGET_MS = 90_000;
const RETRY_LADDER_MS: readonly number[] = [0, 5_000, 15_000, 30_000];

/** A point-in-time observation. Only the watermark is monotonic. */
export interface ReturnProof {
  readonly snapshot: boolean;
  readonly transportOpen: boolean;
  readonly cloudConnected: boolean;
  readonly served: readonly string[];
  /**
   * Each open document's published position and the position it must reach
   * now. A position counts as progress only when it rises from below the
   * current requirement. A moving requirement, a missing position and edits
   * above a satisfied requirement prove nothing.
   */
  readonly documents: readonly {
    readonly artifactId: string;
    readonly position: number | null;
    readonly required: number | null;
  }[];
}

export interface ReturnRetry {
  /** One-based count of retries of this record, this one included. */
  readonly attempt: number;
  readonly delayMs: number;
}

export interface WatchedCandidate {
  readonly readProof: () => ReturnProof;
  /** False during an install or while the computer is too old to serve a document. */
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
  /** Whether a redial is queued, including an immediate one awaiting its microtask. */
  readonly holdsRedial: () => boolean;
  readonly attempts: () => number;
  readonly dispose: () => void;
}

interface Watermark {
  snapshot: boolean;
  transportOpen: boolean;
  cloudConnected: boolean;
  readonly served: Set<string>;
  readonly positions: Map<string, number>;
}

function emptyWatermark(): Watermark {
  return {
    snapshot: false,
    transportOpen: false,
    cloudConnected: false,
    served: new Set(),
    positions: new Map(),
  };
}

/**
 * Within an attempt, count the first snapshot, first open transport, first
 * cloud connection, first service of each document and numeric advances
 * toward a required position. A reconnect cannot repeat any of them.
 */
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
  for (const document of proof.documents)
    if (absorbPosition(mark, document)) newer = true;
  return newer;
}

/** True when the position rose from below what the document must now hold. */
function absorbPosition(
  mark: Watermark,
  { artifactId, position, required }: ReturnProof["documents"][number],
): boolean {
  if (position === null) return false;
  const previous = mark.positions.get(artifactId);
  if (previous !== undefined && position <= previous) return false;
  mark.positions.set(artifactId, position);
  return previous !== undefined && required !== null && previous < required;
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
  let dueAt = timers.now() + RETURN_SNAPSHOT_LIMIT_MS;
  let redialAt: number | null = null;
  let mark = emptyWatermark();
  let candidate: WatchedCandidate | null = null;
  /** Keep a pending snapshot deadline across flaps until a snapshot arrives. */
  let candidateSnapshotDueAt: number | null = null;
  /** Only the first expiry without an attached candidate gets a grace window. */
  let graceGranted = false;
  let verdictHeld = false;
  let timer: number | null = null;
  let disposed = false;

  function nextVerdictAt(): number {
    return candidateSnapshotDueAt === null
      ? dueAt
      : Math.min(dueAt, candidateSnapshotDueAt);
  }

  function disarm(): void {
    if (timer !== null) timers.clearTimer(timer);
    timer = null;
  }

  function arm(): void {
    disarm();
    if (disposed) return;
    const at = redialAt ?? nextVerdictAt();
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
    if (now < nextVerdictAt()) {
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
    mark = emptyWatermark();
    verdictHeld = false;
    graceGranted = false;
    // The retired candidate must not seed the next attempt.
    candidate = null;
    candidateSnapshotDueAt = null;
    // A subscriber can synchronously republish the selection during
    // retirement. Keep even the immediate redial pending until its wake.
    redialAt = now + delayMs;
    if (delayMs === 0) {
      disarm();
      queueMicrotask(fire);
    } else arm();
    return { attempt: attempts, delayMs };
  }

  function record(proof: ReturnProof): void {
    if (proof.snapshot) candidateSnapshotDueAt = null;
    if (absorb(mark, proof) && mark.snapshot)
      dueAt = timers.now() + RETURN_PROGRESS_BUDGET_MS;
  }

  /** Recheck the proof before discarding a candidate, including a held verdict. */
  function settleVerdict(): void {
    if (!verdictHeld || candidate === null || !candidate.eligible()) return;
    record(candidate.readProof());
    verdictHeld = false;
    if (timers.now() < nextVerdictAt()) {
      arm();
      return;
    }
    const stalled = candidate;
    const next = retry();
    stalled.discard(next);
  }

  arm();

  return {
    attach(next) {
      candidate = next;
      const proof = next.readProof();
      const now = timers.now();
      if (!proof.snapshot) {
        if (verdictHeld && !graceGranted) {
          // Give the returning candidate one chance to publish a snapshot.
          // Preserve a later delivery deadline if it still has time left.
          graceGranted = true;
          verdictHeld = false;
          candidateSnapshotDueAt = now + RETURN_SNAPSHOT_LIMIT_MS;
          dueAt = Math.max(dueAt, candidateSnapshotDueAt);
        } else candidateSnapshotDueAt ??= now + RETURN_SNAPSHOT_LIMIT_MS;
      }
      record(proof);
      if (verdictHeld) settleVerdict();
      else arm();
      return () => {
        if (candidate === next) candidate = null;
      };
    },
    observe() {
      if (candidate === null) return;
      record(candidate.readProof());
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
