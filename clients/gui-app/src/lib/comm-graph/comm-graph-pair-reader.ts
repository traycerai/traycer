/**
 * Reads the older messages of one pair for its panel, a page of one feed at a
 * time: the person's own, or a team environment's.
 */
import { readCommunicationGraphPairPage } from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphFeedPageResponseV10,
  HostCommunicationGraphPairPageResponseV20,
} from "@traycer/protocol/host/epic/communication-graph";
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
import { readEnvironmentCommGraphEventDetails } from "@/lib/comm-graph/comm-graph-event-details";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import {
  compareStretchPlaces,
  STRETCH_PAGE_ROWS,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";
import {
  readEnvironmentGraphPage,
  readGraphPage,
  stretchRowOfPage,
  type EnvironmentFeed,
} from "@/lib/comm-graph/held-stretch-page";
import { askEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";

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

/** What a page is read of: a feed, by its team environment, and up to where. */
export interface CommGraphPairPageStart {
  /** `null` for the person's own feed. */
  readonly feed: string | null;
  readonly before: StretchPlace;
}

export type CommGraphPairReader = (
  pair: CommGraphPair,
  start: CommGraphPairPageStart,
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

/** What the cloud is asked for of one feed, and what the graph has of it. */
interface PairFeed {
  /** `null` where the cloud or the computer does not serve such a page. */
  readonly pairPage: (
    request: PairPageRequest,
    signal: AbortSignal,
  ) => Promise<PairPage | null>;
  readonly feedPage: (
    before: StretchPlace,
    signal: AbortSignal,
  ) => Promise<HostCommunicationGraphFeedPageResponseV10>;
  /** Throws once it is not a feed that the graph draws from any more. */
  readonly appliedThrough: () => HostCommunicationGraphCloudFeedCursor | null;
  readonly isDeleted: (row: StretchRow) => boolean;
  /** `rows` as the panel can show them. */
  readonly finished: (
    rows: ReadonlyArray<StretchRow>,
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<StretchRow>>;
}

/**
 * A page is complete together with what the live feed brings after it, so it may
 * be no older than what the feed has brought by the time it is asked for. What
 * it has beyond the feed is left out, and the feed brings it.
 */
export function createCommGraphPairReader(input: {
  readonly epicId: string;
  /** Reads the person's feed, `null` where the graph has none of theirs. */
  readonly client: HostClient<HostRpcRegistry> | null;
  /** Reads the teams' feeds, `null` where the graph has none. */
  readonly pool: HostClient<HostRpcRegistry> | null;
  readonly graph: Pick<
    CommGraphCloudSubscriptionManager,
    "appliedThrough" | "drawnArms" | "isDisposed"
  > & {
    readonly getPublishedGraph: () => Pick<PublishedGraph, "deletedBelow">;
  };
}): CommGraphPairReader {
  const { client, epicId, graph, pool } = input;
  const withoutPairPages = new Set<string | null>();

  const personFeed = (): PairFeed => {
    if (client === null) throw new Error("Nobody reads the person's feed");
    return {
      pairPage: (request, signal) =>
        servedPairPage(
          readCommunicationGraphPairPage(
            client,
            "host.communicationGraph.readPairPage",
            { epicId, ...request },
            { responseTimeoutMs: null, signal },
          ),
        ),
      feedPage: (before, signal) =>
        readGraphPage(client, epicId, olderThan(before), signal),
      appliedThrough: () => {
        const cursor = graph.isDisposed() ? null : graph.appliedThrough;
        if (cursor === null) throw new Error("The graph feed changed");
        return cursor;
      },
      isDeleted: ({ ingestVersion }) =>
        ingestVersion < graph.getPublishedGraph().deletedBelow,
      finished: (rows) => Promise.resolve(rows),
    };
  };

  const teamFeed = (environmentId: string): PairFeed => {
    if (pool === null) throw new Error("Nobody reads the teams' feeds");
    const feed = { epicId, environmentId };
    const drawn = () =>
      graph.isDisposed()
        ? undefined
        : graph.drawnArms.find((arm) => arm.environmentId === environmentId);
    const lifetime = drawn()?.lifetime;
    return {
      pairPage: (request, signal) =>
        readEnvironmentPairPage(pool, feed, request, signal),
      feedPage: (before, signal) =>
        readEnvironmentGraphPage(pool, feed, olderThan(before), signal),
      appliedThrough: () => {
        const arm = drawn();
        if (arm === undefined || arm.lifetime !== lifetime) {
          throw new Error("The team's feed changed");
        }
        return arm.appliedThrough;
      },
      isDeleted: () => false,
      finished: (rows, signal) => withTexts(pool, feed, rows, signal),
    };
  };

  return async (pair, { before, feed: environmentId }, signal) => {
    const feed =
      environmentId === null ? personFeed() : teamFeed(environmentId);

    const readPage = async (): Promise<FeedPage> => {
      // A pair's own pages do not say which end is in the other task.
      if (pair.farTask === null && !withoutPairPages.has(environmentId)) {
        const request = {
          sides: { a: [pair.a], b: [pair.b] },
          before,
          maxRows: COMM_GRAPH_PAIR_PAGE_ROWS,
          maxBytes: PAIR_PAGE_BYTES,
        };
        const page = await feed.pairPage(request, signal);
        if (page !== null) return rowsOfPairPage(page, environmentId);
        withoutPairPages.add(environmentId);
      }
      const page = await feed.feedPage(before, signal);
      return rowsOfFeedPage(page, before, environmentId);
    };

    let asked = feed.appliedThrough();
    let page = await readPage();
    if (!isAsNewAs(page, asked)) {
      asked = feed.appliedThrough();
      page = await readPage();
      if (!isAsNewAs(page, asked)) {
        throw new Error("The pair's page predates the applied feed");
      }
    }
    const through = feed.appliedThrough();
    const rows = page.rows.filter(
      (row) =>
        !isCursorAfter(row, through) &&
        !feed.isDeleted(row) &&
        isMessageOfCommGraphPair(pair, row),
    );
    return { rows: await feed.finished(rows, signal), next: page.next };
  };
}

interface FeedPage extends CommGraphPairPage {
  /** Where the feed stood when the page was read, `null` before its first row. */
  readonly readAt: HostCommunicationGraphCloudFeedCursor | null;
}

function isAsNewAs(
  { readAt }: FeedPage,
  applied: HostCommunicationGraphCloudFeedCursor | null,
): boolean {
  if (applied === null) return true;
  return readAt === null
    ? applied.ingestVersion === 0
    : !isCursorAfter(applied, readAt);
}

const olderThan = (before: StretchPlace) => ({
  direction: "before" as const,
  cursor: before,
  includeCursor: false,
  maxRows: STRETCH_PAGE_ROWS,
});

type PairPage = Extract<
  HostCommunicationGraphPairPageResponseV20,
  { readonly result: "page" }
>;

interface PairPageRequest {
  readonly sides: { readonly a: string[]; readonly b: string[] };
  readonly before: StretchPlace | null;
  readonly maxRows: number;
  readonly maxBytes: number;
}

/**
 * A page of one pair's messages in a team environment's feed, `null` where the
 * cloud serves none. `client` is the pool's.
 */
export function readEnvironmentPairPage(
  client: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
  request: PairPageRequest,
  signal: AbortSignal,
): Promise<PairPage | null> {
  return servedPairPage(
    askEnvironmentGraph(feed, () =>
      readCommunicationGraphPairPage(
        client,
        "environment.communicationGraph.readPairPage",
        { ...feed, ...request },
        { responseTimeoutMs: null, signal },
      ),
    ),
  );
}

async function servedPairPage(
  answer: Promise<HostCommunicationGraphPairPageResponseV20>,
): Promise<PairPage | null> {
  try {
    const page = await answer;
    return page.result === "unavailable" ? null : page;
  } catch (error) {
    if (error instanceof HostRpcError && isUnservedMethodCode(error.code)) {
      return null;
    }
    throw error;
  }
}

function rowsOfPairPage(
  { events, next, resumeCursor }: PairPage,
  environmentId: string | null,
): FeedPage {
  return {
    rows: events.map((event) => ({
      ...normalizeCloudEvent(event),
      eventId: event.eventId,
      ingestVersion: event.ingestVersion,
      environmentId,
      peerEnd: null,
    })),
    next,
    readAt: resumeCursor,
  };
}

function rowsOfFeedPage(
  { events, next, resumeCursor }: HostCommunicationGraphFeedPageResponseV10,
  before: StretchPlace,
  environmentId: string | null,
): FeedPage {
  if (next !== null && compareStretchPlaces(next, before) >= 0) {
    throw new Error("The feed's page leads no further back");
  }
  return {
    rows: events.map((event) => stretchRowOfPage(event, environmentId)),
    next,
    readAt: resumeCursor,
  };
}

/** `rows` with their texts. One the cloud gives none for is not to be shown. */
async function withTexts(
  client: HostClient<HostRpcRegistry>,
  feed: EnvironmentFeed,
  rows: ReadonlyArray<StretchRow>,
  signal: AbortSignal,
): Promise<ReadonlyArray<StretchRow>> {
  const missing = rows.filter((row) => row.detailsMissing === true);
  if (missing.length === 0) return rows;
  const texts = await readEnvironmentCommGraphEventDetails(
    client,
    feed,
    missing.map((row) => row.eventId),
    signal,
  );
  return rows.flatMap((row) => {
    if (row.detailsMissing !== true) return [row];
    const text = texts.get(row.eventId);
    return text === undefined
      ? []
      : [{ ...row, ...text, detailsMissing: false }];
  });
}

/**
 * `held` with those of `added` it lacks, in their order. Of a message that two
 * feeds have, the team's counts: the person's own can be deleted.
 */
export function withCommGraphPairRows(
  held: ReadonlyArray<StretchRow>,
  added: ReadonlyArray<StretchRow>,
): ReadonlyArray<StretchRow> {
  if (added.length === 0) return held;
  const rows = new Map(held.map((row) => [row.eventId, row]));
  const fresh = added.filter((row) => {
    const known = rows.get(row.eventId);
    const isFresh =
      known === undefined ||
      (known.environmentId === null && row.environmentId !== null);
    if (isFresh) rows.set(row.eventId, row);
    return isFresh;
  });
  return fresh.length === 0
    ? held
    : [...rows.values()].sort(compareCommGraphEvents);
}
