import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactPublishedSeqDemand } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { appLogger } from "@/lib/logger";
import { judgeSuccessorBody } from "@/stores/epics/open-epic/runtime/judge-successor-body";
import {
  noteProvedBodySource,
  type BodySuccession,
} from "@/stores/epics/open-epic/runtime/worker/proved-body-sources";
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
 * handshake and 15 s to open. Shorter, and a window leaves a pool that was about
 * to answer its last batch.
 */
const POOL_AWAY_LIMIT_MS = 90_000;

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

export interface EpicSessionReturnWait {
  /**
   * Takes the wait as far as it goes now. True when the window may move: the
   * caller must then move it in this same turn, or ask again.
   */
  readonly advance: () => boolean;
  /** Ends the wait on the pool, which sends again. */
  readonly end: () => void;
  /** Ends the wait after the move. Nothing more goes to the pool. */
  readonly moved: () => void;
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
 * A pool whose connection only reconnects can still answer. A window that is
 * not finished with it waits for it too, with nothing paused.
 *
 * Time decides nothing about a word: the limit only ends a try. Only a pool
 * that stays out of reach is given up after a time.
 */
export function createEpicSessionReturnWait({
  outgoing,
  successor,
  successorHostId,
  needsCloud,
  poolServes,
  computerTooOld,
  onChange,
}: {
  readonly outgoing: OpenEpicStoreHandle;
  readonly successor: OpenEpicStoreHandle;
  readonly successorHostId: string;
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
}): EpicSessionReturnWait {
  const { epicId } = outgoing;
  const documents = new Map<string, OpenDocument>();
  let ended = false;
  let advancing = false;
  let staleStep = false;
  let changeQueued = false;
  let running: RunningPause | null = null;
  let missed: MissedTry | null = null;
  let poolAwayTimer: number | null = null;
  let poolGivenUp = false;
  let proved: readonly BodySuccession[] = [];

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

  const subscriptions = [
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

  /** Starts the time over in a step that finds the pool back or the computer away. */
  function watchPoolAway(isAway: boolean): void {
    if (isAway === (poolAwayTimer !== null)) return;
    poolGivenUp = false;
    if (poolAwayTimer !== null) window.clearTimeout(poolAwayTimer);
    poolAwayTimer = isAway
      ? window.setTimeout(() => {
          poolGivenUp = true;
          noteChange();
        }, POOL_AWAY_LIMIT_MS)
      : null;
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
   * ago: it is asked again once its records have it.
   */
  function computerRefused(artifactId: string): boolean {
    const state = successor.store.getState();
    const isKnown = Object.hasOwn(state.artifacts.byId, artifactId);
    // Before the lease: a session that has no row for it may open none. A
    // deletion is final with or without the computer's cloud.
    if (!isKnown && Object.hasOwn(state.deletedArtifacts.byId, artifactId))
      return true;
    const document = documents.get(artifactId);
    if (document === undefined || !computerUp()) return false;
    if (state.artifactRooms.reconnectingByArtifactId?.[artifactId] === true) {
      if (document.refusal === "asked-again") document.refusal = null;
      return false;
    }
    if (state.artifactRooms.stateByArtifactId[artifactId] !== "unavailable")
      return false;
    if (document.refusal === "asked-again") return false;
    if (isKnown) {
      if (document.refusal === null) return true;
      document.refusal = "asked-again";
      state.retryArtifactBody(artifactId);
      return false;
    }
    if (!Object.hasOwn(outgoing.store.getState().artifacts.byId, artifactId))
      return true;
    document.refusal = "unknown";
    return false;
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
   * The same for everything the pool's copy has, other people's words
   * included.
   */
  function wholePosition(artifactId: string): number | null {
    const stated = readSeq(outgoing, artifactId);
    const confirmed = outgoing.readBodyDelivery?.(artifactId).confirmed ?? null;
    if (confirmed === null) return stated;
    return confirmed.publishedSeq === null
      ? null
      : Math.max(confirmed.publishedSeq, stated ?? 0);
  }

  /**
   * Only two positions show whether a copy has taken in an edit. Where one is
   * missing there is nothing to wait for: the window moves once the pool has
   * answered, and what it confirmed is settled after the move.
   */
  function computerHolds(artifactId: string, position: number | null): boolean {
    const publishedSeq = readSeq(successor, artifactId);
    return (
      judgeSuccessorBody({
        artifactId,
        onChain: true,
        confirmed:
          position === null || publishedSeq === null
            ? null
            : { hostId: POOL_HOST_ID, publishedSeq: position, body: null },
        successor: {
          hostId: successorHostId,
          documentMinor:
            successor.documentStreamMinor?.(artifactId) ?? "unknown",
          publishedSeq,
          body: null,
        },
      }) === "holds"
    );
  }

  /**
   * The documents whose copy on the computer has everything the pool's copy
   * has. What this window types last is placed against that, and a later copy
   * can not always show it.
   */
  function provedSuccessions(): BodySuccession[] {
    const guidOf = (handle: OpenEpicStoreHandle, artifactId: string) =>
      handle.store.getState().artifactRooms.docGuidByArtifactId?.[artifactId];
    return [...documents.keys()].flatMap((artifactId) => {
      const position = wholePosition(artifactId);
      const sourceDocGuid = guidOf(outgoing, artifactId);
      const successorDocGuid = guidOf(successor, artifactId);
      return position !== null &&
        readSeq(successor, artifactId) !== null &&
        computerServes(artifactId) &&
        sourceDocGuid !== undefined &&
        successorDocGuid !== undefined &&
        computerHolds(artifactId, position)
        ? [{ source: outgoing, artifactId, sourceDocGuid, successorDocGuid }]
        : [];
    });
  }

  /**
   * A copy that takes no edits is not waited for, as a refused document is
   * not. The pool still has to answer for it.
   */
  function documentsBehind(): string[] {
    return [...documents.keys()].filter(
      (artifactId) =>
        computerServes(artifactId) &&
        !servesReadOnly(artifactId) &&
        !computerHolds(artifactId, requiredPosition(artifactId)),
    );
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
      epicId,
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
    if (involved.some(poolReconnects))
      return "a document reconnects to the pool";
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

  /** The step for a pool whose connection is away. */
  function stepWhilePoolAway(involved: readonly string[]): boolean {
    if (poolGivenUp || involved.every(finishedWithPool)) return true;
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
    const poolAway = !poolConnected();
    watchPoolAway(poolAway && computerConnected());
    if (computerTooOld()) {
      statePublishedSeqNeeds(false);
      sendAgain("the computer is too old for a document");
      return false;
    }
    proved = [];
    if (!poolServes()) return true;
    const open = openDocuments();
    holdOpenDocuments(open);
    statePublishedSeqNeeds(true);
    const involved = involvedDocuments(open);
    if (involved.length === 0) return true;
    if (poolAway) return stepWhilePoolAway(involved);
    const served = [...open].every(
      (artifactId) => computerServes(artifactId) || computerRefused(artifactId),
    );
    if (
      mayMoveToComputer() &&
      served &&
      involved.every(poolAnswered) &&
      documentsBehind().length === 0
    ) {
      proved = provedSuccessions();
      return true;
    }
    tryPause(obstacleToMove(served, involved), involved);
    return false;
  }

  function finish(): void {
    ended = true;
    watchPoolAway(false);
    for (const unsubscribe of subscriptions) unsubscribe?.();
    for (const [artifactId, document] of [...documents])
      closeDocument(artifactId, document);
  }

  return {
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
      for (const succession of proved)
        noteProvedBodySource(succession, "by-word");
      finish();
    },
  };
}
