import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { StoreApi } from "zustand";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { sessionKeyOf } from "@traycer-clients/shared/replica-runtime";
import type {
  RecordListRevision,
  RecordListStamp,
} from "@traycer/protocol/host/epic/record-list-revision";
import {
  subscribeRecordListDeltaStamps,
  type ShortRecordListChange,
} from "@/lib/records/record-list-delta-stamps";
import { holdsShortChatList } from "@/lib/chats/short-chat-list-membership";

/**
 * The stamp seam one revision-gated record poll uses: what to SEND on the next
 * dispatch, and where to put what an answer said.
 */
interface RecordListStampHold {
  readonly identity: string;
  readonly readsShortList: () => boolean;
  readonly snapshotFacts: () => string | null;
  /**
   * The stamp to send as `knownRevision`, or `null` for "I hold nothing, send
   * me a snapshot".
   *
   * Read at DISPATCH (from `useHostQuery`'s `buildRequest`), never at render:
   * the whole point is that it moves between two dispatches of one query key.
   */
  readonly read: () => RecordListStamp | null;
  /**
   * Hold what an answer's `listStamp` carried, along with where the store's
   * incomplete-apply counter stood when that answer was DISPATCHED.
   *
   * Callers must call this only for an answer they routed to a store. That
   * alone is not proof the store took it, which is why the second argument
   * exists: the apply crosses a fire-and-forget command bridge and the
   * request-time fence can hold rows back at the far end, long after this
   * returns. So the stamp is held provisionally and {@link read} re-checks the
   * counter at the next dispatch - if it moved, this answer (or one after it)
   * was applied incompletely and the stamp is dropped.
   *
   * The counter is captured at DISPATCH rather than compared at hold, because at
   * hold time the apply this stamp belongs to has not necessarily reached the
   * worker, let alone published its result. Binding it to the dispatch makes the
   * comparison correct in every interleaving: an incomplete apply's counter move
   * is always later than the dispatch of the answer that caused it, and later
   * than the dispatch of anything that raced ahead of the publish - so every
   * stamp from that window is dropped, and the first stamp captured after the
   * move survives.
   *
   * `null` for the stamp is a legitimate value to hold: it is what a host with
   * no revision to report answers, and it asks for a snapshot next time. `null`
   * for the counter is not a value at all - it means there was no store to read
   * at dispatch - and declines the hold outright.
   */
  readonly hold: (
    stamp: RecordListStamp | null,
    snapshotIncompleteSeqAtDispatch: number | null,
    rowSetGenerationAtDispatch: number | null,
    snapshotFacts: string | null,
  ) => void;
  /**
   * Move the held stamp forward with NO dispatch behind it - what a push
   * delta's immediate successor does.
   *
   * Separate from {@link hold} rather than `hold(next, <some counter>)`,
   * because there is no dispatch here to bind a counter to and neither
   * argument a caller could pass is right. `null` declines the hold and costs
   * a snapshot on every delta, which is the entire saving. Re-reading the
   * counter binds the stamp to NOW rather than to the dispatch that produced
   * the rows - so a stamp already invalidated by an incomplete apply would be
   * re-issued a clean binding, which is the hole {@link hold}'s dispatch
   * capture exists to close.
   *
   * The right answer is the binding the stamp ALREADY carries - the row set is
   * the one that dispatch produced plus this delta - so this preserves it and
   * changes only the revision.
   *
   * It re-checks that binding first and declines when nothing valid is held.
   * Today's only caller reads {@link read} immediately before (it needs the
   * held revision to recognise the successor at all), which makes the check
   * redundant FOR THAT CALLER and equivalent to re-reading the counter. It is
   * kept so the guarantee is this function's own rather than a property of
   * one call site: the laundering above is what a caller without that read
   * would otherwise get.
   */
  readonly advance: (stamp: RecordListStamp) => void;
}

interface HeldStamp {
  readonly stamp: RecordListStamp | null;
  readonly snapshotIncompleteSeq: number | null;
  readonly rowSetGeneration: number | null;
  readonly snapshotFacts: string | null;
}

// Query observers for a task share both the rows and their proof. A newly
// mounted tab can dispatch before its effects have seen the cached answer.
const stampsByStore = new WeakMap<
  StoreApi<OpenEpicState>,
  RecordListStampHold
>();

