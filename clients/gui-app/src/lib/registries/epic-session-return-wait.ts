import * as Y from "yjs";
import { appLogger } from "@/lib/logger";
import { judgeSuccessorBody } from "@/stores/epics/open-epic/runtime/judge-successor-body";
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

/** One document that is open in the window, held open on the computer. */
interface OpenDocument {
  readonly docKey: string;
  readonly release: () => void;
  /** The copy whose updates are watched, and how many have come in. */
  watched: Y.Doc | null;
  updates: number;
  /**
   * `unknown`: the computer refused the document before it knew the artifact,
   * which this window has. `asked-again`: it knows it now and was asked again.
   */
  refusal: "unknown" | "asked-again" | null;
}

/** A document the computer had not reached when a try met its limit. */
interface MissedTarget {
  readonly publishedSeq: number | null;
  readonly stamp: string;
}

/** What the last try that met its limit was still waiting for. */
interface MissedTry {
  readonly behind: ReadonlyMap<string, MissedTarget>;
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
  poolServes,
  computerTooOld,
  onChange,
}: {
  readonly outgoing: OpenEpicStoreHandle;
  readonly successor: OpenEpicStoreHandle;
  /** While false the pool can answer nothing, so there is nothing to wait for. */
  readonly poolServes: () => boolean;
  /** The computer can never serve a document this window knows. */
  readonly computerTooOld: () => boolean;
  readonly onChange: () => void;
}): EpicSessionReturnWait {
  const { epicId } = outgoing;
  const documents = new Map<string, OpenDocument>();
  const confirmedBodies = new Map<
    string,
    { readonly revision: number; readonly body: Uint8Array }
  >();
  const confirmedReads = new Set<string>();
  let ended = false;
  let advancing = false;
  let staleStep = false;
  let changeQueued = false;
  let running: RunningPause | null = null;
  let pauseLimitMs = FIRST_PAUSE_LIMIT_MS;
  let missed: MissedTry | null = null;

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

  // ── The computer ──────────────────────────────────────────────────────────

  function computerUp(): boolean {
    const state = successor.store.getState();
    return (
      !isEpicSessionHandleDead(successor) &&
      state.hostTransportStatus === "open" &&
      state.cloudSyncStatus === "connected"
    );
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

  function computerSeq(artifactId: string): number | null {
    return (
      successor.store.getState().artifactRooms.bodyPublishedSeqByArtifactId?.[
        artifactId
      ] ?? null
    );
  }

  /** Changes with everything that can make the computer's copy a later one. */
  function copyStamp(artifactId: string, document: OpenDocument): string {
    const generation =
      successor.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
        artifactId
      ];
    return `${generation ?? ""}/${computerSeq(artifactId) ?? ""}/${document.updates}`;
  }

  function closeDocument(artifactId: string, document: OpenDocument): void {
    documents.delete(artifactId);
    document.watched?.off("update", noteDocumentUpdate);
    document.release();
  }

  function noteDocumentUpdate(
    _update: Uint8Array,
    _origin: unknown,
    doc: Y.Doc,
  ): void {
    for (const document of documents.values()) {
      if (document.watched === doc) document.updates += 1;
    }
    noteChange();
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
          watched: null,
          updates: 0,
          refusal: null,
        });
      }
      watchCopy(artifactId);
    }
  }

  function watchCopy(artifactId: string): void {
    const document = documents.get(artifactId);
    if (document === undefined) return;
    const copy =
      successor.store.getState().getArtifactFragment(artifactId)?.doc ?? null;
    if (copy === document.watched) return;
    document.watched?.off("update", noteDocumentUpdate);
    copy?.on("update", noteDocumentUpdate);
    document.watched = copy;
    document.updates += 1;
  }

  /**
   * Whether the computer refused the document for good. Not when it refused an
   * artifact it has not heard of yet, such as one made on the pool a moment
   * ago: it is asked again once its records have it.
   */
  function computerRefused(artifactId: string): boolean {
    const document = documents.get(artifactId);
    const state = successor.store.getState();
    if (document === undefined) return false;
    if (state.artifactRooms.reconnectingByArtifactId?.[artifactId] === true) {
      if (document.refusal === "asked-again") document.refusal = null;
      return false;
    }
    if (state.artifactRooms.stateByArtifactId[artifactId] !== "unavailable")
      return false;
    if (document.refusal === "asked-again") return false;
    if (Object.hasOwn(state.artifacts.byId, artifactId)) {
      if (document.refusal === null) return true;
      document.refusal = "asked-again";
      state.retryArtifactBody(artifactId);
      return false;
    }
    if (
      Object.hasOwn(state.deletedArtifacts.byId, artifactId) ||
      !Object.hasOwn(outgoing.store.getState().artifacts.byId, artifactId)
    )
      return true;
    document.refusal = "unknown";
    return false;
  }

  // ── Proof ─────────────────────────────────────────────────────────────────

  /** The confirmed text at `revision`, asked for when it is not here yet. */
  function confirmedBody(
    artifactId: string,
    revision: number,
  ): Uint8Array | null {
    const held = confirmedBodies.get(artifactId);
    if (held?.revision === revision) return held.body;
    if (confirmedReads.has(artifactId)) return null;
    confirmedReads.add(artifactId);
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
        confirmedReads.delete(artifactId);
        if (answer !== null) confirmedBodies.set(artifactId, answer);
        // Without an answer only a newer confirmation is worth another read.
        const latest = outgoing.readBodyDelivery?.(artifactId).confirmed;
        if (answer !== null || latest?.revision !== revision) noteChange();
      });
    return null;
  }

  function computerHolds(artifactId: string, copy: Y.Doc): boolean {
    const confirmed = outgoing.readBodyDelivery?.(artifactId).confirmed ?? null;
    const publishedSeq = computerSeq(artifactId);
    const comparesText =
      confirmed !== null &&
      (confirmed.publishedSeq === null || publishedSeq === null);
    return (
      judgeSuccessorBody({
        artifactId,
        onChain: outgoing.bodiesOnChain?.().has(artifactId) === true,
        confirmed:
          confirmed === null
            ? null
            : {
                publishedSeq: confirmed.publishedSeq,
                body: comparesText
                  ? confirmedBody(artifactId, confirmed.revision)
                  : null,
              },
        successor: {
          documentMinor:
            successor.documentStreamMinor?.(artifactId) ?? "unknown",
          publishedSeq,
          body: comparesText ? Y.encodeStateAsUpdate(copy) : null,
        },
      }) === "holds"
    );
  }

  /**
   * A copy that takes no edits is not waited for, as a refused document is
   * not. The pool still has to answer for it.
   */
  function documentsBehind(): string[] {
    return [...documents.keys()].filter((artifactId) => {
      const copy = computerCopy(artifactId);
      return (
        copy !== null &&
        !servesReadOnly(artifactId) &&
        !computerHolds(artifactId, copy)
      );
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

  function confirmedRevision(artifactId: string): number | null {
    return outgoing.readBodyDelivery?.(artifactId).confirmed?.revision ?? null;
  }

  function reachLimit(): void {
    if (ended) return;
    const behind = new Map<string, MissedTarget>();
    for (const artifactId of documentsBehind()) {
      const document = documents.get(artifactId);
      if (document === undefined) continue;
      const confirmed = outgoing.readBodyDelivery?.(artifactId).confirmed;
      behind.set(artifactId, {
        publishedSeq: confirmed?.publishedSeq ?? null,
        stamp: copyStamp(artifactId, document),
      });
    }
    const unanswered = new Map(
      involvedDocuments(documents.keys())
        .filter((artifactId) => !poolAnswered(artifactId))
        .map((artifactId) => [artifactId, confirmedRevision(artifactId)]),
    );
    missed = { behind, unanswered };
    pauseLimitMs *= 2;
    sendAgain(
      unanswered.size > 0
        ? "the pool had not answered every batch in time"
        : "the computer had not taken in every answer in time",
    );
    noteChange();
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
    for (const [artifactId, { publishedSeq, stamp }] of missed.behind) {
      const document = documents.get(artifactId);
      if (document === undefined) continue;
      const seq = computerSeq(artifactId);
      const reached =
        publishedSeq === null || seq === null
          ? copyStamp(artifactId, document) !== stamp
          : seq >= publishedSeq;
      if (!reached) return false;
    }
    return true;
  }

  function step(): boolean {
    if (computerTooOld()) {
      sendAgain("the computer is too old for a document");
      return false;
    }
    if (!poolServes()) return true;
    const open = new Set(outgoing.mountedBodyIds?.() ?? []);
    holdOpenDocuments(open);
    const up = computerUp();
    const served = [...open].every(
      (artifactId) =>
        computerCopy(artifactId) !== null ||
        (up && computerRefused(artifactId)),
    );
    const involved = involvedDocuments(open);
    if (
      served &&
      involved.every(poolAnswered) &&
      documentsBehind().length === 0
    )
      return true;
    if (!up) sendAgain("the computer or its cloud is away");
    else if (!served) sendAgain("the computer does not serve every document");
    else if (involved.some(poolReconnects))
      sendAgain("a document reconnects to the pool");
    else if (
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
      finish();
    },
  };
}
