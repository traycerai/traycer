/**
 * The messages of one pair from before the ones the graph holds, for a reader
 * who goes further back than the graph does. It is an immutable value and the
 * functions that make the next one, and reads nothing itself.
 *
 * It always ends where the graph's own part begins. The graph lets its oldest
 * messages go as newer ones come, so this takes over those of the pair.
 *
 * The person's messages are read by pages, and a team's are all in memory. The
 * two are shown together only as far back as the pages have come: further back
 * a message of the person's could be missing, and nothing would show it.
 */
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
import { commGraphRowsAround } from "@/lib/comm-graph/comm-graph-timeline";
import type { HeldRange } from "@/lib/comm-graph/held-feed-merge";
import {
  compareStretchPlaces,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";

/** A message with the identity the cloud gave it, which every page has. */
export type CommGraphPairRow = CommGraphEvent & { readonly eventId: string };

/** What the graph holds of a task's feeds. */
export interface CommGraphPairFeeds {
  /** The person's own messages, without a gap. */
  readonly own: HeldRange;
  /** Every message of the task's teams, by time. */
  readonly team: ReadonlyArray<StretchRow>;
}

export interface CommGraphPairPage {
  /** Oldest first. */
  readonly rows: ReadonlyArray<CommGraphPairRow>;
  /** Where the next older page goes on from, `null` with none left. */
  readonly next: StretchPlace | null;
}

export type IsOfCommGraphPair = (event: CommGraphEvent) => boolean;

export interface CommGraphPairHistory {
  /** The graph's part as it was last seen. */
  readonly own: HeldRange;
  /** Where the graph's part begins, and this ends. */
  readonly end: StretchPlace;
  /** The person's own messages of the pair, oldest first. */
  readonly rows: ReadonlyArray<CommGraphPairRow>;
  /** How far back `rows` go, `null` once the pair's first message is in. */
  readonly from: StretchPlace | null;
  readonly state: "ready" | "loading" | "failed";
}

/** What is kept for a reader at the newest end: one step of drawn rows. */
const KEPT_ROWS = 100;

/** Where the held messages begin, `null` when no older ones exist. */
export function commGraphPairHistoryEnd(own: HeldRange): StretchPlace | null {
  return own.older.kind === "end" ? null : own.older.from;
}

/** Asks for the first page before the held messages. */
export function openCommGraphPairHistory(
  own: HeldRange,
): CommGraphPairHistory | null {
  const end = commGraphPairHistoryEnd(own);
  return end === null
    ? null
    : { own, end, rows: [], from: end, state: "loading" };
}

/**
 * `history` for what the graph holds now, or `null` once the two no longer
 * meet. For a reader at the newest end it stays short, however long the panel
 * is open.
 */
export function followCommGraphPairHistory(input: {
  readonly history: CommGraphPairHistory;
  readonly feeds: CommGraphPairFeeds;
  readonly isOfPair: IsOfCommGraphPair;
  readonly isAtNewest: boolean;
}): CommGraphPairHistory | null {
  const { feeds, history, isAtNewest, isOfPair } = input;
  if (feeds.own === history.own) return history;
  const moved = withEndMoved(history, feeds.own, isOfPair);
  return moved === null || !isAtNewest
    ? moved
    : trimCommGraphPairHistory(moved, feeds.team, isOfPair);
}

function withEndMoved(
  history: CommGraphPairHistory,
  own: HeldRange,
  isOfPair: IsOfCommGraphPair,
): CommGraphPairHistory | null {
  const end = commGraphPairHistoryEnd(own);
  if (end === null) return null;
  const order = compareStretchPlaces(end, history.end);
  if (order === 0) return { ...history, own };
  if (order < 0) {
    // The graph itself has gone further back.
    if (history.from !== null && compareStretchPlaces(history.from, end) >= 0) {
      return null;
    }
    const rows = history.rows.slice(0, countBefore(history.rows, end));
    return { ...history, own, end, rows };
  }
  const held = history.own.rows;
  const newest = held.at(-1);
  if (newest === undefined || compareStretchPlaces(end, placeOf(newest)) > 0) {
    return null;
  }
  const letGo = held
    .slice(countBefore(held, history.end), countBefore(held, end))
    .filter(isOfPair);
  return { ...history, own, end, rows: [...history.rows, ...letGo] };
}

/** The messages of the pair before the graph's part, a team's among them. */
export function commGraphPairHistoryRows(
  history: CommGraphPairHistory,
  team: ReadonlyArray<StretchRow>,
  isOfPair: IsOfCommGraphPair,
): ReadonlyArray<CommGraphPairRow> {
  const { end, from, rows } = history;
  const own = new Set(rows.map((row) => row.eventId));
  const teamRows = team
    .slice(from === null ? 0 : countBefore(team, from), countBefore(team, end))
    .filter((row) => isOfPair(row) && !own.has(row.eventId));
  return teamRows.length === 0
    ? rows
    : [...rows, ...teamRows].sort(compareCommGraphEvents);
}

/** Lets go of all but the newest rows, which a later page can bring again. */
export function trimCommGraphPairHistory(
  history: CommGraphPairHistory,
  team: ReadonlyArray<StretchRow>,
  isOfPair: IsOfCommGraphPair,
): CommGraphPairHistory {
  const rows = commGraphPairHistoryRows(history, team, isOfPair);
  if (rows.length <= KEPT_ROWS) return history;
  const from = placeOf(rows[rows.length - KEPT_ROWS]);
  return {
    ...history,
    rows: history.rows.slice(countBefore(history.rows, from)),
    from,
    state: "ready",
  };
}

/** A page without a message of the pair asks for the next one at once. */
export function withCommGraphPairPage(
  history: CommGraphPairHistory,
  page: CommGraphPairPage,
  isOfPair: IsOfCommGraphPair,
): CommGraphPairHistory {
  const older = page.rows.filter(isOfPair);
  return {
    ...history,
    rows: [...older, ...history.rows],
    from: page.next,
    state: older.length === 0 && page.next !== null ? "loading" : "ready",
  };
}

function placeOf(row: CommGraphPairRow): StretchPlace {
  return { capturedAt: row.timestamp, eventId: row.eventId };
}

/** How many of `rows` stand before `place`. */
function countBefore(
  rows: ReadonlyArray<CommGraphPairRow>,
  { capturedAt, eventId }: StretchPlace,
): number {
  const cursor = { timestamp: capturedAt, eventId, hostId: "", id: 0 };
  return commGraphRowsAround(rows, cursor).before;
}
