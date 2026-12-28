/**
 * ONE time cursor per epic, driven by the on-canvas transport: where the person
 * or play wants to be. The held feed reads it to get those messages, and the
 * canvas is drawn at the feed's own position, which follows once they are held.
 *
 * It outlived the sidebar panel that used to own it, and deliberately: keeping
 * the cursor here rather than inside the tile means closing and reopening the
 * graph does not silently rewind the epic's playback position, and any future
 * second reader of "where is the cursor" gets the same answer as the canvas.
 * Keyed by epic id.
 *
 * SESSION-ONLY, deliberately not persisted. A cursor is a reading position into
 * an event log that is itself not persisted client-side: restoring "paused at
 * 14:02:41" against a log this client has not re-pulled would point at nothing.
 * A fresh load starts live, which is also the product default.
 *
 * Playback TIMING is not here. This store holds where the cursor is, not who is
 * moving it: the tile owns the tick (`use-comm-graph-playback.ts`), so `playing`
 * is an intent any reader can observe while exactly one advances it.
 */
import { create } from "zustand";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  commGraphCursorMatchesEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  NO_COMM_GRAPH_STEPS,
  type CommGraphStepRuns,
} from "@/lib/comm-graph/comm-graph-transport";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";

/**
 * Playback speeds, in the order the control cycles them. Event-paced, not
 * wall-clock-scaled - see the transport's tick.
 *
 * IT USED TO STOP AT 4x, which is one row every 175ms: a session with a couple
 * of thousand rows in it - an ordinary afternoon for a busy epic - took six
 * minutes to replay at the fastest setting the control offered, which is the
 * "even at 4x, the graph is filling super slow" complaint. All
 * THREE rungs added here sit past the renderer's floor - 8x is already a row
 * every 87.5ms - and they are worth having only because the tick stops
 * shortening there and buys rows instead (`commGraphPlaybackPace`). Without
 * that, 8x and everything above it would have been the same timer wearing
 * three different labels; with it, 16x really is four times 4x.
 *
 * The top rung is 32x because that is where the number stops being the
 * complaint: a row every 22ms replays two thousand of them in forty-odd
 * seconds, where 4x took nearly six minutes. Seven rungs is already long for a
 * CYCLING control - every rung is another click to come back around to 1x - so
 * an eighth should replace the button with a menu rather than joining this
 * list.
 */
export const COMM_GRAPH_PLAYBACK_SPEEDS: ReadonlyArray<number> = [
  0.5, 1, 2, 4, 8, 16, 32,
];

const DEFAULT_SPEED = 1;

export interface CommGraphTimelineEpicState {
  /** `null` = live: the cursor tracks the newest row as rows arrive. */
  readonly cursor: CommGraphTimeCursor | null;
  /**
   * The person's steps from `cursor` that wait for messages. They are here, and
   * not with the graph's bar, because an open graph is unmounted while other
   * tabs of its pane are in use. Any other move of the cursor drops them.
   */
  readonly pendingSteps: CommGraphStepRuns;
  readonly playing: boolean;
  readonly speed: number;
  /**
   * Where the cursor sat when "Live" was last pressed, so the same button can
   * take the person back. Only meaningful while `cursor` is `null`; a manual
   * seek replaces it the next time Live is pressed. Never cleared by an
   * arriving row, nor by letting go of its own: it names a place to read at.
   */
  readonly returnCursor: CommGraphTimeCursor | null;
  /**
   * Rises each time the PERSON moves the cursor: a seek, a step, live, or back
   * to the replay. A playback tick and a change of the rows leave it alone, so
   * a reader of the rows can tell a jump from the feed moving under it.
   */
  readonly jumps: number;
}

const DEFAULT_EPIC_STATE: CommGraphTimelineEpicState = {
  cursor: null,
  pendingSteps: NO_COMM_GRAPH_STEPS,
  playing: false,
  speed: DEFAULT_SPEED,
  returnCursor: null,
  jumps: 0,
};