export function useRecordListStamp(
  store: StoreApi<OpenEpicState> | null,
  epicId: string,
  viewerUserId: string,
  hostId: string | null,
): RecordListStampHold {
  return useMemo(() => {
    const identity = sessionKeyOf(
      hostId === null ? [epicId, viewerUserId] : [epicId, viewerUserId, hostId],
    );
    const existing = store === null ? undefined : stampsByStore.get(store);
    if (existing?.identity === identity) return existing;

    let held: HeldStamp | null = null;
    const validHeld = (): HeldStamp | null => {
      if (store === null || held === null) return null;
      const state = store.getState();
      if (
        state.chatSnapshotIncompleteSeq !== held.snapshotIncompleteSeq ||
        state.chatRecordRefs.viewerGeneration !== held.rowSetGeneration
      ) {
        return null;
      }
      return held;
    };
    const holder: RecordListStampHold = {
      identity,
      readsShortList: () => store !== null && holdsShortChatList(store),
      snapshotFacts: () => held?.snapshotFacts ?? null,
      read: () => validHeld()?.stamp ?? null,
      hold: (stamp, snapshotIncompleteSeq, rowSetGeneration, snapshotFacts) => {
        held = {
          stamp,
          snapshotIncompleteSeq,
          rowSetGeneration,
          snapshotFacts,
        };
      },
      advance: (stamp) => {
        const current = validHeld();
        if (current !== null) held = { ...current, stamp };
      },
    };
    if (store !== null) stampsByStore.set(store, holder);
    return holder;
  }, [store, epicId, viewerUserId, hostId]);
}

/**
 * One of the record projection's counters, read reactively off an open-epic
 * store, or `null` with no session.
 *
 * Both record hooks need this and neither needs a slice: the counters are
 * plain numbers on the projection, so `useSyncExternalStore` over the store's
 * own subscribe is the whole mechanism and a selector library would only add
 * an equality function for `===`.
 */
export function useProjectedRecordCounter(
  subscribeToStore: (onChange: () => void) => () => void,
  readCounter: () => number | null,
): number | null {
  return useSyncExternalStore(subscribeToStore, readCounter, readCounter);
}

// One subscription per shared stamp. Every distinct stream delivery must
// pass the successor check exactly once, including a replay of the same frame.
interface StreamObservers {
  readonly readers: Set<(gap: RecordListRevision) => void>;
  readonly unsubscribe: () => void;
}

const streamObservers = new WeakMap<RecordListStampHold, StreamObservers>();

function frameForList(
  shortList: boolean,
  whole: RecordListRevision,
  short: ShortRecordListChange | null,
): {
  readonly revision: RecordListRevision;
  readonly step: number;
  readonly applied: boolean;
} | null {
  if (!shortList) return { revision: whole, step: 1, applied: true };
  if (short === null || short.revision === null) return null;
  const step = short.concernsList ? 1 : 0;
  return {
    revision: short.revision,
    step,
    applied: short.applied || step === 0,
  };
}

function observeRevisions(
  epicId: string,
  stamp: RecordListStampHold,
  refetch: (gap: RecordListRevision) => void,
): () => void {
  let observers = streamObservers.get(stamp);
  if (observers === undefined) {
    const readers = new Set<(gap: RecordListRevision) => void>();
    const unsubscribe = subscribeRecordListDeltaStamps(
      epicId,
      (whole, short) => {
        const current = stamp.read();
        if (current === null) return;
        const frame = frameForList(stamp.readsShortList(), whole, short);
        if (frame === null) return;
        const { revision, step, applied } = frame;
        if (
          applied &&
          revision.epoch !== "unstamped" &&
          current.epoch === revision.epoch &&
          revision.revision === current.revision + step
        ) {
          if (step !== 0)
            stamp.advance({ ...current, revision: revision.revision });
          return;
        }
        stamp.hold(null, null, null, null);
        const first = readers.values().next();
        if (!first.done) first.value(revision);
      },
    );
    observers = { readers, unsubscribe };
    streamObservers.set(stamp, observers);
  }
  const { readers, unsubscribe } = observers;
  readers.add(refetch);
  return () => {
    readers.delete(refetch);
    if (readers.size !== 0) return;
    unsubscribe();
    streamObservers.delete(stamp);
    // No observer can verify completeness while the stream is detached.
    stamp.hold(null, null, null, null);
  };
}

/**
 * Stage 2: keeps one record plane's held stamp current from the PUSH stream,
 * so an ordinary change stops costing a snapshot.
 *
 * ## The rule
 *
 * A delta's `listRevision` is the composite AFTER the write that produced it.
 * The plane applies and advances only for the immediate successor - same
 * epoch, `held + 1` - and asks for a snapshot for anything else.
 *
 * `+ 1` rather than "any forward jump", for the reason the protocol's own note
 * gives: a consumer that accepted a jump would silently skip the changes in
 * between, and those are exactly what it has no other way to learn. A gap is
 * therefore not an anomaly to tolerate but the signal the mechanism runs on -
 * it is how a doc-resident edit (which produces no delta at all), a missed
 * frame, or a host restart reaches this client. Every one of them lands here
 * as "not the successor" and is answered the same way: drop the stamp, re-read
 * the list.
 *
 * ## Why the epoch check is not redundant
 *
 * Revisions from two epochs do not compare, so `held.revision + 1` could match
 * by coincidence across a host restart or a re-hydrate. `UNSTAMPED_RECORD_LIST_REVISION`
 * makes that concrete rather than theoretical: a delta for an epic whose
 * registry is not hydrated ships with a bare epoch and its own counter, which
 * says nothing about this client's rows. Epoch first, always.
 *
 * ## Dropping the stamp on a gap, rather than leaving it stale
 *
 * Either one produces a snapshot - a stale stamp cannot match a revision that
 * has moved past it, and the host answers with rows. Dropping is what makes
 * the refetch happen ONCE: a burst of deltas arriving during a gap would
 * otherwise each find a non-null held stamp, each read as a gap, and each fire
 * another re-read. With the stamp dropped, the rest of the burst returns at
 * the `null` guard and the answer in flight brings the fresh stamp back.
 *
 * ## What it never does
 *
 * It does not apply rows. The mount routed those into the record tables before
 * announcing, and this is only the bookkeeping that stops the next poll from
 * re-shipping them. A plane holding nothing (`null`) is already asking for a
 * snapshot on every dispatch, so a delta has nothing to tell it.
 */
