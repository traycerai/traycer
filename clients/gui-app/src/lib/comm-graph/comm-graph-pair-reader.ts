/**
 * Reads the older messages of one pair for its panel, a page at a time: the
 * person's own from the cloud, and a team's from the arms, which hold all of
 * theirs in memory.
 */
import { readCommunicationGraphPairPage } from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  isCursorAfter,
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionManager,
  type PublishedGraph,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphAgentAt,
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import { countRowsTo } from "@/lib/comm-graph/held-feed-merge";
import {
  compareStretchPlaces,
  placeOfStretchRow,
  STRETCH_PAGE_ROWS,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";
import { readStretchPage } from "@/lib/comm-graph/held-stretch-page";

/** The most the cloud gives of a pair in one answer. */
export const COMM_GRAPH_PAIR_PAGE_ROWS = 200;
const PAIR_PAGE_BYTES = 1024 * 1024;

/** The two agents of a pair. With one in another task, `b` is that one. */
export interface CommGraphPairEnds {
  readonly a: string;
  readonly b: string;
  readonly farTask: string | null;
}

export interface CommGraphPair extends CommGraphPairEnds {
  /** Whether this task has an agent with the id of `b` too. */
  readonly isFarIdKnownHere: boolean;
}

export interface CommGraphPairPage {
  /** Oldest first. */
  readonly rows: ReadonlyArray<StretchRow>;
  /** Where the next older page goes on from, `null` with none left. */
  readonly next: StretchPlace | null;
}

export type CommGraphPairReader = (
  pair: CommGraphPair,
  before: StretchPlace,
  signal: AbortSignal,
) => Promise<CommGraphPairPage>;

/** A pair's ends by one of its rows, `null` until one names both. */
export function commGraphPairEnds(
  events: ReadonlyArray<CommGraphEvent>,
  foreignEndOf: CommGraphForeignEndOf,
): CommGraphPairEnds | null {
  for (const event of events) {
    const { peerEpicId, receiverAgentId, senderAgentId } = event;
    if (senderAgentId === null || receiverAgentId === null) continue;
    const far = foreignEndOf(event);
    const farTask = far === null ? null : peerEpicId;
    return far === "sender"
      ? { a: receiverAgentId, b: senderAgentId, farTask }
      : { a: senderAgentId, b: receiverAgentId, farTask };
  }
  return null;
}

/**
 * Whether a row is a message of the pair. Both tasks can have an agent of either
 * id, so with an end in another task the ids alone do not settle it. A row of a
 * live feed does not say which end is where, and counts only if that is clear.
 */
export function isMessageOfCommGraphPair(
  pair: CommGraphPair,
  row: StretchRow,
): boolean {
  const { a, b, farTask } = pair;
  const { peerEnd, receiverAgentId: receiver, senderAgentId: sender } = row;
  if (row.kind !== "a2a_message" || row.peerEpicId !== farTask) return false;
  const isBetween =
    (sender === a && receiver === b) || (sender === b && receiver === a);
  if (!isBetween || farTask === null) return isBetween;
  if (peerEnd === undefined) return !pair.isFarIdKnownHere;
  return peerEnd !== null && commGraphAgentAt(row, peerEnd) === b;
}

/**
 * A page is complete together with what the live feed brings after it, so it may
 * be no older than what the feed has brought by the time it is asked for. What
 * it has beyond the feed is left out, and the feed brings it.
 */
export function createCommGraphPairReader(input: {
  readonly epicId: string;
  /** `null` where the graph has no messages of the person's own. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly feeds: Pick<
    CommGraphCloudSubscriptionManager,
    "appliedThrough" | "isDisposed" | "teamRows"
  > & {
    readonly getPublishedGraph: () => Pick<PublishedGraph, "deletedBelow">;
  };
}): CommGraphPairReader {
  const { client, epicId, feeds } = input;
  let isPairReadServed = true;

  const appliedThrough = (): HostCommunicationGraphCloudFeedCursor => {
    const cursor = feeds.isDisposed() ? null : feeds.appliedThrough;
    if (cursor === null) throw new Error("The graph feed changed");
    return cursor;
  };

  const readPersonPage = async (
    from: HostClient<HostRpcRegistry>,
    pair: CommGraphPair,
    before: StretchPlace,
    signal: AbortSignal,
  ): Promise<PersonPage> => {
    // A pair's own pages do not say which end is in the other task.
    if (pair.farTask === null && isPairReadServed) {
      const page = await readPairPage({
        client: from,
        epicId,
        pair,
        before,
        signal,
      });
      if (page !== null) return page;
      isPairReadServed = false;
    }
    return readFeedPage({ client: from, epicId, before, signal });
  };

  return async (pair, before, signal) => {
    if (client === null) {
      return teamPage(feeds.teamRows, pair, before, null);
    }
    let asked = appliedThrough();
    let page = await readPersonPage(client, pair, before, signal);
    if (!isAsNewAs(page, asked)) {
      asked = appliedThrough();
      page = await readPersonPage(client, pair, before, signal);
      if (!isAsNewAs(page, asked)) {
        throw new Error("The pair's page predates the applied feed");
      }
    }
    const through = appliedThrough();
    const { deletedBelow } = feeds.getPublishedGraph();
    const { next } = page;
    const rows = page.rows.filter(
      (row) =>
        !isCursorAfter(row, through) &&
        row.ingestVersion >= deletedBelow &&
        isMessageOfCommGraphPair(pair, row),
    );
    return mergePages(
      { rows, next },
      teamPage(feeds.teamRows, pair, before, next),
    );
  };
}

interface PersonPage extends CommGraphPairPage {
  /** Where the feed stood when the page was read, `null` before its first row. */
  readonly readAt: HostCommunicationGraphCloudFeedCursor | null;
}

function isAsNewAs(
  { readAt }: PersonPage,
  applied: HostCommunicationGraphCloudFeedCursor,
): boolean {
  return readAt === null
    ? applied.ingestVersion === 0
    : !isCursorAfter(applied, readAt);
}

/** `null` where the cloud or the computer does not serve such a page. */
async function readPairPage(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly pair: CommGraphPairEnds;
  readonly before: StretchPlace;
  readonly signal: AbortSignal;
}): Promise<PersonPage | null> {
  const { before, client, epicId, pair, signal } = input;
  try {
    const answer = await readCommunicationGraphPairPage(
      client,
      "host.communicationGraph.readPairPage",
      {
        epicId,
        sides: { a: [pair.a], b: [pair.b] },
        before,
        maxRows: COMM_GRAPH_PAIR_PAGE_ROWS,
        maxBytes: PAIR_PAGE_BYTES,
      },
      { responseTimeoutMs: null, signal },
    );
    if (answer.result === "unavailable") return null;
    return {
      rows: answer.events.map((event) => ({
        ...normalizeCloudEvent(event),
        eventId: event.eventId,
        ingestVersion: event.ingestVersion,
        peerEnd: null,
      })),
      next: answer.next,
      readAt: answer.resumeCursor,
    };
  } catch (error) {
    if (error instanceof HostRpcError && isUnservedMethodCode(error.code)) {
      return null;
    }
    throw error;
  }
}

async function readFeedPage(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly before: StretchPlace;
  readonly signal: AbortSignal;
}): Promise<PersonPage> {
  const { before, client, epicId, signal } = input;
  const { page, resumeCursor } = await readStretchPage(
    client,
    epicId,
    {
      purpose: "older",
      direction: "before",
      cursor: before,
      includeCursor: false,
      maxRows: STRETCH_PAGE_ROWS,
    },
    signal,
  );
  const { next, rows } = page;
  if (next !== null && compareStretchPlaces(next, before) >= 0) {
    throw new Error("The feed's page leads no further back");
  }
  return { rows, next, readAt: resumeCursor };
}

