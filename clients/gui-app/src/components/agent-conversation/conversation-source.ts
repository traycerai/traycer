/**
 * Where a conversation tab reads its messages from, and what it has read.
 *
 * It is one state with one reducer, so an answer cannot be undone by another
 * that was on its way: the tab leaves the pair read in the step that says it
 * cannot go on, taking its messages along, and nothing leaves `denied`.
 *
 * What it has read, and what it knows to be deleted, is kept by the feed it was
 * read from, whichever way the tab reads now. So a message that has gone stays
 * gone when the tab goes back to reading another way.
 */
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphPairPageResponseV20,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  isListedTeamCommGraphFeed,
  isPersonCommGraphFeed,
  isTeamCommGraphFeed,
  isUnverifiedCommGraphFeed,
  verifiedCommGraphFeed,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  commGraphFeedOfRow,
  isCommGraphCursorAfter,
  settledCommGraphFeed,
  type CommGraphCloudLog,
} from "@/lib/comm-graph/comm-graph-feed-evidence";

export type PairPageOf = Extract<
  HostCommunicationGraphPairPageResponseV20,
  { readonly result: "page" }
>;
/** A place in the order of the pages: when a message was sent, and its event id. */
type PairPosition = NonNullable<PairPageOf["next"]>;
/** A place in the live feed's order: when a message arrived at the cloud. */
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
  /** Where its next older page starts, `null` once its first message is in. */
  readonly before: PairPosition | null;
}

type Unfinished = PairRead & { readonly before: PairPosition };

/** Messages, each once, by event id. */
type Messages = ReadonlyMap<string, CommGraphEvent>;

/**
 * Messages by the feed they were read from (`commGraphFeedOf`). A message two
 * feeds hold is in both, and is held until neither has it.
 */
type KeptMessages = ReadonlyMap<string, Messages>;

/**
 * Newest pages that came in together. What is read on from them, older pages
 * and live rows, names them, by identity: it is theirs whatever their feed has
 * come to be called since.
 */
export interface PairOpening {
  /** Every message that had arrived by here was on the pages, if in their time. */
  readonly cursor: PairCursor | null;
}

/**
 * Everything a tab has read of its pair in one feed, a page and a live row at a
 * time. The versions and cursors in it are the feed's own.
 */
export interface FeedRead {
  readonly opening: PairOpening;
  /** Normalized on arrival. */
  readonly events: Messages;
  readonly reads: ReadonlyArray<PairRead>;
  /** Rows held back until the live feed has replayed them. */
  readonly unreplayed: Unreplayed | null;
}

/**
 * What pages say of the messages in their time: a message there that had arrived
 * and that they do not have is deleted (`isKnownGone`).
 */
interface PagesSaid extends Pick<FeedRead, "opening" | "reads"> {
  /** The ids of the messages they have. */
  readonly events: Pick<ReadonlySet<string>, "has">;
}

/**
 * What was shown through a computer before its owner was known. It may be of any
 * feed, so it tells nothing. It is drawn where the pages of `feed`, which that
 * computer reads now, have not come back to yet.
 */
interface StandIn {
  readonly feed: string;
  readonly messages: Messages;
  /**
   * Whether it was shown for the sides there are now. What was shown for others
   * goes with the first pages of `feed`, as in `earlier`.
   */
  readonly ofTheseSides: boolean;
}

/**
 * What a tab holds of its pair, by the feed it was read from, as that was known
 * when it was read. What was read through a computer whose feed was not known is
 * under one that stands for it (`ownCommGraphFeed`) until the directory names
 * whose the computer is, and is only a stand-in from then on (`withDirectory`).
 */
export interface HeldMessages {
  /** What each feed has brought, from its newest pages on. */
  readonly feeds: ReadonlyMap<string, FeedRead>;
  /**
   * What was shown before the sides became these. A feed's newest pages for
   * these take the place of its own.
   */
  readonly earlier: KeptMessages;
  /**
   * The ingest version below which the cloud has deleted every message of a
   * feed. Kept, as a page, a replay or the task's log can have been read before
   * the deletion.
   */
  readonly deletedBelow: ReadonlyMap<string, number>;
  /**
   * What the pages of a feed said that are not in `feeds` any more. Kept, as the
   * task's log can hold a message from before it was deleted.
   */
  readonly pagesSaid: ReadonlyMap<string, ReadonlyArray<PagesSaid>>;
  /**
   * The teams' feeds that the cloud has refused the task's messages in. Kept
   * until one brings its pages again, as the task's log can hold some from
   * before.
   */
  readonly refused: ReadonlySet<string>;
  /** By the feed that stood for the computer they were read through. */
  readonly standIns: ReadonlyMap<string, StandIn>;
}

