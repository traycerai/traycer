import type { ArtifactPublishedSeqDemand } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ReturnPauseLifecycle } from "./return-pause-lifecycle";
import type { ReturnPresenceSource } from "./return-wait-artifact-presence";
import { appLogger } from "@/lib/logger";
import { canReturnAtPosition } from "@/stores/epics/open-epic/runtime/judge-successor-body";
import { isEpicSessionHandleDead } from "@/stores/epics/open-epic/session-registry";
import type {
  BodySendingPause,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/**
 * How long the pool's sending may stay paused in one try. Words typed in a
 * pause are only in this window, so it ends even when the computer is merely
 * slow.
 */
const PAUSE_LIMIT_MS = 30_000;

/**
 * How long a window that is not finished with the pool waits for a pool it
 * cannot reach, while it reaches the computer. A session retries without end,
 * so no state says that a pool never comes back.
 *
 * It must be longer than a healthy pool can need. The session's longest backoff
 * and one attempt with every step at its own timeout are 80 s: 30 s
 * (RECONNECT_MAX_BACKOFF_MS), then 10 s to dial, 10 s to attach, 15 s for the
 * handshake and 15 s to open. A document's connection that closes and opens
 * again fits too: up to 10 s to resolve, and about 70 s before a save that
 * waits is cut off. Shorter, and a window leaves a pool that was about to answer
 * its last batch.
 *
 * The time is counted in ticks, and a gap between two ticks counts at most
 * {@link POOL_AWAY_GAP_CAP_MS}: a longer gap is a freeze (a phone app in the
 * background, a machine asleep), when the window runs nothing and the pool
 * cannot answer it.
 */
const POOL_AWAY_LIMIT_MS = 90_000;

/** How often the time of a pool out of reach is counted. */
const POOL_AWAY_TICK_MS = 5_000;

/**
 * The most a gap between two ticks counts. Above the one minute to which
 * Chrome's intensive throttling delays a hidden tab's timers, so a window that
 * is hidden but running counts in full.
 */
const POOL_AWAY_GAP_CAP_MS = 70_000;

/** One document that is open in the window, held open on the computer. */
interface OpenDocument {
  readonly docKey: string;
  readonly release: () => void;
  need: ArtifactPublishedSeqDemand | null;
  /**
   * `unknown`: the computer refused the document before it knew the artifact,
   * which this window has. `asked-again`: it knows it now and was asked again.
   */
  refusal: "unknown" | "asked-again" | null;
}

/** What the last try that ended short of a move was still waiting for. */
interface MissedTry {
  /** The position the computer had not reached, for each document behind. */
  readonly behind: Map<string, number | null>;
  /** The confirmed revision of each document with an unanswered batch. */
  readonly unanswered: ReadonlyMap<string, number | null>;
}

interface RunningPause {
  readonly pause: BodySendingPause;
  readonly startedAt: number;
  readonly timer: number;
}

/**
 * The time the pool has gone without answering, from the first step that found
 * it out of reach. An answer, having nothing to answer, or a computer out of
 * reach starts it over; a pool connection that comes back and fails again does
 * not.
 */
interface PoolAwayClock {
  /** The time counted so far. */
  countedMs: number;
  /** When the last tick counted. */
  lastTickAt: number;
  /** The next tick; null once the pool is given up. */
  timer: number | null;
  givenUp: boolean;
  /** The confirmed revision of each involved document, to see an answer by. */
  readonly revisions: Map<string, number | null>;
}

/** Survives replacing a return candidate: time away belongs to the pool. */
export interface ReturnPoolAway {
  clock: PoolAwayClock | null;
  notify: (() => void) | null;
}

export function createReturnPoolAway(): ReturnPoolAway {
  return { clock: null, notify: null };
}

export function disposeReturnPoolAway(away: ReturnPoolAway): void {
  if (away.clock?.timer !== null && away.clock?.timer !== undefined)
    window.clearTimeout(away.clock.timer);
  away.clock = null;
  away.notify = null;
}

export interface EpicSessionReturnWait {
  /**
   * Takes the wait as far as it goes now. True when the window may move: the
   * caller must then move it in this same turn, or ask again.
   */
  readonly advance: () => boolean;
  /** Releases the pool's sending pause while the computer rejoins the task. */
  readonly waitForCandidate: () => void;
  readonly inspect: () => ReturnWaitInspection;
  /** Ends the wait on the pool, which sends again. */
  readonly end: () => void;
  /** Ends the wait after the move. Nothing more goes to the pool. */
  readonly moved: () => void;
}

export type ReturnWaitBlocker =
  | "none"
  | "snapshot"
  | "target-transport"
  | "target-cloud"
  | "documents"
  | "pool-answer"
  | "target-position"
  | "pool-away"
  | "too-old";

export interface ReturnWaitInspection {
  readonly blocker: ReturnWaitBlocker;
  readonly poolAwayMs: number;
  readonly documents: readonly {
    readonly artifactId: string;
    readonly served: boolean;
    readonly position: number | null;
    /**
     * The position the computer's copy must hold now; null when the copy takes
     * no edits or nothing is outstanding.
     */
    readonly required: number | null;
  }[];
}

/**
 * The wait of a window that returns from a pool to a computer: finish with the
 * pool, then move, so that every word has one owner.
 *
 * The pool goes on serving while the computer's session opens the documents
 * that are open in the window. When it serves them all, no new batch goes to
 * the pool and typing is queued in the window. The window may move when the
 * pool has answered every batch and the computer's copies hold what the pool
 * confirmed. Anything that stops the computer from getting there lets the pool
 * send again, and a later try starts over.
 *
 * All of this is about documents whose copy on the pool states a position.
 * Without one nothing can show what the computer's copy has taken in, so such a
 * document is neither waited for nor paused, and moves with its batch in flight.
 *
 * A pool whose connection only reconnects, or a document whose own connection
 * to it does, can still answer. A window that is not finished with it waits for
 * it too, with nothing paused.
 *
 * Time decides nothing about a word: the limit only ends a try. Only a pool
 * that answers nothing while the window runs is given up after a time.
 */
export function createEpicSessionReturnWait({
  lifecycle,
  outgoing,
  successor,
  needsCloud,
  poolServes,
  computerTooOld,
  onChange,
  poolAwayState,
  presenceOf,
}: {
  readonly lifecycle: ReturnPauseLifecycle;
  readonly outgoing: OpenEpicStoreHandle;
  readonly successor: OpenEpicStoreHandle;
  /** Whether a computer without the cloud is no place to move to. */
  readonly needsCloud: boolean;
  /**
   * False once the pool's session has failed or is to be replaced: it answers
   * nothing more. A connection that is only away does not count.
   */
  readonly poolServes: () => boolean;
  /** The computer can never serve a document this window knows. */
  readonly computerTooOld: () => boolean;
  readonly onChange: () => void;
  readonly poolAwayState: ReturnPoolAway | undefined;
  /**
   * What a session says of an artifact, asked of the pool's session and the
   * computer's; closed when the wait ends.
   */
  readonly presenceOf: ReturnPresenceSource;
}): EpicSessionReturnWait {
  const { epicId } = outgoing;
  const documents = new Map<string, OpenDocument>();
  let ended = false;
  let advancing = false;
  let staleStep = false;
  let changeQueued = false;
  let running: RunningPause | null = null;
  let missed: MissedTry | null = null;
  let blocker: ReturnWaitBlocker = "none";
  const away = poolAwayState ?? createReturnPoolAway();

  /**
   * On a microtask: the outgoing session reports from inside its own edit and
   * answer handling, and a move must not run in the middle of that.
   */
  function noteChange(): void {
    if (ended || changeQueued) return;
    changeQueued = true;
    queueMicrotask(() => {
      changeQueued = false;
      if (!ended) onChange();
    });
  }
  away.notify = noteChange;
  const poolPresence = presenceOf(outgoing, noteChange);
  const computerPresence = presenceOf(successor, noteChange);

  const subscriptions = [
    lifecycle.subscribe(() => {
      if (lifecycle.canPause()) noteChange();
      else sendAgain("the window is leaving or suspended");
    }),
    outgoing.store.subscribe(noteChange),
    outgoing.observeBodyDelivery?.(noteChange),
    outgoing.onMountedBodiesChanged?.(noteChange),
  ];

  // ── The pool ──────────────────────────────────────────────────────────────

  /**
   * Whether the pool states positions for the document. Read as the lasting
   * fact: the position itself is away while the copy reconnects, and the
   * document must not stop counting then.
   */
  function poolStatesPositions(artifactId: string): boolean {
    return (
      outgoing.store.getState().artifactRooms.onChainByArtifactId?.[
        artifactId
      ] === true
    );
  }

  function poolConnected(): boolean {
    return outgoing.store.getState().hostTransportStatus === "open";
  }

  /** Schedules the next tick, no later than the time left. */
  function scheduleTick(clock: PoolAwayClock): void {
    clock.timer = window.setTimeout(
      () => {
        tick(clock);
      },
      Math.min(POOL_AWAY_TICK_MS, POOL_AWAY_LIMIT_MS - clock.countedMs),
    );
  }

  /** Counts the time since the last tick, at most the cap. */
  function tick(clock: PoolAwayClock): void {
    const now = Date.now();
    clock.countedMs += Math.min(
      Math.max(0, now - clock.lastTickAt),
      POOL_AWAY_GAP_CAP_MS,
    );
    clock.lastTickAt = now;
    if (clock.countedMs < POOL_AWAY_LIMIT_MS) {
      scheduleTick(clock);
      return;
    }
    clock.timer = null;
    clock.givenUp = true;
    away.notify?.();
  }

  /** Ends the count, and its tick with it. */
  function dropPoolAwayClock(): void {
    const timer = away.clock?.timer ?? null;
    if (timer !== null) window.clearTimeout(timer);
    away.clock = null;
  }

  /** An involved document's confirmed revision moved: the pool answered. */
  function poolAnsweredSince(
    clock: PoolAwayClock,
    involved: readonly string[],
  ): boolean {
    let answered = false;
    for (const artifactId of involved) {
      const revision = confirmedRevision(artifactId);
      if (!clock.revisions.has(artifactId)) {
        clock.revisions.set(artifactId, revision);
      } else if (clock.revisions.get(artifactId) !== revision) {
        answered = true;
      }
    }
    return answered;
  }

  /**
   * Starts the pool's time when a step finds it out of reach while the computer
   * is in reach, and starts it over when the pool answers or the computer is
   * out of reach. A pool in reach that the window owes nothing ends it. Away
   * with nothing owed, the time runs on: the computer may still lack what the
   * pool confirmed, and is not waited for without end.
   */
  function watchPoolAway(
    unreachable: boolean,
    involved: readonly string[],
  ): void {
    // A replacement candidate has not yet established reachability. Preserve
    // the pool's counted time, but do not count the gap until it has.
    if (poolAwayState !== undefined && !computerConnected()) {
      pausePoolAwayClock();
      return;
    }
    if (
      away.clock !== null &&
      (!computerConnected() ||
        poolAnsweredSince(away.clock, involved) ||
        (!unreachable &&
          involved.every(
            (artifactId) => poolAnswered(artifactId) && !owesPool(artifactId),
          )))
    )
      dropPoolAwayClock();
    if (
      away.clock !== null &&
      away.clock.timer === null &&
      !away.clock.givenUp
    ) {
      away.clock.lastTickAt = Date.now();
      scheduleTick(away.clock);
    }
    if (away.clock === null && unreachable && computerConnected()) {
      const clock: PoolAwayClock = {
        countedMs: 0,
        lastTickAt: Date.now(),
        timer: null,
        givenUp: false,
        revisions: new Map(
          involved.map((artifactId) => [
            artifactId,
            confirmedRevision(artifactId),
          ]),
        ),
      };
      away.clock = clock;
      scheduleTick(clock);
    }
  }

  function pausePoolAwayClock(): void {
    const clock = away.clock;
    if (clock === null || clock.timer === null) return;
    window.clearTimeout(clock.timer);
    clock.timer = null;
    clock.countedMs += Math.min(
      Math.max(0, Date.now() - clock.lastTickAt),
      POOL_AWAY_GAP_CAP_MS,
    );
    if (clock.countedMs >= POOL_AWAY_LIMIT_MS) clock.givenUp = true;
  }

  function poolRoomState(artifactId: string) {
    return outgoing.store.getState().artifactRooms.stateByArtifactId[
      artifactId
    ];
  }

  /** The pool gave the document up, so no answer for it can come any more. */
  function poolAnswered(artifactId: string): boolean {
    return (
      poolRoomState(artifactId) === "unavailable" ||
      outgoing.readBodyDelivery?.(artifactId).inFlight !== true
    );
  }

  /** A batch its lane lost must be sent again before it can be answered. */
  function poolReconnects(artifactId: string): boolean {
    return (
      poolRoomState(artifactId) !== "unavailable" &&
      outgoing.store.getState().artifactRooms.reconnectingByArtifactId?.[
        artifactId
      ] === true
    );
  }

  function confirmedRevision(artifactId: string): number | null {
    return outgoing.readBodyDelivery?.(artifactId).confirmed?.revision ?? null;
  }

  // ── The computer ──────────────────────────────────────────────────────────

  function computerConnected(): boolean {
    return (
      !isEpicSessionHandleDead(successor) &&
      successor.store.getState().hostTransportStatus === "open"
    );
  }

  /** Without its cloud a computer takes in no save, and its refusals can pass. */
  function computerUp(): boolean {
    return (
      computerConnected() &&
      successor.store.getState().cloudSyncStatus === "connected"
    );
  }

  function mayMoveToComputer(): boolean {
    return needsCloud ? computerUp() : computerConnected();
  }

  function computerServes(artifactId: string): boolean {
    const state = successor.store.getState();
    return (
      state.artifactRooms.stateByArtifactId[artifactId] === "ready" &&
      !state.isArtifactBodyReconnecting(artifactId) &&
      state.getArtifactFragment(artifactId) !== null
    );
  }

  function servesReadOnly(artifactId: string): boolean {
    return (
      successor.store.getState().artifactRooms.readOnlyByArtifactId?.[
        artifactId
      ] === true
    );
  }

  function readSeq(
    handle: OpenEpicStoreHandle,
    artifactId: string,
  ): number | null {
    return (
      handle.store.getState().artifactRooms.bodyPublishedSeqByArtifactId?.[
        artifactId
      ] ?? null
    );
  }

  function closeDocument(artifactId: string, document: OpenDocument): void {
    documents.delete(artifactId);
    missed?.behind.delete(artifactId);
    poolPresence.forget(artifactId);
    computerPresence.forget(artifactId);
    if (document.need !== null) {
      successor.setArtifactPublishedSeqDemand?.(artifactId, null);
    }
    document.release();
  }

  function openDocuments(): ReadonlySet<string> {
    return new Set(
      (outgoing.mountedBodyIds?.() ?? []).filter(poolStatesPositions),
    );
  }

  /** Holds exactly the given documents, which are open in the window now. */
  function holdOpenDocuments(open: ReadonlySet<string>): void {
    for (const [artifactId, document] of [...documents]) {
      if (
        !open.has(artifactId) ||
        successor.store.getState().getArtifactBodyDocKey(artifactId) !==
          document.docKey
      )
        closeDocument(artifactId, document);
    }
    for (const artifactId of open) {
      const state = successor.store.getState();
      const docKey = state.getArtifactBodyDocKey(artifactId);
      if (!documents.has(artifactId) && docKey !== null) {
        documents.set(artifactId, {
          docKey,
          release: state.acquireArtifactBodyLease(artifactId),
          need: null,
          refusal: null,
        });
      }
    }
  }

  /**
   * Whether the computer refused the document for good. Not when it refused an
   * artifact it has not heard of yet, such as one made on the pool a moment
   * ago: it is asked again once it knows it. Never while the session that
   * decides has not answered.
   */
  function computerRefused(artifactId: string): boolean {
    // Before the lease: a session that has no row for it may open none. A
    // deletion is final with or without the computer's cloud.
    if (computerPresence.peek(artifactId) === "deleted") return true;
    const document = documents.get(artifactId);
    if (document === undefined || !computerUp()) return false;
    const state = successor.store.getState();
    if (state.artifactRooms.reconnectingByArtifactId?.[artifactId] === true) {
      if (document.refusal === "asked-again") document.refusal = null;
      return false;
    }
    if (state.artifactRooms.stateByArtifactId[artifactId] !== "unavailable")
      return false;
    if (document.refusal === "asked-again") return false;
    return refusalStands(artifactId, document);
  }

  /** Whether a refusal of a held document stands, by what each session says. */
  function refusalStands(artifactId: string, document: OpenDocument): boolean {
    switch (computerPresence.ask(artifactId)) {
      case "pending":
        return false;
      case "deleted":
        return true;
      case "live":
        if (document.refusal === null) return true;
        document.refusal = "asked-again";
        successor.store.getState().retryArtifactBody(artifactId);
        return false;
      case "unknown":
        break;
    }
    // The computer does not know it. While the pool has not said whether it
    // does, the refusal is held as one of an artifact not heard of yet, so
    // the computer's learning of it asks again.
    switch (poolPresence.ask(artifactId)) {
      case "pending":
      case "live":
        document.refusal = "unknown";
        return false;
      case "deleted":
      case "unknown":
        return true;
    }
  }

  // ── Proof ─────────────────────────────────────────────────────────────────

  /**
   * The position the computer's copy must have before the move: that of the
   * edits the pool confirmed to this window, or of the copy this window typed
   * on when none of its typing was sent. Null when this window has written
   * nothing here, or the pool states none.
   */
  function requiredPosition(artifactId: string): number | null {
    const delivery = outgoing.readBodyDelivery?.(artifactId);
    if (delivery === undefined) return null;
    if (delivery.confirmed !== null) return delivery.confirmed.publishedSeq;
    return delivery.owed ? readSeq(outgoing, artifactId) : null;
  }

  /**
   * Only two positions show whether a copy has taken in an edit. Where one is
   * missing there is nothing to wait for: the window moves once the pool has
   * answered, and what it confirmed is settled after the move.
   */
  function computerHolds(artifactId: string, position: number | null): boolean {
    return canReturnAtPosition(
      successor.documentStreamMinor?.(artifactId) ?? "unknown",
      position,
      readSeq(successor, artifactId),
    );
  }

  /**
   * A copy that takes no edits is not waited for, as a refused document is
   * not. The pool still has to answer for it.
   */
  function isBehind(artifactId: string): boolean {
    return (
      computerServes(artifactId) &&
      !servesReadOnly(artifactId) &&
      !computerHolds(artifactId, requiredPosition(artifactId))
    );
  }

  function documentsBehind(): string[] {
    return [...documents.keys()].filter(isBehind);
  }

  function publishedSeqNeed(
    artifactId: string,
  ): ArtifactPublishedSeqDemand | null {
    const floor = requiredPosition(artifactId);
    const current = readSeq(successor, artifactId);
    const docGuid =
      successor.store.getState().artifactRooms.docGuidByArtifactId?.[
        artifactId
      ];
    return !servesReadOnly(artifactId) &&
      floor !== null &&
      current !== null &&
      current < floor &&
      docGuid !== undefined
      ? { docGuid, minPublishedSeq: floor }
      : null;
  }

  function statePublishedSeqNeeds(enabled: boolean): void {
    const setDemand = successor.setArtifactPublishedSeqDemand;
    if (setDemand === undefined) return;
    const { accessLost, epicDeleted } = successor.store.getState();
    const mayRequest = enabled && !accessLost && epicDeleted === null;
    for (const [artifactId, document] of documents) {
      const need = mayRequest ? publishedSeqNeed(artifactId) : null;
      if (
        document.need?.docGuid === need?.docGuid &&
        document.need?.minPublishedSeq === need?.minPublishedSeq
      )
        continue;
      document.need = need;
      setDemand(artifactId, need);
    }
  }

  function involvedDocuments(open: Iterable<string>): string[] {
    const undelivered = (outgoing.undeliveredBodyIds?.() ?? []).filter(
      poolStatesPositions,
    );
    return [...new Set([...open, ...undelivered])];
  }

  // ── The pause ─────────────────────────────────────────────────────────────

  function startPause(): void {
    if (!lifecycle.canPause()) return;
    const pause = outgoing.pauseBodySending?.();
    if (pause === undefined) return;
    void pause.settled.then(noteChange);
    running = {
      pause,
      startedAt: Date.now(),
      timer: window.setTimeout(reachLimit, PAUSE_LIMIT_MS),
    };
  }

  function closePause(outcome: string): BodySendingPause | null {
    if (running === null) return null;
    const { pause, startedAt, timer } = running;
    running = null;
    window.clearTimeout(timer);
    appLogger.info("[epic-return] sending to the pool was paused", {
      epic: epicId,
      outcome,
      pausedMs: Date.now() - startedAt,
    });
    return pause;
  }

  function sendAgain(reason: string): void {
    closePause(`no move: ${reason}`)?.resume();
  }

  function missedNow(): MissedTry {
    const behind = new Map(
      documentsBehind().map((artifactId) => [
        artifactId,
        requiredPosition(artifactId),
      ]),
    );
    const unanswered = new Map(
      involvedDocuments(documents.keys())
        .filter((artifactId) => !poolAnswered(artifactId))
        .map((artifactId) => [artifactId, confirmedRevision(artifactId)]),
    );
    return { behind, unanswered };
  }

  function reachLimit(): void {
    if (ended) return;
    missed = missedNow();
    sendAgain(
      missed.unanswered.size > 0
        ? "the pool had not answered every batch in time"
        : "the computer had not taken in every answer in time",
    );
    noteChange();
  }

  function reachedPosition(
    artifactId: string,
    position: number | null,
  ): boolean {
    const publishedSeq = readSeq(successor, artifactId);
    return position === null || publishedSeq === null
      ? computerHolds(artifactId, position)
      : publishedSeq >= position;
  }

  /**
   * Whether both servers have reached what the last try waited for. One that
   * is stuck never does, and the pool's sending is not paused for it again.
   */
  function reachedLastTry(): boolean {
    if (missed === null) return true;
    for (const [artifactId, revision] of missed.unanswered) {
      if (
        !poolAnswered(artifactId) &&
        confirmedRevision(artifactId) === revision
      )
        return false;
    }
    for (const [artifactId, position] of missed.behind) {
      // Closed since, or one the window no longer waits for: every document
      // that is not served has been refused for good by now.
      if (
        documents.has(artifactId) &&
        computerServes(artifactId) &&
        !servesReadOnly(artifactId) &&
        !reachedPosition(artifactId, position)
      )
        return false;
    }
    return true;
  }

  /** Why a pause could not end in a move as things stand, or null. */
  function obstacleToMove(
    served: boolean,
    involved: readonly string[],
  ): string | null {
    if (!served) return "the computer does not serve every document";
    if (!mayMoveToComputer()) return "the computer or its cloud is away";
    return lacksWordForGood(involved)
      ? "the computer lacks a confirmed word and its cloud"
      : null;
  }

  /** Without its cloud a computer does not catch up with the pool's answers. */
  function lacksWordForGood(involved: readonly string[]): boolean {
    return (
      !computerUp() &&
      involved.every(poolAnswered) &&
      documentsBehind().length > 0
    );
  }

  function owesPool(artifactId: string): boolean {
    return outgoing.readBodyDelivery?.(artifactId).owed === true;
  }

  /**
   * Whether the document needs no pool any more: no batch is unanswered,
   * nothing is owed, and what the pool confirmed to this window has reached the
   * computer's copy.
   */
  function finishedWithPool(artifactId: string): boolean {
    if (!poolAnswered(artifactId) || owesPool(artifactId)) return false;
    if (confirmedRevision(artifactId) === null) return true;
    return computerServes(artifactId)
      ? servesReadOnly(artifactId) ||
          computerHolds(artifactId, requiredPosition(artifactId))
      : computerRefused(artifactId);
  }

  /**
   * The step for a pool that cannot answer now: its connection is away, or a
   * document's connection to it reconnects.
   */
  function stepWhilePoolAway(involved: readonly string[]): boolean {
    if (away.clock?.givenUp === true || involved.every(finishedWithPool)) {
      blocker = "none";
      return true;
    }
    blocker = "pool-away";
    sendAgain("the pool's connection is away");
    return false;
  }

  function tryPause(
    obstacle: string | null,
    involved: readonly string[],
  ): void {
    if (obstacle !== null) {
      if (running !== null && lacksWordForGood(involved)) missed = missedNow();
      sendAgain(obstacle);
      return;
    }
    if (running === null && involved.some(owesPool) && reachedLastTry())
      startPause();
  }

  function step(): boolean {
    const open = openDocuments();
    const involved = involvedDocuments(open);
    const unreachable = !poolConnected() || involved.some(poolReconnects);
    watchPoolAway(unreachable, involved);
    if (computerTooOld()) {
      blocker = "too-old";
      statePublishedSeqNeeds(false);
      sendAgain("the computer is too old for a document");
      return false;
    }
    const serving = poolServes();
    if (serving) {
      holdOpenDocuments(open);
      statePublishedSeqNeeds(true);
    }
    // Even a fenced pool can only hand off to a live local computer. The
    // records snapshot can arrive while the status lane is still connecting.
    if (poolAwayState !== undefined && !computerConnected()) {
      blocker = "target-transport";
      sendAgain("the computer's connection is away");
      return false;
    }
    if (!serving || involved.length === 0) {
      blocker = "none";
      return true;
    }
    if (unreachable) return stepWhilePoolAway(involved);
    return stepWhilePoolReachable(open, involved);
  }

  function stepWhilePoolReachable(
    open: ReadonlySet<string>,
    involved: readonly string[],
  ): boolean {
    const served = [...open].every(
      (artifactId) => computerServes(artifactId) || computerRefused(artifactId),
    );
    if (
      mayMoveToComputer() &&
      served &&
      involved.every(poolAnswered) &&
      documentsBehind().length === 0
    ) {
      blocker = "none";
      return true;
    }
    if (!computerConnected()) blocker = "target-transport";
    else if (needsCloud && !computerUp()) blocker = "target-cloud";
    else if (!served) blocker = "documents";
    else if (!involved.every(poolAnswered)) blocker = "pool-answer";
    else blocker = "target-position";
    tryPause(obstacleToMove(served, involved), involved);
    return false;
  }

  function finish(): void {
    ended = true;
    if (away.notify === noteChange) away.notify = null;
    if (poolAwayState === undefined) dropPoolAwayClock();
    else pausePoolAwayClock();
    for (const unsubscribe of subscriptions) unsubscribe?.();
    for (const [artifactId, document] of [...documents])
      closeDocument(artifactId, document);
    poolPresence.close();
    computerPresence.close();
  }

  return {
    inspect(): ReturnWaitInspection {
      return {
        blocker,
        poolAwayMs: away.clock?.countedMs ?? 0,
        documents: [...openDocuments()].map((artifactId) => ({
          artifactId,
          served: computerServes(artifactId),
          position: readSeq(successor, artifactId),
          required: servesReadOnly(artifactId)
            ? null
            : requiredPosition(artifactId),
        })),
      };
    },
    waitForCandidate(): void {
      if (ended) return;
      if (poolAwayState === undefined) dropPoolAwayClock();
      else pausePoolAwayClock();
      blocker = computerConnected() ? "snapshot" : "target-transport";
      sendAgain("the computer has not rejoined the task");
    },
    advance(): boolean {
      if (ended) return true;
      // Opening a document publishes on the computer's store, which asks again.
      if (advancing) {
        staleStep = true;
        return false;
      }
      advancing = true;
      try {
        let mayMove = step();
        while (staleStep) {
          staleStep = false;
          mayMove = step();
        }
        return mayMove;
      } finally {
        advancing = false;
      }
    },
    end(): void {
      if (ended) return;
      sendAgain("the return ended");
      finish();
    },
    moved(): void {
      if (ended) return;
      closePause("moved");
      finish();
    },
  };
}