/**
 * The next older page of the arms. It goes no further back than `from`, how far
 * the person's page got: the rest comes with the pages after that one, so no
 * part of an arm is gone through twice.
 */
function teamPage(
  arms: ReadonlyArray<ReadonlyArray<StretchRow>>,
  pair: CommGraphPair,
  before: StretchPlace,
  from: StretchPlace | null,
): CommGraphPairPage {
  const found = new Map<string, StretchRow>();
  for (const arm of arms) {
    const start = from === null ? 0 : countRowsTo(arm, from, false);
    let taken = 0;
    for (
      let at = countRowsTo(arm, before, false) - 1;
      at >= start && taken <= COMM_GRAPH_PAIR_PAGE_ROWS;
      at -= 1
    ) {
      const row = arm[at];
      if (!isMessageOfCommGraphPair(pair, row)) continue;
      found.set(row.eventId, row);
      taken += 1;
    }
  }
  const rows = [...found.values()].sort(compareCommGraphEvents);
  if (rows.length <= COMM_GRAPH_PAIR_PAGE_ROWS) return { rows, next: from };
  const kept = rows.slice(-COMM_GRAPH_PAIR_PAGE_ROWS);
  return { rows: kept, next: placeOfStretchRow(kept[0]) };
}

/** The part both pages cover, each message once. */
function mergePages(
  person: CommGraphPairPage,
  team: CommGraphPairPage,
): CommGraphPairPage {
  // The team's page reaches as far back as the person's, or not that far.
  const { next } = team;
  const start = next === null ? 0 : countRowsTo(person.rows, next, false);
  return {
    rows: withCommGraphPairRows(team.rows, person.rows.slice(start)),
    next,
  };
}

/** `held` with those of `added` it lacks, in their order. */
export function withCommGraphPairRows(
  held: ReadonlyArray<StretchRow>,
  added: ReadonlyArray<StretchRow>,
): ReadonlyArray<StretchRow> {
  if (added.length === 0) return held;
  const ids = new Set(held.map((row) => row.eventId));
  const fresh = added.filter((row) => !ids.has(row.eventId));
  return fresh.length === 0
    ? held
    : [...held, ...fresh].sort(compareCommGraphEvents);
}
