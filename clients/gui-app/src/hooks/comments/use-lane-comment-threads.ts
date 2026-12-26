import { useCallback, useRef, useSyncExternalStore } from "react";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * Which of the two sources answered for an artifact.
 *
 * Both are real, permanent sources - not a new path and a legacy one.
 * Every full host serves `epic.listCommentThreads`, so the poll always
 * answers there; only lane-serving hosts also push records. A poll answer is the normal
 * case, not the degraded one.
 */
export type CommentThreadsSource = "state-lane" | "poll";

export interface ArtifactCommentThreads {
  /**
   * `null` is UNKNOWN: neither source has said anything about this artifact.
   * An empty array is a real answer - "this artifact has zero threads" - and
   * the two must never render the same way. A surface that shows "no comments"
   * off `null` asserts something no frame said.
   */
  readonly threads: readonly CommentThreadWire[] | null;
  /** `null` exactly when {@link threads} is `null`. */
  readonly source: CommentThreadsSource | null;
}

/**
 * The lane slice's answer for one artifact, or `null` when it has none.
 *
 * A MISSING key is not an empty thread set - see the `CommentThreadsSlice` doc
 * comment. On a legacy connection every key is missing, permanently, because
 * `epic.subscribe@1` carries no comment records at all; that is the field's
 * true value there, not a placeholder.
 *
 * Pure and separate from the hook below so this distinction - the whole point
 * of the slice - is pinnable without a store fixture.
 */
export function selectLaneCommentThreads(
  byArtifactId: Readonly<Record<string, readonly CommentThreadWire[]>>,
  artifactId: string,
): readonly CommentThreadWire[] | null {
  // `noUncheckedIndexedAccess` is off, so `?? null` on the index read would be
  // flagged as an unnecessary condition AND would collapse a real empty array
  // into the same answer as a missing key.
  return Object.hasOwn(byArtifactId, artifactId)
    ? byArtifactId[artifactId]
    : null;
}

/**
 * {@link selectLaneCommentThreads} against the live epic store, or `null` when
 * this surface has no epic session at all.
 *
 * Reads ambient context, so it belongs to a surface's WIRING layer. The
 * components under `components/comments/` take the result as a prop and read
 * no ambient context of their own, which is what keeps them mountable outside
 * an epic session - and what lets their tests exercise both sources without
 * standing up a store.
 *
 * `useMaybeOpenEpicHandle` rather than `useEpicStore`, which THROWS outside a
 * provider. `CommentSidebarPanel` is deliberately shared between the desktop
 * left panel and the mobile switcher's comments category, and only the first
 * of those is inside an `EpicSessionProvider` today - so a hook that throws
 * takes the whole mobile surface down rather than degrading it.
 *
 * Returning `null` is not a special case invented for that: `null` is already
 * this function's word for "the lane has said nothing about this artifact",
 * and no epic session is the purest instance of it. The poll is on the
 * released floor and answers for every host, so the surface renders comments
 * from the source it would have used anyway. Same resolution, and the same
 * reasoning, as `use-chat-write-route.ts`'s session tolerance.
 */
