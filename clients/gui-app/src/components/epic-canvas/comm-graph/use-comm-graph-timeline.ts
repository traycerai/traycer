/**
 * The canvas's view of the epic's time cursor: the picture at that position
 * (`comm-graph-picture.ts`), and what should be pulsing.
 *
 * READ-ONLY. Moving the cursor belongs to `use-comm-graph-transport`, which owns
 * the controls and the single playback tick; this hook never writes. Live mode is
 * the cursor being `null` - not a second mode with its own rendering path - which
 * is why a live graph and a replayed one cannot drift apart.
 *
 * NEWNESS IS DERIVED FROM ROW CONTENT AND THIS CURSOR, NEVER FROM FRAME KIND.
 * The stream delivers reconnect gap-fill and snapshot overflow as `event` frames
 * too, so "an event frame arrived" says nothing about whether anything just
 * happened.
 *
 * PULSES HAVE TWO SOURCES, ONE PER MODE. During detached PLAYBACK, the pulse is
 * the row the moving cursor is held on; pausing keeps the projection at that row
 * but makes the canvas static. While live there is no held row, so the pulse is
 * ARRIVAL - and which row that is belongs to the subscription layer, which owns
 * the per-host initialization boundaries that define it
 * (`CommGraphSnapshot.lastArrival`). The projection hook only decides how long
 * it stays lit.
 *
 * ONE LIST, NO FILTERS. The density controls went with the sidebar panel and the
 * log is A2A-only, so playback steps through exactly the array this projects.
 * There is no longer a filtered view that could disagree with the graph about
 * what happened.
 */
import { useEffect, useMemo, useState } from "react";
import type { CommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphNamedAgentIds,
  commGraphPictureBounds,
  commGraphPictureTime,
  commGraphShownAgentIds,
} from "@/lib/comm-graph/comm-graph-picture";
import {
  commGraphEventKey,
  commGraphEventsAsOfCursor,
  commGraphPulseForEvent,
  commGraphRowIndex,
  type CommGraphPulse,
} from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphCursorIndex } from "@/lib/comm-graph/comm-graph-transport";
import {
  useCommGraphCursor,
  useCommGraphPlaying,
} from "@/stores/epics/comm-graph-timeline-store";

/**
 * How long an arrival pulse stays lit in live mode. Playback pulses are anchored
 * to each moving cursor step; an arrival has no such anchor, so it decays -
 * otherwise the newest row would sit lit indefinitely and read as "happening
 * now" hours after it happened.
 */
const LIVE_PULSE_MS = 1_400;

export interface CommGraphTimelineProjection {
  /** Every held row up to the cursor, which the detail panels list. */
  readonly asOfEvents: ReadonlyArray<CommGraphEvent>;
  /** The rows the picture is drawn from: the newest of `asOfEvents`. */
  readonly drawnEvents: ReadonlyArray<CommGraphEvent>;
  /** `drawnEvents` and the rows just ahead of the cursor. */
  readonly placedEvents: ReadonlyArray<CommGraphEvent>;
  /**
   * The agents with a place in the picture: the bots and the threads, and the
   * workers `placedEvents` names. One can have it before it is shown.
   */
  readonly placedAgents: ReadonlyArray<CommGraphAgentNode>;
  /** The ones of `placedAgents` that are shown. */
  readonly visibleAgentIds: ReadonlySet<string>;
  /** The time the picture stands at, or `null` while live. */
  readonly asOfMs: number | null;
  /** The cursor's place among the rows, or `null` while live. */
  readonly cursorIndex: number | null;
  /** Drives playback-only canvas behavior; live and paused are both false. */
  readonly playing: boolean;
  readonly pulse: CommGraphPulse | null;
  /**
   * Stable identity of the row `pulse` was derived from, or null.
   *
   * A pulse is a derived value with no identity of its own: two consecutive
   * rows between the same pair produce equal pulses, and one row re-supplied
   * across renders produces the same pulse too. A renderer that spawns
   * something per event - the office floor's envelopes - cannot tell those
   * apart without the row's own key, so it is carried alongside rather than
   * recovered by comparing pulses.
   */
  readonly pulseEventKey: string | null;
}

