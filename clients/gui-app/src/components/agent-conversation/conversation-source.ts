/**
 * Where a conversation tab reads its messages from, and what it has read.
 *
 * It is one state with one reducer, so an answer cannot be undone by another
 * that was on its way: the tab leaves the pair read in the step that says it
 * cannot go on, taking its messages along, and nothing leaves `denied`.
 */
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import { ownCommGraphFeed } from "@/lib/comm-graph/comm-graph-feed";

export type PairPageOf = Extract<
  ResponseOfMethod<HostRpcRegistry, "host.communicationGraph.readPairPage">,
  { readonly result: "page" }
>;
export type PairCursor = HostCommunicationGraphCloudFeedCursor;

/**
 * The chat-to-chat combinations one read takes: the cloud serves 64 directed
 * pairs, and a combination is two of them.
 */
const MAX_COMBINATIONS_PER_READ = 32;
/**
 * The most reads one conversation is split into, all sent as it opens: ten
 * chats a side. Past it the cloud would be asked for hundreds of pairs that
 * mostly never spoke.
 */
const MAX_READS = 4;
/** One paged read, of the whole conversation or a share of its chats. */
export interface PairRead {
  readonly sides: { readonly a: string[]; readonly b: string[] };
  /** Where its next older page ends, `null` once its first message is in. */
  readonly before: PairCursor | null;
}

type Unfinished = PairRead & { readonly before: PairCursor };

/**
 * Messages by event id, by the feed they were read from (`commGraphFeedOf`). A
 * message two feeds hold is in both, and is held until neither has it.
 */
export type KeptMessages = ReadonlyMap<
  string,
  ReadonlyMap<string, CommGraphEvent>
>;

/**
 * Everything a tab has read of its pair in one feed, a page and a live row at a
 * time. The versions and cursors in it are the feed's own.
 */
export interface FeedRead {
  /** Each message once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  readonly reads: ReadonlyArray<PairRead>;
  /**
   * The cloud has deleted every message below this ingest version. Kept, as a
   * page or a replay read before the deletion can still bring them.
   */
  readonly deletedBelow: number;
  /** Rows held back until the live feed has replayed them. */
  readonly unreplayed: Unreplayed | null;
}