export function useRecordListStreamStamp(
  epicId: string,
  stamp: RecordListStampHold,
  // All tabs see the same revision object or incomplete-apply counter.
  // Pass it through so they can share the snapshot that repairs this gap.
  refetch: (gap: RecordListRevision | number) => void,
  /**
   * This plane's projected `deltaIncompleteSeq`, or `null` with no session.
   *
   * A move in it means a delta INTRODUCED a row the store cannot fully
   * state - a chat with no home, an agent with no session facet - so the
   * rows this client holds are not the rows the host's list describes, and
   * the stamp the same delta advanced is a claim to hold them.
   *
   * Read as a value rather than through the stamp's own getter, because
   * this is the one input that has to drive a RENDER: the counter crosses
   * the runtime worker's command bridge long after the delta was
   * announced, so there is no callback to hang the repair off.
   */
  deltaIncompleteSeq: number | null,
): void {
  // Through a ref so the subscription survives re-renders: `refetch` is read
  // at NOTIFICATION time, and re-subscribing whenever the query result object
  // is rebuilt (every render) would churn the channel for nothing.
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);
  // THE GAP RULE, reached by the other route.
  //
  // The delta whose apply turned out to be incomplete has already advanced
  // the held stamp by the time this fires - the announcement is synchronous
  // and the apply is not - so this is the correction, not a pre-check. It is
  // the same two moves a non-contiguous revision makes, and for the same
  // reason: this client cannot describe the list it just claimed to hold, and
  // only a snapshot can fix that.
  //
  // Not folded into the dispatch comparison (`snapshotIncompleteSeq`), which
  // would also work but only at the NEXT scheduled poll - up to 20s of a
  // just-created chat rendering as unadopted, with rename, archive, reparent
  // and delete closed on it. A delta has no dispatch of its own to bind to,
  // so there is nothing here for that mechanism to be the repair of.
  const seenDeltaIncompleteSeq = useRef(deltaIncompleteSeq);
  useEffect(() => {
    // A session's FIRST observed counter is its baseline, not a move. The ref
    // seeds from the first render's value, so a session that already has a
    // non-zero counter does not re-read on mount; with no session (`null`) it
    // forgets the baseline, so a store that arrives under a mounted hook seeds
    // it the same way instead of dropping a valid stamp and re-reading a fresh
    // answer.
    if (deltaIncompleteSeq === null) {
      seenDeltaIncompleteSeq.current = null;
      return;
    }
    if (seenDeltaIncompleteSeq.current === null) {
      seenDeltaIncompleteSeq.current = deltaIncompleteSeq;
      return;
    }
    if (seenDeltaIncompleteSeq.current === deltaIncompleteSeq) return;
    // Marked seen first, so one counter move costs exactly one re-read.
    seenDeltaIncompleteSeq.current = deltaIncompleteSeq;
    // The stamp goes regardless. It was advanced by a delta whose apply this
    // client cannot describe, so it may not be sent whatever repairs it.
    stamp.hold(null, null, null, null);
    // Re-read EVEN WITH A READ IN FLIGHT - `refetch` cancels a read that
    // carried a stamp and re-dispatches, and reads once more after one that
    // asked for a snapshot. A read already on the wire cannot be trusted to
    // state the field: one dispatched after the delta's announcement carried the
    // stamp that announcement advanced, so the host answers `unchanged`, no
    // row reaches the store, and that answer's own `hold` re-arms the stamp
    // dropped above. Every later poll is then `unchanged` too, and the row
    // stays unstated until the session is rebuilt. This is the create-then-
    // act path: a fork's own `invalidateEpicChatRecords` dispatches exactly
    // that read, and the fork's reparent, rename, archive and delete stay
    // closed until a reload. The re-dispatch reads the dropped stamp, so it
    // asks for a snapshot, fenced after the delta it repairs.
    refetchRef.current(deltaIncompleteSeq);
  }, [deltaIncompleteSeq, stamp]);
  useEffect(
    () => observeRevisions(epicId, stamp, (gap) => refetchRef.current(gap)),
    [epicId, stamp],
  );
}