export const NOTHING_HELD: HeldMessages = {
  feeds: new Map(),
  earlier: new Map(),
  deletedBelow: new Map(),
  pagesSaid: new Map(),
  refused: new Set(),
  standIns: new Map(),
};

/** What the pair read has brought, and what it is to read. */
export interface PairState extends HeldMessages {
  /** The reads that bring a feed's newest pages. */
  readonly newest: ReadonlyArray<PairRead>;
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

/** Whether `a` comes after `b` in the pages, as it does where they are drawn. */
export function sentAfter(a: PairPosition, b: PairPosition): boolean {
  return a.capturedAt === b.capturedAt
    ? a.eventId > b.eventId
    : a.capturedAt > b.capturedAt;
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
    if (least === null || sentAfter(read.before, least.before)) least = read;
  }
  return least;
}

function isUnfinished(read: PairRead): read is Unfinished {
  return read.before !== null;
}

/**
 * `read` with those of `added` in that are not `deletedBelow`, keeping every
 * stored row object as it was, so a row drawn from it is built once however many
 * pages and live rows arrive.
 */
function withEvents(
  read: FeedRead,
  added: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  deletedBelow: number,
): FeedRead {
  const fresh = added.filter(
    (event) =>
      event.ingestVersion >= deletedBelow && !read.events.has(event.eventId),
  );
  if (fresh.length === 0) return read;
  const events = new Map(read.events);
  for (const event of fresh)
    events.set(event.eventId, normalizeCloudEvent(event));
  return { ...read, events };
}

/** `messages` without those that are `gone`, itself when none is. */
function remaining(
  messages: Messages,
  gone: (event: CommGraphEvent, eventId: string) => boolean,
): Messages {
  const left = [...messages].filter(
    ([eventId, event]) => !gone(event, eventId),
  );
  return left.length === messages.size ? messages : new Map(left);
}

/** `held` without the messages of `feed` that are `gone`. */
function withoutMessages<T extends HeldMessages>(
  held: T,
  feed: string,
  gone: (event: CommGraphEvent, eventId: string) => boolean,
): T {
  let { feeds, earlier } = held;
  const read = feeds.get(feed);
  if (read !== undefined) {
    const events = remaining(read.events, gone);
    if (events !== read.events) {
      feeds = new Map(feeds).set(feed, { ...read, events });
    }
  }
  const shown = earlier.get(feed);
  if (shown !== undefined) {
    const left = remaining(shown, gone);
    if (left !== shown) earlier = new Map(earlier).set(feed, left);
  }
  const left = withoutStandIns(held, feed, gone);
  return feeds === held.feeds && earlier === held.earlier
    ? left
    : { ...left, feeds, earlier };
}

/** `held` without the stand-ins for messages of `feed` that are `gone`. */
function withoutStandIns<T extends HeldMessages>(
  held: T,
  feed: string,
  gone: (event: CommGraphEvent, eventId: string, there: StandIn) => boolean,
): T {
  const changed = [...held.standIns].flatMap(([computer, there]) => {
    if (there.feed !== feed) return [];
    const messages = remaining(there.messages, (event, eventId) =>
      gone(event, eventId, there),
    );
    return messages === there.messages
      ? []
      : [{ computer, left: { ...there, messages } }];
  });
  if (changed.length === 0) return held;
  const standIns = new Map(held.standIns);
  for (const { computer, left } of changed) {
    if (left.messages.size === 0) standIns.delete(computer);
    else standIns.set(computer, left);
  }
  return { ...held, standIns };
}

/** `held` without the stand-ins that the pages read of `feed` take the place of. */
function withoutCovered<T extends HeldMessages>(held: T, feed: string): T {
  const read = held.feeds.get(feed);
  if (read === undefined) return held;
  const older = leastFarBack(read.reads);
  return withoutStandIns(
    held,
    feed,
    ({ timestamp }, eventId, { ofTheseSides }) =>
      !ofTheseSides ||
      older === null ||
      !sentAfter(older.before, { capturedAt: timestamp, eventId }),
  );
}

