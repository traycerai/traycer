/**
 * What the canvas draws: the picture at the held feed's position
 * (`comm-graph-picture.ts`), and what should be pulsing.
 *
 * THE HELD FEED'S POSITION, NEVER THE STORE'S CURSOR. The cursor is where the
 * person or play wants to be, and its messages may still be loading. The
 * position and the rows come in one value, so a half-loaded picture is never
 * drawn.
 *
 * READ-ONLY. Moving the cursor belongs to `use-comm-graph-transport`, which owns
 * the controls, and `use-comm-graph-playback`, which owns the single playback
 * tick; this hook never writes. Live mode is
 * the position being `null` - not a second mode with its own rendering path -
 * which is why a live graph and a replayed one cannot drift apart.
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
import { useStableItems } from "@/hooks/ui/use-stable-items";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import type {
  CommGraphAgentNode,
  CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphNamedAgentIds,
  commGraphPictureBounds,
  commGraphShownAgentIds,
} from "@/lib/comm-graph/comm-graph-picture";
import {
  commGraphCreationCursorByAgentId,
  commGraphCursorMatchesEvent,
  commGraphEventKey,
  commGraphEventsAsOfCursor,
  commGraphPulseForEvent,
  commGraphRowsAround,
  type CommGraphPulse,
} from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphCanPlayOn } from "@/lib/comm-graph/comm-graph-transport";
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

/** The held rows at the held feed's position. */
export interface CommGraphPictureRows {
  /** Every held row up to the position, which the detail panels list. */
  readonly asOfEvents: ReadonlyArray<CommGraphEvent>;
  /** The rows the picture is drawn from: the newest of `asOfEvents`. */
  readonly drawnEvents: ReadonlyArray<CommGraphEvent>;
  /** `drawnEvents` and the rows just ahead of the position. */
  readonly placedEvents: ReadonlyArray<CommGraphEvent>;
}

export interface CommGraphTimelineProjection {
  /**
   * The agents with a place in the picture: the bots and the threads, and the
   * workers the rows of the picture name. One can have it before it is shown.
   */
  readonly placedAgents: ReadonlyArray<CommGraphAgentNode>;
  /** The ones of `placedAgents` that are shown. */
  readonly visibleAgentIds: ReadonlySet<string>;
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

export function useCommGraphPictureRows(
  held: Pick<CommGraphHeldFeed, "events" | "position">,
): CommGraphPictureRows {
  const { events, position } = held;
  const { after, end, start } = useMemo(() => {
    const around = commGraphRowsAround(events, position);
    const bounds = commGraphPictureBounds(events, around);
    return { after: around.after, ...(bounds ?? { start: 0, end: -1 }) };
  }, [events, position]);
  const asOfEvents = useMemo(
    () => commGraphEventsAsOfCursor(events, position),
    [events, position],
  );
  const drawnEvents = useMemo(
    () => rowsBetween(events, start, after - 1),
    [after, events, start],
  );
  const placedEvents = useMemo(
    () => rowsBetween(events, start, end),
    [end, events, start],
  );
  return { asOfEvents, drawnEvents, placedEvents };
}

interface CommGraphProjectedAgents {
  /** Every agent the app can draw. */
  readonly nodes: ReadonlyArray<CommGraphAgentNode>;
  /**
   * The ones of `nodes` that are there only while a message names them: the
   * workers, and every agent the app holds no record of.
   */
  readonly namedOnlyIds: ReadonlySet<string>;
  readonly foreignEndOf: CommGraphForeignEndOf;
}

/** Tile-side derivations: the graph at the held position, plus its pulse. */
export function useCommGraphTimelineProjection(
  epicId: string,
  held: CommGraphHeldFeed,
  rows: CommGraphPictureRows,
  agents: CommGraphProjectedAgents,
): CommGraphTimelineProjection {
  const { lastArrival, position } = held;
  const { asOfEvents, drawnEvents, placedEvents } = rows;
  const { foreignEndOf, namedOnlyIds, nodes } = agents;
  const playing = useCommGraphPlaying(epicId);
  const canPlayOn = commGraphCanPlayOn(held, useCommGraphCursor(epicId));
  const isPlayWaiting = playing && !canPlayOn;

  const placedAgents = useStableItems(
    useMemo(() => {
      const named = commGraphNamedAgentIds(placedEvents, foreignEndOf);
      return nodes.filter(({ id }) => !namedOnlyIds.has(id) || named.has(id));
    }, [foreignEndOf, namedOnlyIds, nodes, placedEvents]),
    isSameAgent,
  );
  const creationCursorByAgentId = useMemo(
    () => commGraphCreationCursorByAgentId(placedEvents, foreignEndOf),
    [foreignEndOf, placedEvents],
  );
  const visibleAgentIds = useMemo(
    () =>
      commGraphShownAgentIds({
        agents: placedAgents,
        namedOnlyIds,
        drawn: drawnEvents,
        foreignEndOf,
        position,
        creationCursorByAgentId,
      }),
    [
      creationCursorByAgentId,
      drawnEvents,
      foreignEndOf,
      namedOnlyIds,
      placedAgents,
      position,
    ],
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

  // The as-of prefix ends exactly on the position's row when that exists, so
  // this is a tail check rather than another scan. A paused media transport
  // freezes both progression and animation; retaining the held row only keeps
  // the graph's as-of projection in place.
  const heldPulseEvent = (() => {
    if (position === null || !playing) return null;
    if (asOfEvents.length === 0) return null;
    const last = asOfEvents[asOfEvents.length - 1];
    return commGraphCursorMatchesEvent(position, last) ? last : null;
  })();
  // Neither source while play waits for messages: the picture stands still until
  // they come, and both canvases move their camera after a pulse.
  const shownPulseEvent =
    position === null ? arrivalPulseEvent : heldPulseEvent;
  const pulseEvent = isPlayWaiting ? null : shownPulseEvent;
  const pulse = useMemo(
    () => commGraphPulseForEvent(pulseEvent, visibleAgentIds, foreignEndOf),
    [foreignEndOf, pulseEvent, visibleAgentIds],
  );

  // Keyed off the row the pulse was resolved FROM, not off the pulse: a row
  // that resolves to no pulse (both endpoints still invisible) must not leave a
  // key pointing at something the canvas is not showing.
  const pulseEventKey =
    pulse === null || pulseEvent === null
      ? null
      : commGraphEventKey(pulseEvent);

  return {
    placedAgents,
    visibleAgentIds,
    playing,
    pulse,
    pulseEventKey,
  };
}
