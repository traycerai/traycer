import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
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
 * How long the pool's sending may stay paused in the first try. Words typed in
 * a pause are only in this window, so a pause ends even when the computer is
 * merely slow. Each try that reaches its limit doubles the next one, so the
 * limit grows past the time the computer needs.
 */
const FIRST_PAUSE_LIMIT_MS = 30_000;

/** One server's copy of a document, and how often that server changed it. */
interface WatchedCopy {
  doc: Y.Doc | null;
  updates: number;
}

/** One document that is open in the window, held open on the computer. */
interface OpenDocument {
  readonly docKey: string;
  readonly release: () => void;
  readonly onComputer: WatchedCopy;
  readonly onPool: WatchedCopy;
  /**
   * The pool's copy as last read, and whether it is being read. Kept with this
   * opening of the document: nothing counts its changes while it is closed.
   */
  confirmed: { readonly stamp: string; readonly body: Uint8Array } | null;
  readsConfirmed: boolean;
  /**
   * `unknown`: the computer refused the document before it knew the artifact,
   * which this window has. `asked-again`: it knows it now and was asked again.
   */
  refusal: "unknown" | "asked-again" | null;
}

/** A document the computer had not reached when a try ended. */
interface MissedTarget {
  readonly publishedSeq: number | null;
  readonly computerStamp: string;
  readonly poolStamp: string;
}

/** What the last try that ended short of a move was still waiting for. */
interface MissedTry {
  readonly behind: Map<string, MissedTarget>;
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
 * Time decides nothing about a word: the limit only ends a try.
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
  /** While false the pool can answer nothing, so there is nothing to wait for. */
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
  let pauseLimitMs = FIRST_PAUSE_LIMIT_MS;
  let missed: MissedTry | null = null;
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

  function computerCopy(artifactId: string): Y.Doc | null {
    const state = successor.store.getState();
    return state.artifactRooms.stateByArtifactId[artifactId] === "ready" &&
      !state.isArtifactBodyReconnecting(artifactId)
      ? (state.getArtifactFragment(artifactId)?.doc ?? null)
      : null;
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

  function computerMinor(artifactId: string) {
    return successor.documentStreamMinor?.(artifactId) ?? "unknown";
  }

  function isOnChain(artifactId: string): boolean {
    return outgoing.bodiesOnChain?.().has(artifactId) === true;
  }

  /** Changes with everything the proof reads of the computer. */
  function computerStamp(artifactId: string, document: OpenDocument): string {
    return JSON.stringify([
      successor.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
        artifactId
      ],
      document.onComputer.updates,
      readSeq(successor, artifactId),
      computerMinor(artifactId),
    ]);
  }

  /** Changes with everything the proof reads of the pool. */
  function poolStamp(artifactId: string, document: OpenDocument): string {
    return JSON.stringify([
      confirmedRevision(artifactId),
      document.onPool.updates,
      readSeq(outgoing, artifactId),
      isOnChain(artifactId),
    ]);
  }

  function closeDocument(artifactId: string, document: OpenDocument): void {
    documents.delete(artifactId);
    missed?.behind.delete(artifactId);
    document.onComputer.doc?.off("update", noteServerUpdate);
    document.onPool.doc?.off("update", noteServerUpdate);
    document.release();
  }

  function noteServerUpdate(
    _update: Uint8Array,
    _origin: unknown,
    doc: Y.Doc,
    transaction: Y.Transaction,
  ): void {
    if (transaction.local) return;
    for (const { onComputer, onPool } of documents.values()) {
      for (const copy of [onComputer, onPool])
        if (copy.doc === doc) copy.updates += 1;
    }
    noteChange();
  }

  function watchCopy(copy: WatchedCopy, doc: Y.Doc | null): void {
    if (doc === copy.doc) return;
    copy.doc?.off("update", noteServerUpdate);
    doc?.on("update", noteServerUpdate);
    copy.doc = doc;
    copy.updates += 1;
  }