/**
 * `held` once the cloud has deleted every message of `feed` below `below`. Where
 * its reads stand says nothing of that: a message sent before one that is
 * deleted can have arrived after it. So each reads on until the cloud says it is
 * done.
 */
function withDeletion<T extends HeldMessages>(
  held: T,
  feed: string,
  below: number,
): T {
  if (below <= (held.deletedBelow.get(feed) ?? 0)) return held;
  return withoutMessages(
    { ...held, deletedBelow: new Map(held.deletedBelow).set(feed, below) },
    feed,
    (event) => (event.ingestVersion ?? 0) < below,
  );
}

/** The oldest of `cursors`; `null`, the feed's own start, is older than any. */
export function oldestCursor(
  cursors: ReadonlyArray<PairCursor | null>,
): PairCursor | null {
  let oldest: PairCursor | null = null;
  for (const cursor of cursors) {
    if (cursor === null) return null;
    if (oldest === null || isCommGraphCursorAfter(oldest, cursor))
      oldest = cursor;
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
    if (head === null || !isCommGraphCursorAfter(head, after)) continue;
    throughVersion = Math.max(throughVersion ?? 0, head.ingestVersion);
  }
  return throughVersion === null ? null : { after, throughVersion };
}

/** `state` with the newest page of every read in, which open the feed. */
function withNewest(state: PairState, { feed, pages }: NewestPages): PairState {
  const heads = pages.map((page) => page.resumeCursor);
  const opened: FeedRead = {
    opening: { cursor: oldestCursor(heads) },
    events: new Map(),
    reads: state.newest.map((share, index) => ({
      ...share,
      before: pages[index].next,
    })),
    unreplayed: unreplayedAfter(heads),
  };
  const read = withEvents(
    opened,
    pages.flatMap((page) => page.events),
    state.deletedBelow.get(feed) ?? 0,
  );
  const refused = new Set(state.refused);
  refused.delete(feed);
  return withoutCovered(
    {
      ...state,
      feeds: new Map(state.feeds).set(feed, read),
      refused,
    },
    feed,
  );
}

/**
 * The messages of one feed that can be shown: those sent since the oldest time
 * every read has reached, as far as they and the live feed have come. Among
 * those none is missing. One uploaded late appears at its own time: among those
 * shown, or once the reads have reached it.
 */
function shownOf(read: FeedRead): Messages {
  const { events, reads, unreplayed } = read;
  const older = leastFarBack(reads);
  const shown = new Map<string, CommGraphEvent>();
  for (const [eventId, event] of events) {
    const sent = { capturedAt: event.timestamp, eventId };
    const arrived = { ingestVersion: event.ingestVersion ?? 0, eventId };
    if (older !== null && sentAfter(older.before, sent)) continue;
    if (
      unreplayed !== null &&
      isCommGraphCursorAfter(arrived, unreplayed.after)
    )
      continue;
    shown.set(eventId, event);
  }
  return shown;
}

/** The messages of `held` that can be shown, by feed. */
function keptPairMessages(
  held: Pick<HeldMessages, "feeds" | "earlier">,
): KeptMessages {
  const kept = new Map(held.earlier);
  for (const [feed, brought] of held.feeds) kept.set(feed, shownOf(brought));
  return kept;
}

/** The messages in `kept`, each once whichever feeds hold it, in display order. */
function messagesOf(kept: Iterable<Messages>): ReadonlyArray<CommGraphEvent> {
  const messages = new Map<string, CommGraphEvent>();
  for (const events of kept) {
    for (const [eventId, event] of events) {
      if (!messages.has(eventId)) messages.set(eventId, event);
    }
  }
  return [...messages.values()].sort(compareCommGraphEvents);
}

/** What of `HeldMessages` is drawn. */
type DrawnMessages = Pick<HeldMessages, "feeds" | "earlier" | "standIns">;

/** The messages of `held` that can be shown, in display order. */
export function heldMessages(
  held: DrawnMessages,
): ReadonlyArray<CommGraphEvent> {
  const standIns = [...held.standIns.values()].map(({ messages }) => messages);
  return messagesOf([...keptPairMessages(held).values(), ...standIns]);
}

/**
 * Whether a feed's newest pages for these sides have been in, if only stand-ins
 * are left of them.
 */
export function isPairOpened({
  feeds,
  standIns,
}: Pick<HeldMessages, "feeds" | "standIns">): boolean {
  return (
    feeds.size > 0 ||
    [...standIns.values()].some(({ ofTheseSides }) => ofTheseSides)
  );
}