function rowsBetween(
  events: ReadonlyArray<CommGraphEvent>,
  first: number,
  last: number,
): ReadonlyArray<CommGraphEvent> {
  return first === 0 && last === events.length - 1
    ? events
    : events.slice(first, last + 1);
}

function isSameAgent(
  held: CommGraphAgentNode,
  next: CommGraphAgentNode,
): boolean {
  return held === next;
}

/** Tile-side derivations: the graph as of the epic's cursor, plus its pulse. */
export function useCommGraphTimelineProjection(
  epicId: string,
  events: ReadonlyArray<CommGraphEvent>,
  agents: Pick<CommGraphAgents, "nodes" | "workerIds">,
  /**
   * Newest row above its own host's snapshot boundary, from the subscription
   * layer. Sticky there; decayed into a transient pulse here.
   */
  lastArrival: CommGraphEvent | null,
): CommGraphTimelineProjection {
  const { nodes, workerIds } = agents;
  const cursor = useCommGraphCursor(epicId);
  const playing = useCommGraphPlaying(epicId);

  // A cursor kept from before the rows were last read is on a row that may not
  // be back yet. The picture is the newest one until it is.
  const detached = cursor !== null && commGraphRowIndex(events, cursor) !== -1;
  const index = commGraphCursorIndex(events, cursor);
  const { end, start } = useMemo(
    () => commGraphPictureBounds(events, index) ?? { start: 0, end: -1 },
    [events, index],
  );
  const asOfEvents = useMemo(
    () => commGraphEventsAsOfCursor(events, cursor),
    [cursor, events],
  );
  const drawnEvents = useMemo(
    () => rowsBetween(events, start, index),
    [events, index, start],
  );
  const placedEvents = useMemo(
    () => rowsBetween(events, start, end),
    [end, events, start],
  );
  const asOfMs = useMemo(
    () => (detached ? commGraphPictureTime(drawnEvents) : null),
    [detached, drawnEvents],
  );
  const placedAgents = useStableItems(
    useMemo(() => {
      const named = commGraphNamedAgentIds(placedEvents);
      return nodes.filter(({ id }) => !workerIds.has(id) || named.has(id));
    }, [nodes, placedEvents, workerIds]),
    isSameAgent,
  );
  const visibleAgentIds = useMemo(
    () =>
      commGraphShownAgentIds({
        agents: placedAgents,
        workerIds,
        drawn: drawnEvents,
        ahead: events.slice(index + 1, end + 1),
        asOfMs,
      }),
    [asOfMs, drawnEvents, end, events, index, placedAgents, workerIds],
  );

  // WHAT arrived is decided by the subscription layer (it owns the per-host
  // boundaries); all that is left here is HOW LONG it stays lit. `lastArrival`
  // is sticky, so the decay is expressed as "this arrival has finished pulsing"
  // rather than by clearing the fact itself.
  const [expiredArrivalKey, setExpiredArrivalKey] = useState<string | null>(
    null,
  );
  const arrivalKey =
    lastArrival === null ? null : commGraphEventKey(lastArrival);
  useEffect(() => {
    if (arrivalKey === null) return;
    const timer = setTimeout(
      () => setExpiredArrivalKey(arrivalKey),
      LIVE_PULSE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [arrivalKey]);
  const arrivalPulseEvent =
    arrivalKey !== null && arrivalKey !== expiredArrivalKey
      ? lastArrival
      : null;

  // A paused media transport freezes both progression and animation; retaining
  // the held row only keeps the graph's as-of projection in place.
  const heldPulseEvent = detached && playing ? events[index] : null;
  const pulseEvent = cursor === null ? arrivalPulseEvent : heldPulseEvent;
  const pulse = useMemo(
    () => commGraphPulseForEvent(pulseEvent, visibleAgentIds),
    [pulseEvent, visibleAgentIds],
  );

  // Keyed off the row the pulse was resolved FROM, not off the pulse: a row
  // that resolves to no pulse (both endpoints still invisible) must not leave a
  // key pointing at something the canvas is not showing.
  const pulseEventKey =
    pulse === null || pulseEvent === null
      ? null
      : commGraphEventKey(pulseEvent);

  return {
    asOfEvents,
    drawnEvents,
    placedEvents,
    placedAgents,
    visibleAgentIds,
    asOfMs,
    cursorIndex: detached ? index : null,
    playing,
    pulse,
    pulseEventKey,
  };
}
