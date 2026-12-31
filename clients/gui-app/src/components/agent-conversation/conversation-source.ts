/**
 * Where a conversation tab reads the person's own messages from, and what it has
 * read. A team environment's are read the same way (`conversation-feeds.ts`).
 *
 * A read is of one set of chats in one feed, from the newest messages on, and
 * nothing that the one before knew counts in it. `ConversationSource` holds the
 * rules.
 *
 * It is one state with one reducer, so an answer cannot be undone by another
 * that was on its way: the tab leaves the pages in the step that says it cannot
 * go on, and nothing leaves `denied`.
 */
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphPairPageResponseV20,
} from "@traycer/protocol/host/epic/communication-graph";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import type { CommGraphRelayReconciliation } from "@/lib/comm-graph/comm-graph-cloud-relay";
import {
  isCursorAfter,
  normalizeCloudEvent,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { isPersonCommGraphFeed } from "@/lib/comm-graph/comm-graph-feed";
import {
  isReadBackTo,
  pairReachHolding,
  type PairReach,
} from "@/lib/comm-graph/comm-graph-pair-reach";

export type PairPageOf = Extract<
  HostCommunicationGraphPairPageResponseV20,
  { readonly result: "page" }
>;
/** A place in the order of the pages: when a message was sent, and its event id. */
export type PairPosition = NonNullable<PairPageOf["next"]>;
/** A place in the live feed's order: when a message arrived at the cloud. */
export type PairCursor = HostCommunicationGraphCloudFeedCursor;

/**
 * The chat-to-chat combinations one request takes: the cloud serves 64 directed
 * pairs, and a combination is two of them.
 */
const MAX_COMBINATIONS_PER_READ = 32;
/**
 * The most requests one conversation is split into, all sent as it opens: ten
 * chats a side. Past it the cloud would be asked for hundreds of pairs that
 * mostly never spoke.
 */
const MAX_READS = 4;

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

/**
 * What one request asks for, the whole conversation or a share of its chats, and
 * how far back it was read.
 */
export interface PairRead extends PairReach {
  /** Chats of a pair request, or `null` when reading the feed. */
  readonly sides: { readonly a: string[]; readonly b: string[] } | null;
}

/** The newest pages, which came in together. */
export interface PairOpening {
  /** Where the live feed goes on from them. */
  readonly cursor: PairCursor | null;
}

/** Messages as they are drawn, and the read, chats and feed they are of. */
export interface DrawnMessages {
  readonly readId: number;
  readonly sides: AgentConversationSides;
  readonly feed: string | null;
  /** In no order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** No message of the feed is missing among them back to here. */
  readonly reach: PairReach;
  readonly suppliers: ReadonlyMap<string, string>;
}

/** What one read is of. */
export interface ConversationRead {
  /** Another number for every read the tab starts. */
  readonly readId: number;
  readonly sidesKey: string;
  readonly sides: AgentConversationSides;
  /**
   * The person's feed it reads (`commGraphFeedsOf`), `null` before one is known,
   * or the team environment whose it is.
   */
  readonly feed: string | null;
}

/** One paged read: what it is of, and what it has brought. */
export interface PairState extends ConversationRead {
  /** Distinguishes a newly listed feed even when its read number starts over. */
  readonly identity: object;
  /**
   * What was on screen as it started, `null` with nothing there. It stays until
   * this read has joined the list, and is then replaced as a whole.
   */
  readonly previous: DrawnMessages | null;
  /**
   * What it has brought is drawn: its newest pages are in, and it was read back
   * as far as the list went where a reader had a place in that.
   */
  readonly hasJoined: boolean;
  readonly reads: ReadonlyArray<PairRead>;
  readonly suppliers: ReadonlyMap<string, string>;
  /** `null` until the newest page of every one of `reads` is in. */
  readonly opening: PairOpening | null;
  /** Each once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  /** Rows held back until the live feed has replayed them. */
  readonly unreplayed: Unreplayed | null;
  /**
   * The ingest version below which the cloud says it has deleted every message.
   * Kept, as a page or a replay can have been read before that.
   */
  readonly deletedBelow: number;
  /**
   * What an older page has been asked of and has not come back from, compared by
   * identity: once that is gone, nothing is asked for.
   */
  readonly olderAsked: object | null;
}

/**
 * The newest pages are read at different moments, so a message can be newer
 * than one read's page and older than another's. Rows after the oldest head
 * wait here until the feed has replayed from it through the newest one.
 */
interface Unreplayed {
  readonly after: PairCursor | null;
  readonly throughVersion: number;
}

function chunked<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * The reads that cover every combination of the two sides, or `null` when they
 * would be more than `MAX_READS`. Two bots with a few threads each already name
 * more than one read takes.
 *
 * Each side is cut into shares of one size (the last can be smaller): `share`
 * chats of `a` against as many of `b` as fill a read. The size that needs the
 * fewest reads is taken. Reads of differing sizes could cover a few more shapes,
 * 9 by 13 chats for one; those use feed pages too.
 */
function pairReads(
  sides: AgentConversationSides,
): ReadonlyArray<PairRead> | null {
  const a = [...sides.a];
  const b = [...sides.b];
  let fewest: ReadonlyArray<PairRead> | null = null;
  let most = MAX_READS;
  for (let share = 1; share <= MAX_COMBINATIONS_PER_READ; share += 1) {
    const aChunks = chunked(a, share);
    const bChunks = chunked(b, Math.floor(MAX_COMBINATIONS_PER_READ / share));
    if (aChunks.length * bChunks.length > most) continue;
    fewest = aChunks.flatMap((aChunk) =>
      bChunks.map((bChunk) => ({
        sides: { a: aChunk, b: bChunk },
        before: null,
      })),
    );
    most = fewest.length - 1;
  }
  return fewest;
}

/**
 * How far back `read` goes: as far as the one of its requests that has come the
 * least far.
 */
function reachOf({ reads }: Pick<PairState, "reads">): PairReach {
  return pairReachHolding(reads) ?? { before: null };
}

/**
 * `read` with those of `added` in that are not deleted, keeping every stored row
 * object as it was, so a row drawn from it is built once however many pages and
 * live rows arrive.
 */
function withEvents(
  read: PairState,
  added: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): PairState {
  const fresh = added.filter(
    (event) =>
      event.ingestVersion >= read.deletedBelow &&
      !read.events.has(event.eventId),
  );
  if (fresh.length === 0) return read;
  const events = new Map(read.events);
  for (const event of fresh)
    events.set(event.eventId, normalizeCloudEvent(event));
  return { ...read, events };
}

/**
 * `read` once the cloud has deleted every message below `below`. Where the reads
 * stand says nothing of that: a message sent before one that is deleted can have
 * arrived after it. So each reads on until the cloud says it is done.
 */
function withDeletion(read: PairState, below: number): PairState {
  if (below <= read.deletedBelow) return read;
  const isKept = ({ ingestVersion }: CommGraphEvent): boolean =>
    (ingestVersion ?? 0) >= below;
  const { previous } = read;
  return {
    ...read,
    events: new Map([...read.events].filter(([, event]) => isKept(event))),
    previous:
      previous === null || previous.feed !== read.feed
        ? previous
        : { ...previous, events: previous.events.filter(isKept) },
    deletedBelow: below,
  };
}

/** The oldest of `cursors`; `null`, the feed's own start, is older than any. */
function oldestCursor(
  cursors: ReadonlyArray<PairCursor | null>,
): PairCursor | null {
  let oldest: PairCursor | null = null;
  for (const cursor of cursors) {
    if (cursor === null) return null;
    if (oldest === null || isCursorAfter(oldest, cursor)) oldest = cursor;
  }
  return oldest;
}

/** What waits for the live feed when the newest pages were read at `heads`. */
function unreplayedAfter(
  heads: ReadonlyArray<PairCursor | null>,
): Unreplayed | null {
  const after = oldestCursor(heads);
  let throughVersion: number | null = null;
  for (const head of heads) {
    if (head === null || !isCursorAfter(head, after)) continue;
    throughVersion = Math.max(throughVersion ?? 0, head.ingestVersion);
  }
  return throughVersion === null ? null : { after, throughVersion };
}

/** `read` with the newest page of every one of its reads in, in their order. */
function withNewest(
  read: PairState,
  pages: ReadonlyArray<PairPageOf>,
): PairState {
  const heads = pages.map((page) => page.resumeCursor);
  return withEvents(
    {
      ...read,
      reads: read.reads.map((share, index) => ({
        ...share,
        before: pages[index].next,
      })),
      opening: { cursor: oldestCursor(heads) },
      unreplayed: unreplayedAfter(heads),
    },
    pages.flatMap((page) => page.events),
  );
}

/**
 * What `read` has brought that can be shown, in no order: the messages sent
 * since the oldest time every one of its reads has reached, as far as they and
 * the live feed have come. Among those none is missing. One uploaded late
 * appears at its own time: among those shown, or once the reads have reached it.
 */
function broughtMessages(
  { events, unreplayed }: PairState,
  { before }: PairReach,
): ReadonlyArray<CommGraphEvent> {
  return [...events]
    .filter(([eventId, event]) => {
      const sent = { capturedAt: event.timestamp, eventId };
      if (!isReadBackTo(before, sent)) return false;
      const arrived = { ingestVersion: event.ingestVersion ?? 0, eventId };
      return unreplayed === null || !isCursorAfter(arrived, unreplayed.after);
    })
    .map(([, event]) => event);
}

/** What the tab draws of its pages. */
export function drawnMessages(read: PairState): DrawnMessages {
  if (read.previous !== null) return read.previous;
  const { readId, sides, feed, suppliers } = read;
  const reach = reachOf(read);
  const events = read.hasJoined ? broughtMessages(read, reach) : NO_EVENTS;
  return { readId, sides, feed, suppliers, events, reach };
}

/** What a tab knows of one feed's messages. */
export interface PairConversation {
  readonly drawn: DrawnMessages;
  /** What is drawn is what this read has brought. */
  readonly hasJoined: boolean;
  /** This read's messages are drawn, or still those of the read before. */
  readonly opened: boolean;
  /** The live feed has yet to bring messages the newest pages told of. */
  readonly replaying: boolean;
  /** No message is left to read or held back. */
  readonly complete: boolean;
  /**
   * Where the messages break off: those sent before then are on older pages.
   * `null` with none left.
   */
  readonly before: PairPosition | null;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; `null` while none can be asked for. */
  readonly loadOlder: (() => void) | null;
}

export function conversationOf(
  read: PairState,
  older: Pick<PairConversation, "loadingOlder" | "loadOlder">,
): PairConversation {
  const { hasJoined, previous, unreplayed } = read;
  const reach = reachOf(read);
  const replaying = unreplayed !== null;
  return {
    ...older,
    drawn: drawnMessages(read),
    hasJoined,
    opened: hasJoined || previous !== null,
    replaying,
    complete: hasJoined && reach.before === null && !replaying,
    before: reach.before,
  };
}

/** What a page, a live row or the reader adds to what has been read. */
export type PairStep =
  /** The newest page of every read, in their order. */
  | { readonly type: "newest"; readonly pages: ReadonlyArray<PairPageOf> }
  | {
      readonly type: "stretch";
      readonly before: ReadonlyArray<PairPosition | null>;
      readonly events: PairPageOf["events"];
    }
  | { readonly type: "askOlder"; readonly of: object }
  | {
      readonly type: "older";
      readonly asked: PairRead;
      readonly page: PairPageOf;
    }
  | {
      readonly type: "rows";
      readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
    }
  /** The cloud has deleted every message below the version. */
  | { readonly type: "deleted"; readonly below: number }
  /** The live feed has brought everything through the version. */
  | { readonly type: "caughtUp"; readonly version: number };

/** `read`, drawn from now on if it goes back to `keptFrom`. */
function withJoin(read: PairState, keptFrom: PairPosition | null): PairState {
  if (read.hasJoined) return read;
  return keptFrom === null || isReadBackTo(reachOf(read).before, keptFrom)
    ? { ...read, hasJoined: true, previous: null }
    : read;
}

/** For `keptFrom` see {@link ReadStep}. */
export function withStep(
  read: PairState,
  step: PairStep,
  keptFrom: PairPosition | null,
): PairState {
  switch (step.type) {
    case "newest":
      return withJoin(withNewest(read, step.pages), keptFrom);
    case "stretch":
      return withJoin(
        withEvents(
          {
            ...read,
            reads: read.reads.map((share, index) => ({
              ...share,
              before:
                share.before !== null &&
                (step.before[index] === null ||
                  isReadBackTo(step.before[index], share.before))
                  ? step.before[index]
                  : share.before,
            })),
          },
          step.events,
        ),
        keptFrom,
      );
    case "askOlder":
      return { ...read, olderAsked: step.of };
    case "older": {
      const { asked, page } = step;
      const next = {
        ...withEvents(read, page.events),
        reads: read.reads.map((share) =>
          share === asked ? { ...share, before: page.next } : share,
        ),
        olderAsked: null,
      };
      return withJoin(next, keptFrom);
    }
    case "rows":
      return withEvents(read, step.events);
    case "deleted":
      return withDeletion(read, step.below);
    case "caughtUp":
      return read.unreplayed !== null &&
        step.version >= read.unreplayed.throughVersion
        ? { ...read, unreplayed: null }
        : read;
  }
}

/** Pages of one feed: of the pair's messages, or of all, filtered to those. */
export interface PagedConversation {
  readonly kind: "pair" | "feed";
  readonly read: PairState;
}

/** The person's pages. */
export interface PagedConversationSource extends PagedConversation {
  /** It has read nothing yet and has nobody to ask. */
  readonly waits: boolean;
  /** The teams' feeds the cloud has refused the task in. None is read again. */
  readonly refused: ReadonlySet<string>;
}

/**
 * The tab reads pages of the pair, or pages of the task filtered to the pair.
 *
 * - If the pair pages cannot be had, the tab switches to its own feed pages.
 *   Only a tab that has read nothing and has nobody to ask can draw what the
 *   graph already holds while waiting.
 * - A different feed or set of chats starts a new read. Until that has joined
 *   the list, the previous one stays. A team refusal removes that team's list
 *   immediately, as does a computer that supplied pages changing feeds.
 *   Another account or reopening starts from nothing.
 */
export type ConversationSource =
  | PagedConversationSource
  /** The cloud has said that this person may not read the task. */
  | { readonly kind: "denied" };

/** What a read brought. For any other read it says nothing. */
export interface ReadStep {
  readonly type: "read";
  readonly readId: number;
  readonly step: PairStep;
  /**
   * Where the list starts that a reader has a place in, left out or `null` with
   * no such reader. A page of a read that is not drawn yet comes with it: drawn
   * before it goes back that far, the read would cut the reader's list there.
   */
  readonly keptFrom?: PairPosition | null;
}

export type ConversationAction =
  /** The chats that stand for the two sides, or the feed, are others now. */
  | {
      readonly type: "start";
      readonly sidesKey: string;
      readonly sides: AgentConversationSides;
      readonly feed: string | null;
      readonly discardPrevious?: boolean;
    }
  | (ReadStep & {
      readonly supplier?: { readonly hostId: string; readonly feed: string };
    })
  | { readonly type: "wait"; readonly waits: boolean }
  /** The pages of one read cannot be had. For any other it says nothing. */
  | { readonly type: "leave"; readonly readId: number }
  /** The cloud has refused what was asked of `feed`. */
  | { readonly type: "denied"; readonly feed: string };

/**
 * Starts the pair's pages, or feed pages when the pair has too many chats.
 */
export function openedConversation(input: {
  readonly read: ConversationRead;
  readonly onScreen: DrawnMessages | null;
  readonly waits: boolean;
  readonly refused: ReadonlySet<string>;
}): ConversationSource {
  return openPagedConversation(input, "pair");
}

function openPagedConversation(
  {
    read,
    onScreen,
    waits,
    refused,
  }: {
    readonly read: ConversationRead;
    readonly onScreen: DrawnMessages | null;
    readonly waits: boolean;
    readonly refused: ReadonlySet<string>;
  },
  preferred: "pair" | "feed",
): PagedConversationSource {
  return { ...openedPages(read, onScreen, preferred), waits, refused };
}

/** Pages with nothing read yet, over `onScreen` until they have joined. */
export function openedPages(
  read: ConversationRead,
  onScreen: DrawnMessages | null,
  preferred: "pair" | "feed",
): PagedConversation {
  const pairs = preferred === "pair" ? pairReads(read.sides) : null;
  return {
    kind: pairs === null ? "feed" : "pair",
    read: {
      ...read,
      identity: {},
      previous: onScreen?.events.length === 0 ? null : onScreen,
      hasJoined: false,
      reads: pairs ?? [{ sides: null, before: null }],
      suppliers: new Map(),
      opening: null,
      events: new Map(),
      unreplayed: null,
      deletedBelow: 0,
      olderAsked: null,
    },
  };
}

/**
 * The feed the conversation is read from. It stays the one it is, `current`,
 * while a computer that reads it is listed, also one that has just failed: a
 * failure passes. Only then does the first computer in the list that no refusal
 * rules out name another. With nobody known to be there (`noneDialable`) the
 * list is a guess, good enough to start with and not to change by.
 */
export function feedToRead(input: {
  readonly current: string | null;
  readonly relays: CommGraphRelayReconciliation;
  readonly noneDialable: boolean;
  readonly refused: ReadonlySet<string>;
}): string | null {
  const { current, relays, noneDialable, refused } = input;
  if (current !== null && noneDialable) return current;
  const listed = relays.hostIds.flatMap((hostId) => {
    const feed = relays.feeds.get(hostId);
    return feed === undefined || refused.has(feed) ? [] : [feed];
  });
  if (current !== null && listed.includes(current)) return current;
  return listed.at(0) ?? current;
}

/**
 * A refusal takes the messages of its feed off the screen. The person's ends the
 * reading: no other computer is asked. A team's says only that no computer of
 * that team can help.
 */
function withRefusal(
  source: PagedConversationSource,
  feed: string,
): ConversationSource {
  if (isPersonCommGraphFeed(feed)) return { kind: "denied" };
  const { read, refused } = source;
  // A read and the live feed can both be told of the one refusal.
  if (refused.has(feed)) return source;
  const { readId, sidesKey, sides } = read;
  const drawn = drawnMessages(source.read);
  return openPagedConversation(
    {
      read: { readId: readId + 1, sidesKey, sides, feed: null },
      onScreen: drawn.feed === feed ? null : drawn,
      waits: false,
      refused: new Set(refused).add(feed),
    },
    source.kind,
  );
}

export function conversationSource(
  source: ConversationSource,
  action: ConversationAction,
): ConversationSource {
  if (source.kind === "denied") return source;
  if (action.type === "denied") return withRefusal(source, action.feed);
  if (action.type === "start") {
    const { sidesKey, sides, feed } = action;
    return openPagedConversation(
      {
        read: { readId: source.read.readId + 1, sidesKey, sides, feed },
        onScreen: action.discardPrevious ? null : drawnMessages(source.read),
        waits: source.waits,
        refused: source.refused,
      },
      source.kind,
    );
  }
  const { read, refused } = source;
  switch (action.type) {
    case "read": {
      if (action.readId !== read.readId) return source;
      const next = withStep(read, action.step, action.keptFrom ?? null);
      const { supplier } = action;
      if (
        supplier !== undefined &&
        read.suppliers.get(supplier.hostId) !== supplier.feed
      ) {
        return {
          ...source,
          read: {
            ...next,
            suppliers: new Map(read.suppliers).set(
              supplier.hostId,
              supplier.feed,
            ),
          },
        };
      }
      return next === read ? source : { ...source, read: next };
    }
    case "wait":
      return { ...source, waits: action.waits };
    case "leave": {
      const { readId, sidesKey, sides } = read;
      if (source.kind === "feed" || action.readId !== readId) return source;
      return openPagedConversation(
        {
          read: { readId: readId + 1, sidesKey, sides, feed: null },
          onScreen: drawnMessages(read),
          waits: false,
          refused,
        },
        "feed",
      );
    }
  }
}