/** The messages the pair read draws: none until it is opened. */
export function shownPairMessages(
  held: DrawnMessages,
): ReadonlyArray<CommGraphEvent> {
  return isPairOpened(held) ? heldMessages(held) : [];
}

/**
 * Those of `held` that a team's computer brought, while `directory` lists one of
 * that team. A refusal to the person says nothing of what the team may read.
 * Stand-ins can be the person's.
 */
export function heldTeamMessages(
  held: HeldMessages,
  directory: CommGraphDirectory,
): ReadonlyArray<CommGraphEvent> {
  return messagesOf(
    [...keptPairMessages(held)].flatMap(([feed, messages]) =>
      isListedTeamCommGraphFeed(feed, directory) ? [messages] : [],
    ),
  );
}

/** The newest page of every read, in their order, from one host. */
interface NewestPages {
  readonly feed: string;
  readonly pages: ReadonlyArray<PairPageOf>;
}

/** What a page, a live row or the reader adds to what has been read. */
export type PairStep =
  | (NewestPages & { readonly type: "newest" })
  | { readonly type: "askOlder"; readonly of: object }
  | FeedStep;

/** What is read on from the pages `opening` names. */
type FeedStep = { readonly opening: PairOpening } & (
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
  | { readonly type: "caughtUp"; readonly version: number }
);

function withStep(state: PairState, step: PairStep): PairState {
  if (step.type === "newest") return withNewest(state, step);
  if (step.type === "askOlder") return { ...state, olderAsked: step.of };
  const asked = step.type === "older" ? { ...state, olderAsked: null } : state;
  const opened = [...state.feeds].find(
    ([, read]) => read.opening === step.opening,
  );
  if (opened === undefined) return asked;
  const [feed, read] = opened;
  if (step.type === "deleted") return withDeletion(state, feed, step.below);
  const changed = withFeedStep(read, step, state.deletedBelow.get(feed) ?? 0);
  if (changed === read) return asked;
  return withoutCovered(
    { ...asked, feeds: new Map(state.feeds).set(feed, changed) },
    feed,
  );
}

function withFeedStep(
  read: FeedRead,
  step: Exclude<FeedStep, { readonly type: "deleted" }>,
  deletedBelow: number,
): FeedRead {
  switch (step.type) {
    case "older":
      return {
        ...withEvents(read, step.page.events, deletedBelow),
        reads: read.reads.map((share) =>
          share === step.asked ? { ...share, before: step.page.next } : share,
        ),
      };
    case "rows":
      return withEvents(read, step.events, deletedBelow);
    case "caughtUp":
      return read.unreplayed !== null &&
        step.version >= read.unreplayed.throughVersion
        ? { ...read, unreplayed: null }
        : read;
  }
}

/**
 * Whether pages say that `event`, of their feed, has been deleted: they cover the
 * time it was sent at, were read after it had arrived, and do not have it.
 */
function isKnownGone(
  { opening, events, reads }: PagesSaid,
  event: CommGraphEvent,
): boolean {
  const eventId = event.eventId ?? "";
  const arrived = { ingestVersion: event.ingestVersion ?? 0, eventId };
  if (
    events.has(eventId) ||
    opening.cursor === null ||
    isCommGraphCursorAfter(arrived, opening.cursor)
  ) {
    return false;
  }
  const sent = { capturedAt: event.timestamp, eventId };
  return reads.some(
    ({ sides, before }) =>
      (before === null || !sentAfter(before, sent)) &&
      isConversationMessage(
        { a: new Set(sides.a), b: new Set(sides.b) },
        event,
      ),
  );
}

/** Whether any pages read of `feed` say that `event`, of it, has been deleted. */
function isSaidGone(
  { feeds, pagesSaid }: HeldMessages,
  feed: string,
  event: CommGraphEvent,
): boolean {
  const read = feeds.get(feed);
  return (
    (read !== undefined && isKnownGone(read, event)) ||
    (pagesSaid.get(feed) ?? []).some((said) => isKnownGone(said, event))
  );
}

/** Whether `held` knows that `event`, of `feed`, has been deleted. */
function isDeleted(
  held: HeldMessages,
  feed: string,
  event: CommGraphEvent,
): boolean {
  return (
    (event.ingestVersion ?? 0) < (held.deletedBelow.get(feed) ?? 0) ||
    isSaidGone(held, feed, event)
  );
}