interface CommGraphTimelineStore {
  readonly stateByEpicId: Readonly<
    Record<string, CommGraphTimelineEpicState | undefined>
  >;
  /** The tasks with `pendingSteps`, for a reader too frequent to go through all. */
  readonly waitingEpicIds: ReadonlyArray<string>;
  readonly setCursor: (
    epicId: string,
    cursor: CommGraphTimeCursor | null,
  ) => void;
  /**
   * `setCursor` for a move the person made themselves - see `jumps`. Asking for
   * the same position again still drops the steps that wait there.
   */
  readonly jumpToCursor: (
    epicId: string,
    cursor: CommGraphTimeCursor | null,
  ) => void;
  /** Resolves the same position without dropping steps or recording a jump. */
  readonly resolveCursor: (
    epicId: string,
    unresolved: CommGraphTimeCursor,
    resolved: CommGraphTimeCursor,
  ) => void;
  /** The person's steps: taken as far as `cursor`, and the rest waiting there. */
  readonly takeSteps: (
    epicId: string,
    cursor: CommGraphTimeCursor | null,
    pendingSteps: CommGraphStepRuns,
  ) => void;
  /**
   * Puts the first message's own place where the first position is asked for,
   * which is the same position: steps go on waiting there.
   */
  readonly resolveFirstPosition: (
    epicId: string,
    first: CommGraphTimeCursor,
  ) => void;
  readonly setPlaying: (epicId: string, playing: boolean) => void;
  readonly setReturnCursor: (
    epicId: string,
    returnCursor: CommGraphTimeCursor | null,
  ) => void;
  readonly cycleSpeed: (epicId: string) => void;
}

function readEpicState(
  store: CommGraphTimelineStore,
  epicId: string,
): CommGraphTimelineEpicState {
  // Spread over the default (rather than `?? default`) so a slice written by an
  // earlier build can never surface an `undefined` field to a consumer guard.
  return { ...DEFAULT_EPIC_STATE, ...store.stateByEpicId[epicId] };
}

/** `ids` with or without `id`, and the same list where that changes nothing. */
function withMember(
  ids: ReadonlyArray<string>,
  id: string,
  isMember: boolean,
): ReadonlyArray<string> {
  if (ids.includes(id) === isMember) return ids;
  return isMember ? [...ids, id] : ids.filter((other) => other !== id);
}

export const useCommGraphTimelineStore = create<CommGraphTimelineStore>(
  (set, get) => {
    const patch = (
      epicId: string,
      next: (
        current: CommGraphTimelineEpicState,
      ) => CommGraphTimelineEpicState | null,
    ): void => {
      set((state) => {
        const current = readEpicState(get(), epicId);
        const patched = next(current);
        if (patched === null) return state;
        return {
          stateByEpicId: { ...state.stateByEpicId, [epicId]: patched },
          waitingEpicIds: withMember(
            state.waitingEpicIds,
            epicId,
            patched.pendingSteps.length > 0,
          ),
        };
      });
    };
    return {
      stateByEpicId: {},
      waitingEpicIds: [],

      setCursor: (epicId, cursor) =>
        patch(epicId, (current) =>
          current.cursor === cursor
            ? null
            : { ...current, cursor, pendingSteps: NO_COMM_GRAPH_STEPS },
        ),

      jumpToCursor: (epicId, cursor) =>
        get().takeSteps(epicId, cursor, NO_COMM_GRAPH_STEPS),

      takeSteps: (epicId, cursor, pendingSteps) =>
        patch(epicId, (current) => {
          const hasMoved = current.cursor !== cursor;
          if (!hasMoved && current.pendingSteps === pendingSteps) return null;
          return {
            ...current,
            cursor,
            pendingSteps,
            jumps: hasMoved ? current.jumps + 1 : current.jumps,
          };
        }),

      resolveCursor: (epicId, unresolved, resolved) =>
        patch(epicId, (current) =>
          current.cursor === unresolved
            ? { ...current, cursor: resolved }
            : null,
        ),

      resolveFirstPosition: (epicId, first) =>
        get().resolveCursor(epicId, COMM_GRAPH_FIRST_POSITION, first),

      setPlaying: (epicId, playing) =>
        patch(epicId, (current) =>
          current.playing === playing ? null : { ...current, playing },
        ),

      setReturnCursor: (epicId, returnCursor) =>
        patch(epicId, (current) =>
          current.returnCursor === returnCursor
            ? null
            : { ...current, returnCursor },
        ),

      cycleSpeed: (epicId) =>
        patch(epicId, (current) => {
          const index = COMM_GRAPH_PLAYBACK_SPEEDS.indexOf(current.speed);
          const nextIndex = (index + 1) % COMM_GRAPH_PLAYBACK_SPEEDS.length;
          return { ...current, speed: COMM_GRAPH_PLAYBACK_SPEEDS[nextIndex] };
        }),
    };
  },
);

