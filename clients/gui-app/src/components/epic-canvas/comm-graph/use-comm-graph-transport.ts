/**
 * The transport: the controls that MOVE the epic's time cursor, and the single
 * playback tick.
 *
 * ONE OWNER, always. The tick lives with the controls, so the cursor cannot
 * double-step no matter how many things are watching it.
 *
 * THE CURSOR IS WHAT IS ASKED FOR. It moves at once, and every step counts from
 * it. A step onto a message that is not held yet waits for it, so no press is
 * lost while messages load, and is dropped if they cannot be. What is drawn is
 * the held feed's `position`, which follows once they are held.
 *
 * LIVE IS `cursor === null`, not a flag beside the cursor, and a place of its
 * own after the newest message: being held on that message is not live.
 *
 * The store outlives this hook (it is per epic, not per tile), so unmounting the
 * graph freezes playback where it stands rather than restarting it: `playing`
 * stays true and the next mount picks the tick back up.
 */
import { useCallback, useEffect, useRef } from "react";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphIsShown,
  commGraphKnownPlace,
  commGraphPlaybackPace,
  commGraphStep,
  commGraphStepsWith,
  commGraphWalk,
  NO_COMM_GRAPH_STEPS,
  type CommGraphStepRuns,
} from "@/lib/comm-graph/comm-graph-transport";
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

/** Steps the person took from `from` that wait for messages. */
interface CommGraphWaitingSteps {
  readonly from: CommGraphTimeCursor | null;
  readonly steps: CommGraphStepRuns;
}

export function useCommGraphTransport(
  epicId: string,
  held: CommGraphHeldFeed,
): CommGraphTransport {
  const cursor = useCommGraphCursor(epicId);
  const playing = useCommGraphPlaying(epicId);
  const speed = useCommGraphSpeed(epicId);
  const returnCursor = useCommGraphReturnCursor(epicId);
  // Play waits while the cursor's messages load or the next one is not held,
  // and goes on by itself once it can.
  const canPlayOn =
    commGraphIsShown(held, cursor) &&
    commGraphStep(held, cursor, 1) !== "unheld";

  // The playback timer must not restart every time a live frame lands, so the
  // rows it reads are reached through a ref and kept out of the effect's
  // dependencies. Only the cursor moving, a next step becoming possible, the
  // speed changing, or play/pause reschedules a tick.
  const heldRef = useRef(held);
  useEffect(() => {
    heldRef.current = held;
  }, [held]);

  // THE FIRST MESSAGE'S OWN PLACE, once it is known, takes over from the
  // position that asks for whichever is first: a late message that sorts before
  // it must not move a person who is standing on it. Not a move of theirs, so
  // not a jump.
  const place = commGraphKnownPlace(held, cursor);
  const waitingRef = useRef<CommGraphWaitingSteps | null>(null);
  useEffect(() => {
    const asked = readCommGraphTimelineEpicState(epicId).cursor;
    if (asked !== COMM_GRAPH_FIRST_POSITION) return;
    const known = commGraphKnownPlace(held, asked);
    useCommGraphTimelineStore.getState().setCursor(epicId, known);
    const waiting = waitingRef.current;
    if (waiting?.from === asked) {
      waitingRef.current = { ...waiting, from: known };
    }
  }, [cursor, epicId, held]);

  // Counted from the position they were pressed at, so that anything else which
  // moves it cancels them: another tile, or play. A failed load drops them too:
  // trying again must lead to the position asked for, not to one that presses
  // added up to meanwhile.
  const takeSteps = useCallback(
    (pressed: 1 | -1 | null) => {
      const from = readCommGraphTimelineEpicState(epicId).cursor;
      const canWait = !hasLoadFailed(heldRef.current.state);
      const waiting = canWait ? waitingRef.current : null;
      const earlier =
        waiting?.from === from ? waiting.steps : NO_COMM_GRAPH_STEPS;
      const walk = commGraphWalk(
        heldRef.current,
        from,
        pressed === null ? earlier : commGraphStepsWith(earlier, pressed),
      );
      if (walk.to !== from) {
        useCommGraphTimelineStore.getState().jumpToCursor(epicId, walk.to);
      }
      waitingRef.current =
        canWait && walk.waiting.length > 0
          ? { from: walk.to, steps: walk.waiting }
          : null;
    },
    [epicId],
  );
  useEffect(() => {
    if (waitingRef.current !== null) takeSteps(null);
  }, [held, takeSteps]);

  const cursorKey = cursor === null ? "live" : commGraphCursorKey(cursor);
  useEffect(() => {
    if (!playing || !canPlayOn) return;
    // ONE TICK, HOWEVER MANY ROWS. Past the renderer's tick floor a shorter
    // timer buys nothing, so the fast end of the ladder advances several rows
    // on a tick of the same length instead - see `commGraphPlaybackPace`.
    const pace = commGraphPlaybackPace(speed);
    const timer = setTimeout(() => {
      const store = useCommGraphTimelineStore.getState();
      let landed = readCommGraphTimelineEpicState(epicId).cursor;
      for (let row = 0; row < pace.rowsPerTick; row += 1) {
        const next = commGraphStep(heldRef.current, landed, 1);
        // The held rows end here but the task's do not: the cursor stops at the
        // last one, and the next tick waits until more are held.
        if (next === "unheld" || next === "end") break;
        // Live is the next tick's: the newest message has not been drawn yet.
        if (next.to === null && row > 0) break;
        landed = next.to;
      }
      // Past the newest message: playback re-attaches to live rather than
      // parking there, so the graph keeps evolving.
      if (landed === null) store.setPlaying(epicId, false);
      // ONE WRITE per tick, at the row the loop walked to: writing each
      // intermediate row would re-render (and re-plan) the whole graph for
      // states nobody is going to see.
      store.setCursor(epicId, landed);
    }, pace.tickMs);
    return () => {
      clearTimeout(timer);
    };
    // `cursorKey` is the schedule trigger: each landed step queues the next one.
  }, [canPlayOn, cursorKey, epicId, playing, speed]);

  const moveTo = useCallback(
    (next: CommGraphTimeCursor | null) => {
      waitingRef.current = null;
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

  const goToFirst = useCallback(
    () =>
      moveTo(commGraphKnownPlace(heldRef.current, COMM_GRAPH_FIRST_POSITION)),
    [moveTo],
  );

  const cycleSpeed = useCallback(() => {
    useCommGraphTimelineStore.getState().cycleSpeed(epicId);
  }, [epicId]);

  const stepForward = useCallback(() => takeSteps(1), [takeSteps]);
  const stepBackward = useCallback(() => takeSteps(-1), [takeSteps]);

  const togglePlay = useCallback(() => {
    const store = useCommGraphTimelineStore.getState();
    const current = readCommGraphTimelineEpicState(epicId);
    // Play from live replays the session from the beginning; play while
    // detached resumes from where the cursor sits.
    if (!current.playing && current.cursor === null) goToFirst();
    store.setPlaying(epicId, !current.playing);
  }, [epicId, goToFirst]);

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

function hasLoadFailed(state: CommGraphHeldState): boolean {
  return (
    state === "failed" || state === "unsupported" || state === "unavailable"
  );
}

function commGraphCursorKey(cursor: CommGraphTimeCursor): string {
  return `${cursor.timestamp}:${cursor.hostId}:${cursor.id}:${cursor.eventId ?? ""}`;
}