/** `pagesSaid` with what the pages in `feeds` say, before those go. */
function withPagesOf(
  pagesSaid: HeldMessages["pagesSaid"],
  feeds: Iterable<readonly [string, FeedRead]>,
): HeldMessages["pagesSaid"] {
  const kept = new Map(pagesSaid);
  for (const [feed, { opening, reads, events }] of feeds) {
    const said = { opening, reads, events: new Set(events.keys()) };
    kept.set(feed, [...(kept.get(feed) ?? []), said]);
  }
  return kept;
}

/**
 * `held` once `directory` is known to name an owner for a computer that it was
 * read through before. Nothing says that the owner was the same then. So what
 * was shown is only a stand-in for what the computer reads now, and the rest
 * goes. All of it goes when the directory does not list the computer.
 */
function withDirectory<T extends HeldMessages>(
  held: T,
  directory: CommGraphDirectory,
): T {
  const { feeds, earlier, deletedBelow, pagesSaid } = held;
  const read = new Set(
    [feeds, earlier, deletedBelow, pagesSaid]
      .flatMap((byFeed) => [...byFeed.keys()])
      .filter(isUnverifiedCommGraphFeed),
  );
  let left = held;
  for (const computer of new Set([...read, ...held.standIns.keys()])) {
    const feed = verifiedCommGraphFeed(computer, directory);
    const isSaid =
      feed === computer ||
      (!read.has(computer) && held.standIns.get(computer)?.feed === feed);
    if (!isSaid) left = withComputerNamed(left, computer, feed);
  }
  return left;
}

/** `held` once `computer`, a feed that stood for one, is said to read `feed`. */
function withComputerNamed<T extends HeldMessages>(
  held: T,
  computer: string,
  feed: string | null,
): T {
  const there = held.standIns.get(computer);
  const messages = new Map([
    ...(there?.messages ?? []),
    ...(keptPairMessages(held).get(computer) ?? []),
  ]);
  const without = <V>(byFeed: ReadonlyMap<string, V>): Map<string, V> => {
    const rest = new Map(byFeed);
    rest.delete(computer);
    return rest;
  };
  const standIns = without(held.standIns);
  const left: T = {
    ...held,
    feeds: without(held.feeds),
    earlier: without(held.earlier),
    deletedBelow: without(held.deletedBelow),
    pagesSaid: without(held.pagesSaid),
    standIns,
  };
  if (feed === null || held.refused.has(feed) || messages.size === 0) {
    return left;
  }
  const ofTheseSides = held.feeds.has(computer) || there?.ofTheseSides === true;
  standIns.set(computer, { feed, messages, ofTheseSides });
  return withoutStandIns(withoutCovered(left, feed), feed, (event) =>
    isDeleted(left, feed, event),
  );
}

/**
 * `held` with what the task's log says of it: what the cloud has deleted and,
 * when the log is followed (`settles`), each message it has come past without.
 * A log that is only looked at stands where it was left, and settles nothing.
 */
export function withLog<T extends HeldMessages>(
  held: T,
  { log: { events, evidence }, settles }: LogReading,
): T {
  const left = [...evidence.deletedBelow].reduce(
    (rest, [feed, below]) => withDeletion(rest, feed, below),
    held,
  );
  const feed = settles ? settledCommGraphFeed(evidence) : null;
  if (feed === null) return left;
  const logged = new Set(events.map((event) => event.eventId));
  return withoutMessages(
    left,
    feed,
    (event, eventId) =>
      (event.ingestVersion ?? 0) <= evidence.version && !logged.has(eventId),
  );
}

/**
 * The log's messages between `sides`, in display order, without those that `held`
 * knows to be deleted or refused.
 */
export function messagesInLog(
  held: HeldMessages,
  { events, standIns, evidence }: CommGraphCloudLog,
  sides: AgentConversationSides,
): ReadonlyArray<CommGraphEvent> {
  const left = events.filter((event) => {
    if (!isConversationMessage(sides, event)) return false;
    const feed = commGraphFeedOfRow(evidence, event);
    return (
      feed === null ||
      (!held.refused.has(feed) && !isDeleted(held, feed, event))
    );
  });
  if (standIns.length === 0) return left;
  return [
    ...left,
    ...standIns.filter((event) => isConversationMessage(sides, event)),
  ].sort(compareCommGraphEvents);
}

/**
 * `held` without any message of `feed`, or a stand-in for one. What is known to
 * be deleted there stays.
 */