/** Everything a tab has read of its pair. */
export interface PairState {
  /** The reads that bring a feed's newest pages. */
  readonly newest: ReadonlyArray<PairRead>;
  /** What each feed has brought, from its newest pages on. */
  readonly feeds: ReadonlyMap<string, FeedRead>;
  /**
   * What was shown before the sides became these, of each feed whose newest
   * pages for these are not in yet.
   */
  readonly earlier: KeptMessages;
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
 * 9 by 13 chats for one; those go to the whole feed too.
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

export function cursorAfter(
  candidate: PairCursor,
  current: PairCursor | null,
): boolean {
  return (
    current === null ||
    candidate.ingestVersion > current.ingestVersion ||
    (candidate.ingestVersion === current.ingestVersion &&
      candidate.eventId > current.eventId)
  );
}

/**
 * The read that has come back the least far, which holds the conversation
 * there: another read's older messages would leave a gap where its own are
 * missing. `null` once every read has reached its first message.
 */
export function leastFarBack(
  reads: ReadonlyArray<PairRead>,
): Unfinished | null {
  let least: Unfinished | null = null;
  for (const read of reads) {
    if (!isUnfinished(read)) continue;
    if (least === null || cursorAfter(read.before, least.before)) least = read;
  }
  return least;
}

function isUnfinished(read: PairRead): read is Unfinished {
  return read.before !== null;
}

/**
 * `read` with `added` in, keeping every stored row object as it was, so a row
 * drawn from it is built once however many pages and live rows arrive.
 */
function withEvents(
  read: FeedRead,
  added: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): FeedRead {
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
 * `reads` with each one that has only deleted messages left at its end, and
 * `reads` itself when there is none, so a page still out is not asked for twice.
 */
function withoutDeleted(
  reads: ReadonlyArray<PairRead>,
  deletedBelow: number,
): ReadonlyArray<PairRead> {
  const isDone = ({ before }: PairRead): boolean =>
    before !== null && before.ingestVersion < deletedBelow;
  if (!reads.some(isDone)) return reads;
  return reads.map((read) => (isDone(read) ? { ...read, before: null } : read));
}

/** `read` once the cloud has deleted every message below `frontier`. */
function withDeletion(read: FeedRead, frontier: number): FeedRead {
  if (frontier <= read.deletedBelow) return read;
  return {
    ...read,
    deletedBelow: frontier,
    events: new Map(
      [...read.events].filter(
        ([, event]) => (event.ingestVersion ?? 0) >= frontier,
      ),
    ),
    reads: withoutDeleted(read.reads, frontier),
  };
}

/** The oldest of `cursors`; `null`, the feed's own start, is older than any. */
export function oldestCursor(
  cursors: ReadonlyArray<PairCursor | null>,
): PairCursor | null {
  let oldest: PairCursor | null = null;
  for (const cursor of cursors) {
    if (cursor === null) return null;
    if (oldest === null || cursorAfter(oldest, cursor)) oldest = cursor;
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
    if (head === null || !cursorAfter(head, after)) continue;
    throughVersion = Math.max(throughVersion ?? 0, head.ingestVersion);
  }
  return throughVersion === null ? null : { after, throughVersion };
}

/** `state` with the newest page of every read in, which open the feed. */
function withNewest(
  state: PairState,
  { feed, hostId, pages }: NewestPages,
): PairState {
  const feeds = new Map(state.feeds);
  const earlier = new Map(state.earlier);
  // What this host brought while its feed was not known is of this feed too,
  // and these pages take its place.
  for (const replaced of [ownCommGraphFeed(hostId), feed]) {
    feeds.delete(replaced);
    earlier.delete(replaced);
  }
  const opened: FeedRead = {
    events: new Map(),
    reads: state.newest.map((share, index) => ({
      ...share,
      before: pages[index].before,
    })),
    deletedBelow: 0,
    unreplayed: unreplayedAfter(pages.map((page) => page.resumeCursor)),
  };
  feeds.set(
    feed,
    withEvents(
      opened,
      pages.flatMap((page) => page.events),
    ),
  );
  return { ...state, feeds, earlier };
}

/** `read` with the older `page` that was `asked` for in. */
function withOlder(
  read: FeedRead,
  asked: PairRead,
  page: PairPageOf,
): FeedRead {
  const reads = read.reads.map((share) =>
    share === asked ? { ...share, before: page.before } : share,
  );
  return {
    ...withEvents(read, page.events),
    reads: withoutDeleted(reads, read.deletedBelow),
  };
}

/**
 * The messages of one feed that can be shown: from the oldest place every read
 * has reached to the newest one they and the live feed have. Between the two
 * none is missing in the cloud's order, the order messages reached it. They are
 * drawn by the time they were sent, so one uploaded late can still appear among
 * those already shown, at its own time.
 */
function shownOf(read: FeedRead): ReadonlyMap<string, CommGraphEvent> {
  const { events, reads, unreplayed } = read;
  const older = leastFarBack(reads);
  const shown = new Map<string, CommGraphEvent>();
  for (const [eventId, event] of events) {
    const key = { ingestVersion: event.ingestVersion ?? 0, eventId };
    if (older !== null && cursorAfter(older.before, key)) continue;
    if (unreplayed !== null && cursorAfter(key, unreplayed.after)) continue;
    shown.set(eventId, event);
  }
  return shown;
}

/** Every message the tab holds and can show, by feed. */
export function keptPairMessages(
  read: Pick<PairState, "feeds" | "earlier">,
): KeptMessages {
  const kept = new Map(read.earlier);
  for (const [feed, brought] of read.feeds) kept.set(feed, shownOf(brought));
  return kept;
}

/** The messages in `kept`, each once whichever feeds hold it, in display order. */
export function messagesOf(kept: KeptMessages): ReadonlyArray<CommGraphEvent> {
  const messages = new Map<string, CommGraphEvent>();
  for (const events of kept.values()) {
    for (const [eventId, event] of events) {
      if (!messages.has(eventId)) messages.set(eventId, event);
    }
  }
  return [...messages.values()].sort(compareCommGraphEvents);
}

/** The messages the pair read draws: none until a feed's newest pages are in. */
export function shownPairMessages(
  read: Pick<PairState, "feeds" | "earlier">,
): ReadonlyArray<CommGraphEvent> {
  return read.feeds.size === 0 ? [] : messagesOf(keptPairMessages(read));
}

/** The newest page of every read, in their order, from one host. */
interface NewestPages {
  readonly feed: string;
  readonly hostId: string;
  readonly pages: ReadonlyArray<PairPageOf>;
}

/** What a page, a live row or the reader adds to what has been read. */
export type PairStep =
  | (NewestPages & { readonly type: "newest" })
  | {
      readonly type: "older";
      readonly feed: string;
      readonly asked: PairRead;
      readonly page: PairPageOf;
    }
  | {
      readonly type: "rows";
      readonly feed: string;
      readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
    }
  /** The cloud has deleted every message below the version. */
  | {
      readonly type: "deleted";
      readonly feed: string;
      readonly below: number;
    }
  /** The live feed has brought everything through the version. */
  | {
      readonly type: "caughtUp";
      readonly feed: string;
      readonly version: number;
    }
  | { readonly type: "askOlder"; readonly of: object };

function withStep(state: PairState, step: PairStep): PairState {
  switch (step.type) {
    case "newest":
      return withNewest(state, step);
    case "older":
      return {
        ...withFeed(state, step.feed, (read) =>
          withOlder(read, step.asked, step.page),
        ),
        olderAsked: null,
      };
    case "rows":
      return withFeed(state, step.feed, (read) =>
        withEvents(read, step.events),
      );
    case "deleted":
      return withFeed(state, step.feed, (read) =>
        withDeletion(read, step.below),
      );
    case "caughtUp":
      return withFeed(state, step.feed, (read) =>
        read.unreplayed !== null &&
        step.version >= read.unreplayed.throughVersion
          ? { ...read, unreplayed: null }
          : read,
      );
    case "askOlder":
      return { ...state, olderAsked: step.of };
  }
}

/** `state` with what `change` makes of what `feed` has brought. */
function withFeed(
  state: PairState,
  feed: string,
  change: (read: FeedRead) => FeedRead,
): PairState {
  const read = state.feeds.get(feed);
  if (read === undefined) return state;
  const changed = change(read);
  return changed === read
    ? state
    : { ...state, feeds: new Map(state.feeds).set(feed, changed) };
}

/** Whom the tab can ask for the pair's pages. */
export type PairReach =
  /** A host, or one that is still to be found. */
  | "some"
  /** Nobody, until the session or the hosts change. */
  | "none"
  /** Every host was asked and failed. One that comes back is asked again. */
  | "failed";

export type ConversationSource =
  /** The pair's own pages. */
  | {
      readonly kind: "pair";
      /** The chats it is read for, which can be others than the task's now. */
      readonly sides: AgentConversationSides;
      readonly key: string;
      readonly read: PairState;
      /** Whom it could ask when it was last drawn. */
      readonly reach: PairReach;
    }
  /** The task's whole feed, for the rest of the tab's life. */
  | {
      readonly kind: "feed";
      /** The messages that were in when the tab left the pair read. */
      readonly held: KeptMessages;
    }
  /** The cloud has said that this person may not read the task. */
  | { readonly kind: "denied" };

export type ConversationAction =
  /** The chats that stand for the two sides are others now. */
  | {
      readonly type: "sides";
      readonly key: string;
      readonly sides: AgentConversationSides;
    }
  /** `key` names the sides a read was for: one for others says nothing. */
  | { readonly type: "read"; readonly key: string; readonly step: PairStep }
  | {
      readonly type: "reach";
      readonly key: string;
      readonly reach: PairReach;
    }
  /** The cloud or a host does not serve the pair read. */
  | { readonly type: "leave"; readonly key: string }
  | { readonly type: "denied" };

const DENIED: ConversationSource = { kind: "denied" };

/**
 * The pair read of `sides`, or the whole feed when they are too many chats.
 * `earlier` is what the tab held before it.
 */
export function openedConversation(
  sides: AgentConversationSides,
  key: string,
  earlier: KeptMessages,
): ConversationSource {
  const newest = pairReads(sides);
  if (newest === null) return { kind: "feed", held: earlier };
  return {
    kind: "pair",
    sides,
    key,
    read: { newest, feeds: new Map(), earlier, olderAsked: null },
    reach: "some",
  };
}

export function conversationSource(
  source: ConversationSource,
  action: ConversationAction,
): ConversationSource {
  if (action.type === "denied") return DENIED;
  if (source.kind !== "pair") return source;
  if (action.type === "sides") {
    return openedConversation(
      action.sides,
      action.key,
      keptPairMessages(source.read),
    );
  }
  if (action.key !== source.key) return source;
  if (action.type === "leave") {
    return { kind: "feed", held: keptPairMessages(source.read) };
  }
  if (action.type === "reach") {
    return { ...source, reach: action.reach };
  }
  const read = withStep(source.read, action.step);
  return read === source.read ? source : { ...source, read };
}
