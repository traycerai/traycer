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

/** Everything a tab has read of its pair, a page and a live row at a time. */
export interface PairState {
  /** The one store: each message once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  readonly reads: ReadonlyArray<PairRead>;
  /**
   * The host that brought the newest page of every read, `null` until one has.
   * The versions and cursors here are in its order: a team's computer reads
   * another feed than a person's, and each feed counts for itself.
   */
  readonly from: string | null;
  /**
   * The cloud has deleted every message below this ingest version. Kept, as a
   * page or a replay read before the deletion can still bring them.
   */
  readonly deletedBelow: number;
  /** Rows held back until the live feed has replayed them. */
  readonly unreplayed: Unreplayed | null;
  /** An older page is wanted and has not come back. */
  readonly olderAsked: boolean;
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
 * `state` with `added` in, keeping every stored row object as it was, so a row
 * drawn from it is built once however many pages and live rows arrive.
 */
function withEvents(
  state: PairState,
  added: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): PairState {
  const fresh = added.filter(
    (event) =>
      event.ingestVersion >= state.deletedBelow &&
      !state.events.has(event.eventId),
  );
  if (fresh.length === 0) return state;
  const events = new Map(state.events);
  for (const event of fresh)
    events.set(event.eventId, normalizeCloudEvent(event));
  return { ...state, events };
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

/** `state` once the cloud has deleted every message below `frontier`. */
function withDeletion(state: PairState, frontier: number): PairState {
  if (frontier <= state.deletedBelow) return state;
  return {
    ...state,
    deletedBelow: frontier,
    events: new Map(
      [...state.events].filter(
        ([, event]) => (event.ingestVersion ?? 0) >= frontier,
      ),
    ),
    reads: withoutDeleted(state.reads, frontier),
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

/**
 * `state` with the newest page of every read in, from the host `from`.
 *
 * What an earlier host brought stays when the pages lead on from it: each holds
 * a message that is already in, at the same place in the order, or reaches the
 * read's first message. Otherwise messages could be missing in between, and the
 * pages take its place.
 */
function withNewest(
  state: PairState,
  from: string,
  pages: ReadonlyArray<PairPageOf>,
): PairState {
  const overlaps = pages.map((page) =>
    page.events.some(
      ({ eventId, ingestVersion }) =>
        state.events.get(eventId)?.ingestVersion === ingestVersion,
    ),
  );
  const leadsOn = pages.every(
    (page, index) => page.before === null || overlaps[index],
  );
  const read: PairState = {
    ...state,
    from,
    events: leadsOn ? state.events : new Map(),
    reads: state.reads.map((share, index) => {
      const { before } = pages[index];
      return before !== null && leadsOn ? share : { ...share, before };
    }),
    // Its feed tells of every deletion again as it opens.
    deletedBelow: 0,
    unreplayed: unreplayedAfter(pages.map((page) => page.resumeCursor)),
  };
  return withEvents(
    read,
    pages.flatMap((page) => page.events),
  );
}

/** `state` with the older `page` that was `asked` for in. */
function withOlder(
  state: PairState,
  asked: PairRead,
  page: PairPageOf,
): PairState {
  const reads = state.reads.map((share) =>
    share === asked ? { ...share, before: page.before } : share,
  );
  return {
    ...withEvents(state, page.events),
    reads: withoutDeleted(reads, state.deletedBelow),
    olderAsked: false,
  };
}

/**
 * The messages that can be shown: from the oldest place every read has reached
 * to the newest one they and the feed have. Between the two none is missing in
 * the cloud's order, the order messages reached it. They are drawn by the time
 * they were sent, so one uploaded late can still appear among those already
 * shown, at its own time.
 */
export function shownPairEvents(
  read: Pick<PairState, "events" | "reads" | "unreplayed">,
): ReadonlyArray<CommGraphEvent> {
  const { events, reads, unreplayed } = read;
  const older = leastFarBack(reads);
  const shown: CommGraphEvent[] = [];
  for (const [eventId, event] of events) {
    const key = { ingestVersion: event.ingestVersion ?? 0, eventId };
    if (older !== null && cursorAfter(older.before, key)) continue;
    if (unreplayed !== null && cursorAfter(key, unreplayed.after)) continue;
    shown.push(event);
  }
  return shown.sort(compareCommGraphEvents);
}

/** What a page, a live row or the reader adds to what has been read. */
export type PairStep =
  /** The newest page of every read, in their order, from one host. */
  | {
      readonly type: "newest";
      readonly from: string;
      readonly pages: ReadonlyArray<PairPageOf>;
    }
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
  | { readonly type: "askOlder" };

function withStep(state: PairState, step: PairStep): PairState {
  switch (step.type) {
    case "newest":
      return withNewest(state, step.from, step.pages);
    case "older":
      return withOlder(state, step.asked, step.page);
    case "rows":
      return withEvents(state, step.events);
    case "deleted":
      return withDeletion(state, step.below);
    case "caughtUp":
      return state.unreplayed !== null &&
        step.version >= state.unreplayed.throughVersion
        ? { ...state, unreplayed: null }
        : state;
    case "askOlder":
      return { ...state, olderAsked: true };
  }
}

export type ConversationSource =
  /** The pair's own pages. Waiting for its first one while `from` is `null`. */
  | {
      readonly kind: "pair";
      /** The chats it is read for, which can be others than the task's now. */
      readonly sides: AgentConversationSides;
      readonly key: string;
      readonly read: PairState;
      /** Its first page cannot be asked for now. */
      readonly waiting: boolean;
    }
  /** The task's whole feed, for the rest of the tab's life. */
  | {
      readonly kind: "feed";
      /** The messages that were in when the tab left the pair read. */
      readonly held: ReadonlyArray<CommGraphEvent>;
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
      readonly type: "waiting";
      readonly key: string;
      readonly waiting: boolean;
    }
  /** The pair read cannot serve the conversation, or cannot go on. */
  | { readonly type: "leave"; readonly key: string }
  | { readonly type: "denied" };

const DENIED: ConversationSource = { kind: "denied" };

/** The pair read of `sides`, or the whole feed when they are too many chats. */
export function openedConversation(
  sides: AgentConversationSides,
  key: string,
): ConversationSource {
  const reads = pairReads(sides);
  if (reads === null) return { kind: "feed", held: [] };
  return {
    kind: "pair",
    sides,
    key,
    read: {
      events: new Map(),
      reads,
      from: null,
      deletedBelow: 0,
      unreplayed: null,
      olderAsked: false,
    },
    waiting: false,
  };
}

export function conversationSource(
  source: ConversationSource,
  action: ConversationAction,
): ConversationSource {
  if (action.type === "denied") return DENIED;
  if (source.kind !== "pair") return source;
  if (action.type === "sides") {
    return openedConversation(action.sides, action.key);
  }
  if (action.key !== source.key) return source;
  if (action.type === "leave") {
    return { kind: "feed", held: shownPairEvents(source.read) };
  }
  if (action.type === "waiting") {
    return { ...source, waiting: action.waiting };
  }
  const read = withStep(source.read, action.step);
  return read === source.read ? source : { ...source, read };
}