function withoutFeed<T extends HeldMessages>(held: T, feed: string): T {
  const left = withoutStandIns(held, feed, () => true);
  const read = held.feeds.get(feed);
  if (read === undefined && !held.earlier.has(feed)) return left;
  const feeds = new Map(held.feeds);
  const earlier = new Map(held.earlier);
  feeds.delete(feed);
  earlier.delete(feed);
  const pagesSaid =
    read === undefined
      ? held.pagesSaid
      : withPagesOf(held.pagesSaid, [[feed, read]]);
  return { ...left, feeds, earlier, pagesSaid };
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
  /**
   * The task's whole feed, for the rest of the tab's life, over what was in when
   * the tab left the pair read.
   */
  | { readonly kind: "feed"; readonly read: HeldMessages }
  /**
   * The cloud has said that this person may not read the task. What is left is
   * their teams'.
   */
  | { readonly kind: "denied"; readonly read: HeldMessages };

/** The task's log as the tab has it. */
export interface LogReading {
  readonly log: CommGraphCloudLog;
  /** Whether it is read on, so that what it has come past without is deleted. */
  readonly settles: boolean;
}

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
  /** The cloud has refused what was asked of `feed`. */
  | { readonly type: "denied"; readonly feed: string }
  /** What the app knows of its computers. */
  | { readonly type: "directory"; readonly directory: CommGraphDirectory }
  | { readonly type: "log"; readonly reading: LogReading };

/**
 * The pair read of `sides`, or the whole feed when they are too many chats, over
 * what the tab `held` before it.
 */
export function openedConversation(
  sides: AgentConversationSides,
  key: string,
  held: HeldMessages,
): ConversationSource {
  const newest = pairReads(sides);
  const read: HeldMessages = {
    ...heldOf(held),
    feeds: new Map(),
    earlier: keptPairMessages(held),
    pagesSaid: withPagesOf(held.pagesSaid, held.feeds),
    standIns: new Map(
      [...held.standIns].map(([computer, there]): [string, StandIn] => [
        computer,
        { ...there, ofTheseSides: false },
      ]),
    ),
  };
  if (newest === null) return { kind: "feed", read };
  return {
    kind: "pair",
    sides,
    key,
    read: { ...read, newest, olderAsked: null },
    reach: "some",
  };
}

/** `source` with what `change` makes of the messages it holds. */
function withHeld(
  source: ConversationSource,
  change: <T extends HeldMessages>(held: T) => T,
): ConversationSource {
  if (source.kind === "pair") {
    const read = change(source.read);
    return read === source.read ? source : { ...source, read };
  }
  const read = change(source.read);
  return read === source.read ? source : { ...source, read };
}

/** What `read` holds, for a tab that has left the pair read. */
function heldOf(read: HeldMessages): HeldMessages {
  const { feeds, earlier, deletedBelow, pagesSaid, refused, standIns } = read;
  return { feeds, earlier, deletedBelow, pagesSaid, refused, standIns };
}

/**
 * A refusal ends what is read of its own feed, and takes that feed's messages
 * off the screen. The person's ends the pair read with it: no other computer is
 * asked.
 */
function withRefusal(
  source: ConversationSource,
  feed: string,
): ConversationSource {
  const left = withHeld(source, (held) => withoutFeed(held, feed));
  if (!isPersonCommGraphFeed(feed)) {
    return isTeamCommGraphFeed(feed)
      ? withHeld(left, (held) => ({
          ...held,
          refused: new Set(held.refused).add(feed),
        }))
      : left;
  }
  return left.kind === "denied"
    ? left
    : { kind: "denied", read: heldOf(left.read) };
}

export function conversationSource(
  source: ConversationSource,
  action: ConversationAction,
): ConversationSource {
  if (action.type === "directory") {
    return withHeld(source, (held) => withDirectory(held, action.directory));
  }
  if (action.type === "log") {
    return withHeld(source, (held) => withLog(held, action.reading));
  }
  if (action.type === "denied") return withRefusal(source, action.feed);
  if (source.kind !== "pair") return source;
  if (action.type === "sides") {
    return openedConversation(action.sides, action.key, source.read);
  }
  if (action.key !== source.key) return source;
  if (action.type === "leave") {
    return { kind: "feed", read: heldOf(source.read) };
  }
  if (action.type === "reach") {
    return { ...source, reach: action.reach };
  }
  const read = withStep(source.read, action.step);
  return read === source.read ? source : { ...source, read };
}