/**
 * Per-field selectors, not a whole-slice one: `readEpicState` spreads a fresh
 * object on every call, so selecting the slice would re-render both surfaces on
 * every unrelated store write.
 */
export function useCommGraphCursor(epicId: string): CommGraphTimeCursor | null {
  return useCommGraphTimelineStore((s) => readEpicState(s, epicId).cursor);
}

export function useCommGraphHasPendingSteps(epicId: string): boolean {
  return useCommGraphTimelineStore(
    (s) => readEpicState(s, epicId).pendingSteps.length > 0,
  );
}

export function useCommGraphPlaying(epicId: string): boolean {
  return useCommGraphTimelineStore((s) => readEpicState(s, epicId).playing);
}

export function useCommGraphSpeed(epicId: string): number {
  return useCommGraphTimelineStore((s) => readEpicState(s, epicId).speed);
}

export function useCommGraphReturnCursor(
  epicId: string,
): CommGraphTimeCursor | null {
  return useCommGraphTimelineStore(
    (s) => readEpicState(s, epicId).returnCursor,
  );
}

export function useCommGraphJumps(epicId: string): number {
  return useCommGraphTimelineStore((s) => readEpicState(s, epicId).jumps);
}

/** Imperative read for callbacks that must not subscribe (playback ticks). */
export function readCommGraphTimelineEpicState(
  epicId: string,
): CommGraphTimelineEpicState {
  return readEpicState(useCommGraphTimelineStore.getState(), epicId);
}

/** Follows the feed again and stops playing, from a position that is gone. */
export function returnCommGraphToLive(epicId: string): void {
  const store = useCommGraphTimelineStore.getState();
  store.setPlaying(epicId, false);
  store.setCursor(epicId, null);
}

/**
 * For a graph that was closed: its cursor stays for the next one, but steps
 * pressed in it must not move that one.
 */
export function dropCommGraphPendingSteps(epicId: string): void {
  const { cursor } = readCommGraphTimelineEpicState(epicId);
  useCommGraphTimelineStore
    .getState()
    .takeSteps(epicId, cursor, NO_COMM_GRAPH_STEPS);
}

/** The tasks in whose graph steps of the person's wait for messages. */
export function commGraphEpicIdsWithPendingSteps(): ReadonlyArray<string> {
  return useCommGraphTimelineStore.getState().waitingEpicIds;
}

/**
 * Rebinds a held host-local cursor when cloud history becomes authoritative.
 * Equivalent rows keep their timeline position but gain the cloud eventId
 * tiebreaker; if cloud has no equivalent row, the cursor returns to live so a
 * local-only sort key cannot project an empty prefix over the cloud feed. While
 * `isComplete` is false, rows are still coming and one of them may be it.
 */
export function reconcileCommGraphCloudAuthorityCursor(
  epicId: string,
  cloudEvents: ReadonlyArray<CommGraphEvent>,
  isComplete: boolean,
): void {
  const current = readCommGraphTimelineEpicState(epicId);
  if (current.cursor === null || current.cursor.eventId !== undefined) return;
  const equivalentCloudEvent = cloudEvents.find(
    (event) =>
      event.timestamp === current.cursor?.timestamp &&
      event.hostId === current.cursor.hostId &&
      event.id === current.cursor.id,
  );
  if (equivalentCloudEvent === undefined) {
    if (isComplete) returnCommGraphToLive(epicId);
    return;
  }
  if (!commGraphCursorMatchesEvent(current.cursor, equivalentCloudEvent)) {
    useCommGraphTimelineStore
      .getState()
      .resolveCursor(
        epicId,
        current.cursor,
        commGraphCursorForEvent(equivalentCloudEvent),
      );
  }
}
