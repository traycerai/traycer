/**
 * The transport: the controls that MOVE the epic's time cursor, and the single
 * playback tick.
 *
 * ONE OWNER, always. The tick lives with the controls, so the cursor cannot
 * double-step no matter how many things are watching it. That ownership used to
 * belong to the sidebar timeline panel; the panel is gone and the on-canvas
 * transport bar inherited it wholesale.
 *
 * LIVE IS `cursor === null`, not a flag beside the cursor. Everything here that
 * looks like a mode change is really just the cursor landing on, or leaving, the
 * newest row - which is why "scrub to the end", "play to the end" and "press
 * Live" all converge on the same state instead of three that must be kept in
 * agreement.
 *
 * The store outlives this hook (it is per epic, not per tile), so unmounting the
 * graph freezes playback where it stands rather than restarting it: `playing`
 * stays true and the next mount picks the tick back up.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  nextCommGraphTimelineEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  commGraphCursorAtEnd,
  commGraphCursorIndex,
  commGraphIsHeld,
  commGraphPlaybackPace,
  commGraphPositionOf,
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
  /** `null` = live: the cursor tracks the newest row as rows arrive. */
  readonly position: CommGraphTimeCursor | null;
  readonly following: boolean;
  readonly playing: boolean;
  readonly speed: number;
  /** Cursor position as a track index; live is the LAST index, not a sentinel. */
  readonly cursorIndex: number;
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
  /**
   * Seek the cursor onto a row. Detaching is a CONSEQUENCE of landing on a row
   * that is not the newest, not a separate action - which is what keeps "scrub
   * back and you are detached" and "scrub to the end and you are live" from
   * needing to agree with each other.
   */
  readonly seekToEvent: (event: CommGraphEvent) => void;
  readonly stepForward: () => void;
  readonly stepBackward: () => void;
}

/** The messages here, and what is known about the ones that are not. */
export interface CommGraphHeldRows {
  readonly events: ReadonlyArray<CommGraphEvent>;
  /**
   * They run to the end of the history, as it was last read: also while nobody
   * can bring what has come since.
   */
  readonly isWhole: boolean;
  /** None is on its way that is not here yet, so one that is missing is gone. */
  readonly isComplete: boolean;
}

