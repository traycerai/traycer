/**
 * The messages of one pair from before the ones the graph holds, for a reader
 * who goes further back than the graph does. It is an immutable value and the
 * functions that make the next one, and reads nothing itself.
 *
 * It always ends where the graph's own part begins. The graph lets its oldest
 * messages go as newer ones come, so this takes over those of the pair.
 *
 * The source joins the person's pages with the team history before it gives a
 * page to the reader.
 */
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { compareCommGraphEvents } from "@/lib/comm-graph/comm-graph-events";
import {
  COMM_GRAPH_PAIR_PAGE_ROWS,
  type CommGraphPairSides,
} from "@/lib/comm-graph/comm-graph-pair-page";
import { commGraphRowsAround } from "@/lib/comm-graph/comm-graph-timeline";
import type { HeldRange } from "@/lib/comm-graph/held-feed-merge";
import {
  compareStretchPlaces,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";

/** A message with the identity the cloud gave it, which every page has. */
export type CommGraphPairRow = CommGraphEvent & { readonly eventId: string };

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
  /** The older messages of the pair, oldest first. */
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
  readonly own: HeldRange;
  readonly isOfPair: IsOfCommGraphPair;
  readonly isAtNewest: boolean;
}): CommGraphPairHistory | null {
  const { own, history, isAtNewest, isOfPair } = input;
  if (own === history.own) return history;
  const moved = withEndMoved(history, own, isOfPair);
  return moved === null || !isAtNewest
    ? moved
    : trimCommGraphPairHistory(moved);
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

/** Lets go of all but the newest rows, which a later page can bring again. */
export function trimCommGraphPairHistory(
  history: CommGraphPairHistory,
): CommGraphPairHistory {
  if (history.rows.length <= KEPT_ROWS) return history;
  const rows = history.rows.slice(-KEPT_ROWS);
  return { ...history, rows, from: placeOf(rows[0]), state: "ready" };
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

/** The next older pair page of the team arms, without exposing an arm's log. */
export function readTeamPairPage(
  arms: ReadonlyArray<ReadonlyArray<StretchRow>>,
  sides: CommGraphPairSides,
  before: StretchPlace,
): CommGraphPairPage {
  const left = new Set(sides.a);
  const right = new Set(sides.b);
  const matches = (row: StretchRow): boolean => {
    const { senderAgentId: a, receiverAgentId: b } = row;
    return (
      row.kind === "a2a_message" &&
      a !== null &&
      b !== null &&
      ((left.has(a) && right.has(b)) || (left.has(b) && right.has(a)))
    );
  };
  const newest = new Map<string, StretchRow>();
  for (const arm of arms) {
    let found = 0;
    for (
      let at = countBefore(arm, before) - 1;
      at >= 0 && found <= COMM_GRAPH_PAIR_PAGE_ROWS;
      at -= 1
    ) {
      const row = arm[at];
      if (!matches(row)) continue;
      newest.set(row.eventId, row);
      found += 1;
    }
  }
  return limitPairPage([...newest.values()].sort(compareCommGraphEvents), null);
}

/** A panel can draw only the span both the person and the team have covered. */
export function mergeCommGraphPairPages(
  person: CommGraphPairPage,
  team: CommGraphPairPage,
): CommGraphPairPage {
  const next = newerOf(person.next, team.next);
  const rows = new Map<string, CommGraphPairRow>();
  for (const page of [person, team]) {
    for (const row of page.rows.slice(
      next === null ? 0 : countBefore(page.rows, next),
    )) {
      if (!rows.has(row.eventId)) rows.set(row.eventId, row);
    }
  }
  return limitPairPage([...rows.values()].sort(compareCommGraphEvents), next);
}

function newerOf(
  a: StretchPlace | null,
  b: StretchPlace | null,
): StretchPlace | null {
  if (a === null || b === null) return a ?? b;
  return compareStretchPlaces(a, b) > 0 ? a : b;
}

function limitPairPage(
  rows: ReadonlyArray<CommGraphPairRow>,
  next: StretchPlace | null,
): CommGraphPairPage {
  if (rows.length <= COMM_GRAPH_PAIR_PAGE_ROWS) return { rows, next };
  const kept = rows.slice(-COMM_GRAPH_PAIR_PAGE_ROWS);
  return { rows: kept, next: placeOf(kept[0]) };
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