  /** Holds exactly the documents that are open in the window now. */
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
          onComputer: { doc: null, updates: 0 },
          onPool: { doc: null, updates: 0 },
          confirmed: null,
          readsConfirmed: false,
          refusal: null,
        });
      }
      const document = documents.get(artifactId);
      if (document === undefined) continue;
      const readDoc = (handle: OpenEpicStoreHandle) =>
        handle.store.getState().getArtifactFragment(artifactId)?.doc ?? null;
      watchCopy(document.onComputer, readDoc(successor));
      watchCopy(document.onPool, readDoc(outgoing));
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
   * The pool's copy as it stands now, with other people's words in it, or null
   * while it is being read. The computer's copy has those words too, so an
   * older read would not compare as the same text.
   */
  function confirmedBody(
    artifactId: string,
    document: OpenDocument,
  ): Uint8Array | null {
    const stamp = poolStamp(artifactId, document);
    if (document.confirmed?.stamp === stamp) return document.confirmed.body;
    if (document.readsConfirmed) return null;
    document.readsConfirmed = true;
    void (outgoing.readConfirmedBody?.(artifactId) ?? Promise.resolve(null))
      .catch((cause: unknown) => {
        appLogger.error(
          "[epic-return] could not read the confirmed document",
          { epicId, artifactId },
          cause,
        );
        return null;
      })
      .then((answer) => {
        document.readsConfirmed = false;
        if (documents.get(artifactId) !== document) return;
        // A change during the read can be missing from it: read once more.
        const isCurrent = poolStamp(artifactId, document) === stamp;
        if (answer !== null && isCurrent)
          document.confirmed = { stamp, body: answer.body };
        if (answer !== null || !isCurrent) noteChange();
      });
    return null;
  }

  /**
   * What the computer's copy must hold before the move: the edits the pool
   * confirmed to this window, or the copy this window typed on when none of
   * its typing was sent. Null when this window has written nothing here.
   */
  function requiredCopy(
    artifactId: string,
  ): { readonly publishedSeq: number | null } | null {
    const delivery = outgoing.readBodyDelivery?.(artifactId);
    if (delivery === undefined) return null;
    if (delivery.confirmed !== null) return delivery.confirmed;
    return delivery.owed
      ? { publishedSeq: readSeq(outgoing, artifactId) }
      : null;
  }

  /**
   * The same for everything the pool's copy has, other people's words
   * included: the position of the whole copy, or null without one.
   */
  function wholeCopy(artifactId: string): {
    readonly publishedSeq: number | null;
  } {
    const stated = readSeq(outgoing, artifactId);
    const confirmed = outgoing.readBodyDelivery?.(artifactId).confirmed ?? null;
    if (confirmed === null) return { publishedSeq: stated };
    return {
      publishedSeq:
        confirmed.publishedSeq === null
          ? null
          : Math.max(confirmed.publishedSeq, stated ?? 0),
    };
  }

  function computerHolds(
    artifactId: string,
    document: OpenDocument,
    copy: Y.Doc,
    required: { readonly publishedSeq: number | null } | null,
  ): boolean {
    const publishedSeq = readSeq(successor, artifactId);
    const comparesText =
      required !== null &&
      (required.publishedSeq === null || publishedSeq === null);
    return (
      judgeSuccessorBody({
        artifactId,
        onChain: isOnChain(artifactId),
        confirmed:
          required === null
            ? null
            : {
                hostId: POOL_HOST_ID,
                publishedSeq: required.publishedSeq,
                body: comparesText ? confirmedBody(artifactId, document) : null,
              },
        successor: {
          hostId: successorHostId,
          documentMinor: computerMinor(artifactId),
          publishedSeq,
          body: comparesText ? Y.encodeStateAsUpdate(copy) : null,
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
    return [...documents].flatMap(([artifactId, document]) => {
      const copy = computerCopy(artifactId);
      const sourceDocGuid = guidOf(outgoing, artifactId);
      const successorDocGuid = guidOf(successor, artifactId);
      return copy !== null &&
        sourceDocGuid !== undefined &&
        successorDocGuid !== undefined &&
        computerHolds(artifactId, document, copy, wholeCopy(artifactId))
        ? [{ source: outgoing, artifactId, sourceDocGuid, successorDocGuid }]
        : [];
    });
  }

  /**
   * A copy that takes no edits is not waited for, as a refused document is
   * not. The pool still has to answer for it.
   */
  function documentsBehind(): string[] {
    return [...documents].flatMap(([artifactId, document]) => {
      const copy = computerCopy(artifactId);
      return copy !== null &&
        !servesReadOnly(artifactId) &&
        !computerHolds(artifactId, document, copy, requiredCopy(artifactId))
        ? [artifactId]
        : [];
    });
  }

  function involvedDocuments(open: Iterable<string>): string[] {
    return [...new Set([...open, ...(outgoing.undeliveredBodyIds?.() ?? [])])];
  }

  // ── The pause ─────────────────────────────────────────────────────────────

  function startPause(): void {
    const pause = outgoing.pauseBodySending?.();
    if (pause === undefined) return;
    void pause.settled.then(noteChange);
    running = {
      pause,
      startedAt: Date.now(),
      timer: window.setTimeout(reachLimit, pauseLimitMs),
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
    const behind = new Map<string, MissedTarget>();
    for (const artifactId of documentsBehind()) {
      const document = documents.get(artifactId);
      if (document === undefined) continue;
      behind.set(artifactId, {
        publishedSeq: requiredCopy(artifactId)?.publishedSeq ?? null,
        computerStamp: computerStamp(artifactId, document),
        poolStamp: poolStamp(artifactId, document),
      });
    }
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
    pauseLimitMs *= 2;
    sendAgain(
      missed.unanswered.size > 0
        ? "the pool had not answered every batch in time"
        : "the computer had not taken in every answer in time",
    );
    noteChange();
  }

  function reachedTarget(
    artifactId: string,
    document: OpenDocument,
    copy: Y.Doc,
    target: MissedTarget,
  ): boolean {
    const seq = readSeq(successor, artifactId);
    if (target.publishedSeq !== null && seq !== null)
      return seq >= target.publishedSeq;
    // By text the pool can be the one that had to catch up. The person's own
    // typing changes the pool too, so there only a proof counts: a computer
    // that is stuck would otherwise be paused for at every answer.
    return (
      computerStamp(artifactId, document) !== target.computerStamp ||
      (poolStamp(artifactId, document) !== target.poolStamp &&
        computerHolds(artifactId, document, copy, requiredCopy(artifactId)))
    );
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
    for (const [artifactId, target] of missed.behind) {
      const document = documents.get(artifactId);
      const copy = computerCopy(artifactId);
      // Closed since, or one the window no longer waits for: every document
      // without a copy has been refused for good by now.
      if (document === undefined || copy === null || servesReadOnly(artifactId))
        continue;
      if (!reachedTarget(artifactId, document, copy, target)) return false;
    }
    return true;
  }

  /** Why a pause could not end in a move as things stand, or null. */
  function obstacleToMove(involved: readonly string[]): string | null {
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
      documentsBehind().length > 0 &&
      [...documents.values()].every(({ readsConfirmed }) => !readsConfirmed)
    );
  }

  function step(): boolean {
    if (computerTooOld()) {
      sendAgain("the computer is too old for a document");
      return false;
    }
    proved = [];
    if (!poolServes()) return true;
    const open = new Set(outgoing.mountedBodyIds?.() ?? []);
    holdOpenDocuments(open);
    const served = [...open].every(
      (artifactId) =>
        computerCopy(artifactId) !== null || computerRefused(artifactId),
    );
    const involved = involvedDocuments(open);
    if (
      mayMoveToComputer() &&
      served &&
      involved.every(poolAnswered) &&
      documentsBehind().length === 0
    ) {
      proved = provedSuccessions();
      return true;
    }
    const obstacle = served
      ? obstacleToMove(involved)
      : "the computer does not serve every document";
    if (obstacle !== null) {
      if (running !== null && lacksWordForGood(involved)) missed = missedNow();
      sendAgain(obstacle);
    } else if (
      running === null &&
      involved.some(
        (artifactId) => outgoing.readBodyDelivery?.(artifactId).owed === true,
      ) &&
      reachedLastTry()
    )
      startPause();
    return false;
  }

  function finish(): void {
    ended = true;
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