export function useCommGraphTransport(
  epicId: string,
  { events, isComplete, isWhole }: CommGraphHeldRows,
): CommGraphTransport {
  const cursor = useCommGraphCursor(epicId);
  const playing = useCommGraphPlaying(epicId);
  const speed = useCommGraphSpeed(epicId);
  const returnCursor = useCommGraphReturnCursor(epicId);

  // The playback timer must not restart every time a live frame lands, so the
  // array it reads is reached through a ref and kept out of the effect's
  // dependencies. Only the cursor moving, a next row becoming known, the speed
  // changing, or play/pause reschedules a tick.
  const rowsRef = useRef({ events, isComplete, isWhole });
  useEffect(() => {
    rowsRef.current = { events, isComplete, isWhole };
  }, [events, isComplete, isWhole]);
  // Play that waits for rows goes on by itself once they are here.
  const canPlayOn = isNextKnown({ events, isComplete, isWhole }, cursor);

  // Held before every row while history loads: the track has no place there.
  const cursorIndex = useMemo(
    () => Math.max(commGraphCursorIndex(events, cursor), 0),
    [cursor, events],
  );

  const position = useMemo(
    () => commGraphPositionOf(events, cursor),
    [cursor, events],
  );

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
        if (!isNextKnown(rowsRef.current, landed)) break;
        const next = nextCommGraphTimelineEvent(rowsRef.current.events, landed);
        if (next === null) {
          // Caught up: playback re-attaches to live rather than parking on the
          // last row, so the graph keeps evolving instead of freezing one event
          // behind whatever the agents do next. Reached MID-TICK as readily as
          // at the top of one, which is why the loop returns rather than
          // breaking - a partial advance followed by "and also go live" would
          // write the cursor twice for one tick.
          store.setPlaying(epicId, false);
          store.setCursor(epicId, null);
          return;
        }
        landed = commGraphCursorForEvent(next);
      }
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

  const followLive = useCallback(() => {
    const store = useCommGraphTimelineStore.getState();
    const current = readCommGraphTimelineEpicState(epicId).cursor;
    // Remember only a real detachment: pressing Live while already live must
    // not erase the position a previous press saved.
    if (current !== null) store.setReturnCursor(epicId, current);
    store.setPlaying(epicId, false);
    store.jumpToCursor(epicId, null);
  }, [epicId]);

  const returnToReplay = useCallback(() => {
    const target = readCommGraphTimelineEpicState(epicId).returnCursor;
    if (target === null) return;
    // As it was held, also on the newest row: that shows its own time, not now.
    useCommGraphTimelineStore.getState().jumpToCursor(epicId, target);
  }, [epicId]);

  const cycleSpeed = useCallback(() => {
    useCommGraphTimelineStore.getState().cycleSpeed(epicId);
  }, [epicId]);

  const seekToEvent = useCallback(
    (event: CommGraphEvent) => {
      const store = useCommGraphTimelineStore.getState();
      const next = commGraphCursorForEvent(event);
      // Landing on the newest row IS live. Setting a cursor there instead would
      // pin the playhead to the right edge and then quietly refuse to advance
      // when the next row arrived.
      if (commGraphCursorAtEnd(rowsRef.current.events, next)) {
        store.jumpToCursor(epicId, null);
        return;
      }
      store.jumpToCursor(epicId, next);
    },
    [epicId],
  );

  /** Onto the row after the one shown. The newest there is is live. */
  const stepForward = useCallback(() => {
    const rows = rowsRef.current;
    const { cursor: from } = readCommGraphTimelineEpicState(epicId);
    if (!isNextKnown(rows, from)) return;
    const store = useCommGraphTimelineStore.getState();
    const next = nextCommGraphTimelineEvent(rows.events, from);
    const to = next === null ? null : commGraphCursorForEvent(next);
    const isNewest = rows.isWhole && commGraphCursorAtEnd(rows.events, to);
    store.jumpToCursor(epicId, isNewest ? null : to);
  }, [epicId]);

  /** Onto the row before the one shown, or that one itself where it is the first. */
  const stepBackward = useCallback(() => {
    const { events: all } = rowsRef.current;
    const { cursor: from } = readCommGraphTimelineEpicState(epicId);
    const shown = commGraphCursorIndex(all, from);
    if (shown < 0 || (from === null && shown === 0)) return;
    // Held there also where that is the newest row here: Back is never live.
    useCommGraphTimelineStore
      .getState()
      .jumpToCursor(
        epicId,
        commGraphCursorForEvent(all[Math.max(shown - 1, 0)]),
      );
  }, [epicId]);

  const togglePlay = useCallback(() => {
    const store = useCommGraphTimelineStore.getState();
    const current = readCommGraphTimelineEpicState(epicId);
    if (current.playing) {
      store.setPlaying(epicId, false);
      return;
    }
    const { events: all } = rowsRef.current;
    // Play from live replays the session from the beginning; play while
    // detached resumes from where the cursor sits.
    if (current.cursor === null && all.length > 0) {
      store.jumpToCursor(epicId, commGraphCursorForEvent(all[0]));
    }
    store.setPlaying(epicId, true);
  }, [epicId]);

  return {
    position,
    following: cursor === null,
    playing,
    speed,
    cursorIndex,
    togglePlay,
    cycleSpeed,
    followLive,
    returnCursor,
    returnToReplay,
    seekToEvent,
    stepForward,
    stepBackward,
  };
}

/** Whether the cursor's own row is not here and may still come. */
function isStillToCome(
  { events, isComplete }: CommGraphHeldRows,
  cursor: CommGraphTimeCursor,
): boolean {
  return !isComplete && !commGraphIsHeld(events, cursor);
}

/**
 * Whether it is known which row follows the cursor's own, or that none does. One
 * still to come may belong between that row and the next one here.
 */
function isNextKnown(
  rows: CommGraphHeldRows,
  cursor: CommGraphTimeCursor | null,
): boolean {
  if (cursor === null) return true;
  if (isStillToCome(rows, cursor)) return false;
  return rows.isWhole || !commGraphCursorAtEnd(rows.events, cursor);
}

function commGraphCursorKey(cursor: CommGraphTimeCursor): string {
  return `${cursor.timestamp}:${cursor.hostId}:${cursor.id}:${cursor.eventId ?? ""}`;
}
