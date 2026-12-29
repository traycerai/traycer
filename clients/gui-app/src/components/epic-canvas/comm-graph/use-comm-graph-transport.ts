/**
 * The transport: what the bar shows of the epic's time cursor, and what its
 * controls ask for. It moves the cursor for a press and for nothing else: play's
 * tick, and what a position comes to as messages are held, are the tile's
 * (`use-comm-graph-playback.ts`).
 *
 * THE CURSOR IS WHAT IS ASKED FOR. It moves at once, and every step counts from
 * it. A step onto a message that is not held yet waits for it, so no press is
 * lost while messages load, and is dropped if they cannot be. What is drawn is
 * the held feed's `position`, which follows once they are held.
 *
 * LIVE IS `cursor === null`, not a flag beside the cursor, and a place of its
 * own after the newest message: being held on that message is not live.
 */
import { useCallback, useEffect, useRef } from "react";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
} from "@/lib/comm-graph/held-feed";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphIsShown,
  commGraphKnownPlace,
} from "@/lib/comm-graph/comm-graph-transport";
import { takeCommGraphSteps } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import {
  readCommGraphTimelineEpicState,
  useCommGraphCursor,
  useCommGraphPlaying,
  useCommGraphReturnCursor,
  useCommGraphSpeed,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

/**
 * Playback is EVENT-PACED, not wall-clock-paced: replaying real inter-event
 * gaps would sit still for the minutes an agent spent thinking. One step per
 * tick, scaled by speed, keeps a long session watchable.
 *
 * Re-exported from `lib/comm-graph/comm-graph-transport.ts`, which owns it now
 * that the scrubber's axis is measured in these same steps. Kept exported from
 * here because every existing reader reaches for it through the transport, and
 * an animated renderer has to fit a per-row animation inside one step:
 * reading the same constant is what keeps an envelope from still being in
 * flight when the cursor has moved two rows on.
 */
export { BASE_STEP_MS } from "@/lib/comm-graph/comm-graph-transport";

export interface CommGraphTransport {
  /** The position asked for. `null` = live: it tracks the newest row. */
  readonly cursor: CommGraphTimeCursor | null;
  /** When that is, or `null` while live and while no message says it yet. */
  readonly cursorMs: number | null;
  readonly following: boolean;
  readonly playing: boolean;
  readonly speed: number;
  readonly togglePlay: () => void;
  readonly cycleSpeed: () => void;
  /** Re-attach to live, remembering where the cursor was for `returnToReplay`. */
  readonly followLive: () => void;
  /**
   * The replay position `followLive` left, or `null` when there is none to go
   * back to. Live with a return position is what makes the Live button a
   * toggle rather than a one-way door.
   */
  readonly returnCursor: CommGraphTimeCursor | null;
  /** Detach again onto `returnCursor`; a no-op when there is none. */
  readonly returnToReplay: () => void;
  /** Go to the task's first message, held or not. */
  readonly goToFirst: () => void;
  /** Go to a message's place, or to live. */
  readonly moveTo: (cursor: CommGraphTimeCursor | null) => void;
  readonly stepForward: () => void;
  readonly stepBackward: () => void;
}

export function useCommGraphTransport(
  epicId: string,
  held: CommGraphHeldFeed,
): CommGraphTransport {
  const cursor = useCommGraphCursor(epicId);
  const playing = useCommGraphPlaying(epicId);
  const speed = useCommGraphSpeed(epicId);
  const returnCursor = useCommGraphReturnCursor(epicId);

  // Read through a ref, so that a live frame does not hand every control a new
  // callback.
  const heldRef = useRef(held);
  useEffect(() => {
    heldRef.current = held;
  }, [held]);

  const moveTo = useCallback(
    (next: CommGraphTimeCursor | null) => {
      useCommGraphTimelineStore.getState().jumpToCursor(epicId, next);
    },
    [epicId],
  );

  const followLive = useCallback(() => {
    const store = useCommGraphTimelineStore.getState();
    const current = readCommGraphTimelineEpicState(epicId).cursor;
    // Remember only a real detachment: pressing Live while already live must
    // not erase the position a previous press saved.
    if (current !== null) store.setReturnCursor(epicId, current);
    store.setPlaying(epicId, false);
    moveTo(null);
  }, [epicId, moveTo]);

  const returnToReplay = useCallback(() => {
    const target = readCommGraphTimelineEpicState(epicId).returnCursor;
    if (target !== null) moveTo(target);
  }, [epicId, moveTo]);

  const goToFirst = useCallback(() => {
    const current = heldRef.current;
    moveTo(
      current.state === "ready"
        ? commGraphKnownPlace(current, COMM_GRAPH_FIRST_POSITION)
        : COMM_GRAPH_FIRST_POSITION,
    );
  }, [moveTo]);

  const cycleSpeed = useCallback(() => {
    useCommGraphTimelineStore.getState().cycleSpeed(epicId);
  }, [epicId]);

  const stepForward = useCallback(
    () => takeCommGraphSteps(epicId, heldRef.current, 1),
    [epicId],
  );
  const stepBackward = useCallback(
    () => takeCommGraphSteps(epicId, heldRef.current, -1),
    [epicId],
  );

  const togglePlay = useCallback(() => {
    const store = useCommGraphTimelineStore.getState();
    const current = readCommGraphTimelineEpicState(epicId);
    // Play from live replays the session from the beginning; play while
    // detached resumes from where the cursor sits.
    if (!current.playing && current.cursor === null) goToFirst();
    store.setPlaying(epicId, !current.playing);
  }, [epicId, goToFirst]);

  const place =
    cursor === COMM_GRAPH_FIRST_POSITION && commGraphIsShown(held, cursor)
      ? held.position
      : cursor;
  return {
    cursor,
    // The first message's own time is known once it is held.
    cursorMs:
      place === COMM_GRAPH_FIRST_POSITION ? null : (place?.timestamp ?? null),
    following: cursor === null,
    playing,
    speed,
    togglePlay,
    cycleSpeed,
    followLive,
    returnCursor,
    returnToReplay,
    goToFirst,
    moveTo,
    stepForward,
    stepBackward,
  };
}