export function useEpicLaneCommentThreads(
  artifactId: string,
): readonly CommentThreadWire[] | null {
  const handle = useMaybeOpenEpicHandle();
  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) =>
      handle === null ? () => {} : handle.store.subscribe(onStoreChange),
    [handle],
  );
  // Returns either the array the slice already holds or `null` - never a fresh
  // object - so `useSyncExternalStore` sees a stable snapshot.
  const getSnapshot = useCallback(
    (): readonly CommentThreadWire[] | null =>
      handle === null
        ? null
        : selectLaneCommentThreads(
            handle.store.getState().commentThreads.byArtifactId,
            artifactId,
          ),
    [handle, artifactId],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Whether this artifact has a thread nobody has resolved, as the lane knows. */
export function useHasOpenCommentThread(artifactId: string | null): boolean {
  const threads = useEpicLaneCommentThreads(artifactId ?? "");
  return threads?.some((thread) => !thread.resolved) ?? false;
}

const dropTrackerByHandle = new WeakMap<
  OpenEpicStoreHandle,
  { droppedAt: number | null }
>();

function syncHandleDroppedAt(
  tracker: { droppedAt: number | null },
  isOpen: boolean,
): number | null {
  if (isOpen) {
    tracker.droppedAt = null;
  } else if (tracker.droppedAt === null) {
    tracker.droppedAt = Date.now();
  }
  return tracker.droppedAt;
}

function readHandleDroppedAt(handle: OpenEpicStoreHandle): number | null {
  const isOpen = handle.store.getState().recordsTransportStatus === "open";
  let tracker = dropTrackerByHandle.get(handle);
  if (tracker === undefined) {
    tracker = { droppedAt: isOpen ? null : Date.now() };
    dropTrackerByHandle.set(handle, tracker);
    const tracked = tracker;
    // Track transitions once per epic session handle so a later-mounted
    // surface (e.g. opening the comments sidebar during a records-lane outage)
    // shares the same drop instant as already-mounted surfaces (e.g. canvas
    // pins) and resolves the exact same thread snapshot.
    handle.store.subscribe((state) => {
      syncHandleDroppedAt(tracked, state.recordsTransportStatus === "open");
    });
    return tracker.droppedAt;
  }
  return syncHandleDroppedAt(tracker, isOpen);
}

/**
 * WHEN this surface's state lane stopped pushing, for
 * {@link resolveArtifactCommentThreads}'s `laneDroppedAt`. `null` means it is
 * pushing right now.
 *
 * An INSTANT rather than the boolean this used to return, and the two are not
 * different information: the lane is live exactly when there is no drop
 * instant, so `laneDroppedAt === null` is the old `laneLive`. What the instant
 * adds is the ability to ORDER the two sources once the lane is down - see the
 * resolver, where a poll answer that predates the drop must not outrank the
 * rows the lane pushed after it.
 *
 * `recordsTransportStatus === "open"` - the RECORDS lane's own liveness, not
 * the blended `hostTransportStatus`.
 *
 * It used to read the blended slot, on the reasoning that the sync pill's
 * reconnecting arm reads it too (`lib/epic-sync-pill-state.ts`) and that a
 * comment list believing the lane while the pill said reconnecting would be
 * two answers to one question. The pill and this predicate turn out to be
 * asking DIFFERENT questions: the pill asks whether the session is connected,
 * where every lane's transition counts, while this asks whether the rows
 * below are still arriving. The blended slot is last-writer-wins across lanes,
 * so a records lane reconnecting under a live status lane still reported
 * `open` here and kept stale rows ahead of a refreshed poll.
 *
 * Outside an epic session there is no lane, so this stamps a drop at mount and
 * never clears it - matching {@link useEpicLaneCommentThreads}'s `null` and
 * letting the poll, which answers for every host, win unconditionally.
 */
export function useEpicLaneCommentThreadsDroppedAt(): number | null {
  const handle = useMaybeOpenEpicHandle();
  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) =>
      handle === null ? () => {} : handle.store.subscribe(onStoreChange),
    [handle],
  );
  // Outside an epic session (`handle === null`) there is no handle to key on,
  // so stamp once at mount and keep it stable for `useSyncExternalStore`.
  const nullHandleDroppedAtRef = useRef<number | null>(null);
  const getSnapshot = useCallback((): number | null => {
    if (handle !== null) {
      nullHandleDroppedAtRef.current = null;
      return readHandleDroppedAt(handle);
    }
    nullHandleDroppedAtRef.current ??= Date.now();
    return nullHandleDroppedAtRef.current;
  }, [handle]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/**
 * Use the lane's answer while connected, including an authoritative empty
 * list. After a disconnect, retain that answer until a post-drop read
 * completes. The unary answer can serve an artifact the lane has never read.
 */
export function resolveArtifactCommentThreads(args: {
  readonly laneThreads: readonly CommentThreadWire[] | null;
  readonly pollThreads: readonly CommentThreadWire[] | null;
  /**
   * When the state lane's transport stopped pushing, or `null` while it is up.
   * See {@link useEpicLaneCommentThreadsDroppedAt}.
   */
  readonly laneDroppedAt: number | null;
  /**
   * When the read that supplied this poll result was dispatched. A result
   * without a dispatch timestamp cannot supersede retained records.
   */
  readonly pollRequestedAt: number | null;
}): ArtifactCommentThreads {
  const { laneThreads, pollThreads, laneDroppedAt, pollRequestedAt } = args;
  if (laneThreads !== null && laneDroppedAt === null) {
    return { threads: laneThreads, source: "state-lane" };
  }
  // A late answer can contain an older snapshot. Only a read dispatched
  // strictly after the drop can supersede the retained lane.
  const pollRequestedAfterDrop =
    pollRequestedAt !== null &&
    laneDroppedAt !== null &&
    pollRequestedAt > laneDroppedAt;
  if (
    pollThreads !== null &&
    (laneThreads === null || pollRequestedAfterDrop)
  ) {
    return { threads: pollThreads, source: "poll" };
  }
  if (laneThreads !== null) {
    return { threads: laneThreads, source: "state-lane" };
  }
  return { threads: null, source: null };
}
