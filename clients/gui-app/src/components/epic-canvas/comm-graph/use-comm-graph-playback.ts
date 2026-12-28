/**
 * Everything that moves a graph's position without a press: the single playback
 * tick, and what an asked position comes to once its messages are held.
 *
 * IT LIVES WITH THE TILE, not with the bar, which a tile need not draw. The bar
 * reads the position and dispatches what the person presses
 * (`use-comm-graph-transport.ts`).
 *
 * The store outlives this hook (it is per epic, not per tile), so unmounting the
 * graph freezes playback where it stands rather than restarting it: `playing`
 * stays true and the next mount picks the tick back up.
 */
import { useEffect, useRef } from "react";
import {
  COMM_GRAPH_FIRST_POSITION,
  type CommGraphHeldFeed,
  type CommGraphHeldState,
} from "@/lib/comm-graph/held-feed";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphCanPlayOn,
  commGraphIsLogEmpty,
  commGraphIsShown,
  commGraphKnownPlace,
  commGraphPlaybackPace,
  commGraphStep,
  commGraphStepsWith,
  commGraphWalk,
  NO_COMM_GRAPH_STEPS,
} from "@/lib/comm-graph/comm-graph-transport";
import {
  readCommGraphTimelineEpicState,
  useCommGraphCursor,
  useCommGraphPlaying,
  useCommGraphSpeed,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

export function useCommGraphPlayback(
  epicId: string,
  held: CommGraphHeldFeed,
): void {
  const cursor = useCommGraphCursor(epicId);
  const playing = useCommGraphPlaying(epicId);
  const speed = useCommGraphSpeed(epicId);
  // Play that waits goes on by itself once it can.
  const canPlayOn = commGraphCanPlayOn(held, cursor);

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
  const place =
    held.state === "ready" ? commGraphKnownPlace(held, cursor) : cursor;
  useEffect(() => {
    if (place === null || place === cursor) return;
    useCommGraphTimelineStore.getState().resolveFirstPosition(epicId, place);
  }, [cursor, epicId, place]);

  // A task whose messages were all removed has no first one to go to: live is
  // the only position it has, and nothing to play.
  const hasNoFirst =
    cursor === COMM_GRAPH_FIRST_POSITION && commGraphIsLogEmpty(held);
  useEffect(() => {
    if (!hasNoFirst) return;
    const store = useCommGraphTimelineStore.getState();
    store.setPlaying(epicId, false);
    store.setCursor(epicId, null);
  }, [epicId, hasNoFirst]);

  useEffect(() => {
    const { pendingSteps } = readCommGraphTimelineEpicState(epicId);
    if (pendingSteps.length > 0) takeCommGraphSteps(epicId, held, null);
  }, [epicId, held]);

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
}

/**
 * Takes the steps that waited and the one `pressed` now, or without one
 * (`null`) when messages come. A failed load drops them: trying again must lead
 * to the position asked for, not to one that presses added up to meanwhile.
 */
export function takeCommGraphSteps(
  epicId: string,
  held: CommGraphHeldFeed,
  pressed: 1 | -1 | null,
): void {
  const { cursor: from, pendingSteps } = readCommGraphTimelineEpicState(epicId);
  const canWait = !hasLoadFailed(held.state);
  const earlier = canWait ? pendingSteps : NO_COMM_GRAPH_STEPS;
  const steps =
    pressed === null ? earlier : commGraphStepsWith(earlier, pressed);
  const walk =
    held.wholeSnapshot === undefined && !commGraphIsShown(held, from)
      ? { to: from, waiting: steps }
      : commGraphWalk(held, from, steps);
  useCommGraphTimelineStore
    .getState()
    .takeSteps(epicId, walk.to, canWait ? walk.waiting : NO_COMM_GRAPH_STEPS);
}

function hasLoadFailed(state: CommGraphHeldState): boolean {
  return (
    state === "failed" || state === "unsupported" || state === "unavailable"
  );
}

function commGraphCursorKey(cursor: CommGraphTimeCursor): string {
  return `${cursor.timestamp}:${cursor.hostId}:${cursor.id}:${cursor.eventId ?? ""}`;
}
