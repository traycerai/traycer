import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import type { CommGraphReadAttempt } from "@/components/epic-canvas/comm-graph/use-comm-graph-read-relay";
import {
  normalizeCloudEvent,
  RECONNECTING_RELAY_FAILOVER_MS,
  type CommGraphCloudStreamStatus,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";

const METHOD = "host.communicationGraph.readPairPage";
/** One page: what a conversation shows at once, and what scrolling adds. */
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;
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
/** Feed states its relay does not come back from by itself. */
const FEED_ENDED: ReadonlySet<CommGraphCloudStreamStatus> = new Set([
  "unreachable",
  "failed",
  "unsupported",
]);

type PairPageOf = Extract<
  ResponseOfMethod<HostRpcRegistry, typeof METHOD>,
  { readonly result: "page" }
>;
type PairCursor = HostCommunicationGraphCloudFeedCursor;

/**
 * Where the pair's history stands:
 *
 * - `loading`: the newest messages have not come back yet.
 * - `ready`: the newest messages are in; older ones load on request.
 * - `fallback`: this read cannot serve the conversation, so the tab reads
 *   the task's whole feed. The two sides have more chats than the reads cover
 *   (`pairReads`), the cloud answered `unavailable`, or the host predates the
 *   method.
 * - `denied`: the cloud has said that this person may not read the task.
 *   Nothing is shown, and nothing more is asked, of this host or another.
 */
export type PairConversationStatus =
  | "loading"
  | "ready"
  | "fallback"
  | "denied";

/**
 * Where the live feed stands with the messages the newest pages could not
 * place by themselves (`Unreplayed`): `running` while it replays them,
 * `stalled` while it is reconnecting instead, and `done` once none waits.
 */
export type PairReplay = "done" | "running" | "stalled";

export interface PairConversation {
  readonly status: PairConversationStatus;
  /** Every message shown so far, each once, in display order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly replay: PairReplay;
  /** No message is left to read or held back: with no events, there are none. */
  readonly complete: boolean;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; `null` while none can be asked for. */
  readonly loadOlder: (() => void) | null;
}

/** One paged read, of the whole conversation or a share of its chats. */
interface PairRead {
  readonly sides: { readonly a: string[]; readonly b: string[] };
  /** Where its next older page ends, `null` once its first message is in. */
  readonly before: PairCursor | null;
}

type Unfinished = PairRead & { readonly before: PairCursor };

/** What a batch of reads came to. */
type PairAnswer =
  | { readonly kind: "pages"; readonly pages: ReadonlyArray<PairPageOf> }
  | { readonly kind: PairReadFailure };

/**
 * Why a read brought no page: `denied` and `unserved` end the paged read, and
 * `failed` is worth asking another host about.
 */
type PairReadFailure = "denied" | "unserved" | "failed";

/** What a batch comes to when its reads fail in different ways: the first here. */
const FAILURES: ReadonlyArray<PairReadFailure> = [
  "denied",
  "unserved",
  "failed",
];

interface PairState {
  /** The one store: each message once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  /** `null` until the newest page of every read is in. */
  readonly reads: ReadonlyArray<PairRead> | null;
  /**
   * The cloud has deleted every message below this ingest version. Kept, as a
   * page or a replay read before the deletion can still bring them.
   */
  readonly deletedBelow: number;
  /** Rows held back until the live feed has replayed them. */
  readonly unreplayed: Unreplayed | null;
  /** An older page is wanted and has not come back. */
  readonly olderAsked: boolean;
  /** The cloud or a host does not serve this read. */
  readonly unserved: boolean;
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

const INITIAL: PairState = {
  events: new Map(),
  reads: null,
  deletedBelow: 0,
  unreplayed: null,
  olderAsked: false,
  unserved: false,
};

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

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

function cursorAfter(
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

/** Why `error` ended a read. */
function readFailureOf(error: unknown): PairReadFailure {
  if (!(error instanceof HostRpcError)) return "failed";
  if (isUnservedMethodCode(error.code)) return "unserved";
  // A host that refuses the app at its own door has not asked the cloud.
  return error.code === "FORBIDDEN" && hostRefusalOf(error) === null
    ? "denied"
    : "failed";
}

/**
 * One page of each of `asked`, or why there is none. A denial stops the reads
 * still out. Any other failure waits for them, as one of them can yet come back
 * with a denial, which goes first.
 */
async function readPages(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly asked: ReadonlyArray<PairRead>;
  readonly batch: AbortController;
}): Promise<PairAnswer> {
  const { client, epicId, asked, batch } = input;
  const answers = await Promise.all(
    asked.map(
      async ({ sides, before }): Promise<PairPageOf | PairReadFailure> => {
        try {
          const answer = await client.requestWithSignal(
            METHOD,
            {
              epicId,
              sides,
              before,
              maxRows: PAGE_ROWS,
              maxBytes: PAGE_BYTES,
            },
            batch.signal,
          );
          if (answer.result === "unavailable") return "unserved";
          // Asked for again, a page that leads back to itself would never end.
          const leadsOn = before === null || cursorAfter(before, answer.before);
          return leadsOn ? answer : "failed";
        } catch (error) {
          const failure = readFailureOf(error);
          if (failure === "denied") batch.abort();
          return failure;
        }
      },
    ),
  );
  for (const kind of FAILURES) {
    if (answers.includes(kind)) return { kind };
  }
  return {
    kind: "pages",
    pages: answers.filter((answer) => typeof answer !== "string"),
  };
}

/**
 * The read that has come back the least far, which holds the conversation
 * there: another read's older messages would leave a gap where its own are
 * missing. `null` once every read has reached its first message.
 */
function leastFarBack(reads: ReadonlyArray<PairRead>): Unfinished | null {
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
    reads: state.reads === null ? null : withoutDeleted(state.reads, frontier),
  };
}

/** The oldest of `cursors`; `null`, the feed's own start, is older than any. */
function oldestCursor(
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

/** `state` with the `pages` that `asked` brought: the newest ones, or an older. */
function withPages(
  state: PairState,
  asked: ReadonlyArray<PairRead>,
  pages: ReadonlyArray<PairPageOf>,
): PairState {
  const read = asked.map((share, index) => ({
    ...share,
    before: pages[index].before,
  }));
  const next = withEvents(
    state,
    pages.flatMap((page) => page.events),
  );
  if (state.reads === null) {
    return {
      ...next,
      reads: read,
      unreplayed: unreplayedAfter(pages.map((page) => page.resumeCursor)),
    };
  }
  const reads = state.reads.map((share) => {
    const index = asked.indexOf(share);
    return index === -1 ? share : read[index];
  });
  return {
    ...next,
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
function shownEvents(
  events: ReadonlyMap<string, CommGraphEvent>,
  older: Unfinished | null,
  unreplayed: Unreplayed | null,
): ReadonlyArray<CommGraphEvent> {
  const shown: CommGraphEvent[] = [];
  for (const [eventId, event] of events) {
    const key = { ingestVersion: event.ingestVersion ?? 0, eventId };
    if (older !== null && cursorAfter(older.before, key)) continue;
    if (unreplayed !== null && cursorAfter(key, unreplayed.after)) continue;
    shown.push(event);
  }
  return shown.sort(compareCommGraphEvents);
}

/**
 * Reads the pages of `asked` through `relay` and adds them, or says why there
 * are none. With nothing asked, or no relay, nothing is read.
 */
function usePages(args: {
  readonly epicId: string;
  readonly relay: CommGraphReadAttempt | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly asked: ReadonlyArray<PairRead> | null;
  /** `asked` is the newest pages: where the live feed goes on from. */
  readonly isNewest: boolean;
  readonly cursorRef: RefObject<PairCursor | null>;
  readonly setState: Dispatch<SetStateAction<PairState>>;
  readonly onDenied: () => void;
}): void {
  const { epicId, relay, client, asked, isNewest, cursorRef } = args;
  const { setState, onDenied } = args;
  useEffect(() => {
    if (client === null || relay === null || asked === null) return;
    const batch = new AbortController();
    let over = false;
    void readPages({ client, epicId, asked, batch }).then((answer) => {
      if (over) return;
      if (answer.kind === "failed") {
        relay.fail();
        return;
      }
      if (answer.kind === "denied") {
        onDenied();
        return;
      }
      if (answer.kind !== "pages") {
        setState((current) => ({ ...current, unserved: true }));
        return;
      }
      const { pages } = answer;
      relay.served();
      if (isNewest) {
        cursorRef.current = oldestCursor(
          pages.map((page) => page.resumeCursor),
        );
      }
      setState((current) => withPages(current, asked, pages));
    });
    return () => {
      over = true;
      batch.abort();
    };
  }, [asked, client, cursorRef, epicId, isNewest, onDenied, relay, setState]);
}

/**
 * Follows the task's cloud feed through `relay` from `cursorRef` on, moving the
 * cursor with each row and `caughtUp` it applies. With no relay it is closed.
 *
 * Returns whether the feed is reconnecting. As with the feed the task shares, a
 * relay that stays so gives way when `hasOtherRelay`.
 */
function useLiveTail(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relay: CommGraphReadAttempt | null;
  readonly hasOtherRelay: boolean;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly cursorRef: RefObject<PairCursor | null>;
  readonly setState: Dispatch<SetStateAction<PairState>>;
  readonly onDenied: () => void;
}): boolean {
  const { epicId, sides, relay, hasOtherRelay, opener, cursorRef } = args;
  const { setState, onDenied } = args;
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    if (relay === null || !reconnecting || !hasOtherRelay) return;
    const timer = window.setTimeout(relay.fail, RECONNECTING_RELAY_FAILOVER_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [hasOtherRelay, reconnecting, relay]);
  useEffect(() => {
    if (relay === null) return;
    const moveTo = (cursor: PairCursor): void => {
      if (cursorAfter(cursor, cursorRef.current)) {
        cursorRef.current = cursor;
      }
    };
    const add = (
      events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    ): void => {
      for (const { ingestVersion, eventId } of events) {
        moveTo({ ingestVersion, eventId });
      }
      const matching = events.filter((event) =>
        isConversationMessage(sides, event),
      );
      if (matching.length === 0) return;
      setState((current) => withEvents(current, matching));
    };
    let closed = false;
    let handle: CommGraphCloudSubscriptionHandle | null = null;
    try {
      handle = opener({
        hostId: relay.hostId,
        epicId,
        readSinceCursor: () => cursorRef.current,
        handlers: {
          onAvailability: () => {},
          onSnapshot: (events, _headVersion, frontier) => {
            if (frontier !== null) {
              setState((current) => withDeletion(current, frontier));
            }
            add(events);
          },
          onEvent: (event) => {
            add([event]);
          },
          onCaughtUp: (cursor, headVersion) => {
            if (cursor !== null) moveTo(cursor);
            setState((current) =>
              current.unreplayed !== null &&
              headVersion >= current.unreplayed.throughVersion
                ? { ...current, unreplayed: null }
                : current,
            );
          },
          onStatus: (status) => {
            setReconnecting(status === "reconnecting");
            if (status === "denied") onDenied();
            else if (FEED_ENDED.has(status)) relay.fail();
          },
        },
      });
    } catch {
      // A feed that cannot be opened at all: hand over after this effect, so
      // no state is set while it runs.
      void Promise.resolve().then(() => {
        if (!closed) relay.fail();
      });
    }
    return () => {
      closed = true;
      setReconnecting(false);
      handle?.close();
    };
  }, [cursorRef, epicId, onDenied, opener, relay, setState, sides]);
  return reconnecting;
}

/**
 * The messages `sides` sent each other, read a page at a time from cloud
 * history (`host.communicationGraph.readPairPage`) through `relay`, and
 * followed live through the task's cloud feed opened where the newest page
 * left it, only while `visible`.
 *
 * A read or a feed that fails is the relay's to answer for: its turn ends
 * (`fail`), and the next host goes on from what is held. Whatever the last
 * turn still had out is dropped, so it can neither add a row nor end the turn
 * after it. With no relay nothing is asked.
 *
 * A denial is for the caller to keep (`onDenied`), so that a read started again
 * for other sides does not ask for what this person has been refused.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relay: CommGraphReadAttempt | null;
  /** Another host could be asked in the relay's place. */
  readonly hasOtherRelay: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly denied: boolean;
  readonly onDenied: () => void;
}): PairConversation {
  const { epicId, sides, relay, client, opener, visible, denied, onDenied } =
    args;
  const [state, setState] = useState<PairState>(INITIAL);
  const liveCursorRef = useRef<PairCursor | null>(null);
  const { reads, olderAsked, unreplayed } = state;
  const newest = useMemo(() => pairReads(sides), [sides]);
  const unserved = newest === null || state.unserved;
  const older = useMemo(
    () => (reads === null ? null : leastFarBack(reads)),
    [reads],
  );
  // What to read next: the newest page of every read, then one older page at a
  // time, each once it is asked for.
  const asked = useMemo((): ReadonlyArray<PairRead> | null => {
    if (reads === null) return newest;
    return olderAsked && older !== null ? [older] : null;
  }, [newest, older, olderAsked, reads]);

  const openRelay = denied || unserved ? null : relay;
  usePages({
    epicId,
    relay: openRelay,
    client,
    asked,
    isNewest: reads === null,
    cursorRef: liveCursorRef,
    setState,
    onDenied,
  });

  const askOlder = useCallback(() => {
    setState((current) => ({ ...current, olderAsked: true }));
  }, []);

  // The live tail: only while the tab is shown, resumed where it left off.
  const reconnecting = useLiveTail({
    epicId,
    sides,
    relay: reads !== null && visible ? openRelay : null,
    hasOtherRelay: args.hasOtherRelay,
    opener,
    cursorRef: liveCursorRef,
    setState,
    onDenied,
  });

  const events = useMemo(
    () => shownEvents(state.events, older, unreplayed),
    [older, state.events, unreplayed],
  );
  const canAskOlder = client !== null && openRelay !== null && older !== null;
  return {
    status: statusOf({ denied, unserved, loading: reads === null }),
    events: denied ? NO_EVENTS : events,
    replay: replayOf(unreplayed, reconnecting),
    complete: reads !== null && older === null && unreplayed === null,
    loadingOlder: canAskOlder && olderAsked,
    loadOlder: canAskOlder && !olderAsked ? askOlder : null,
  };
}

function statusOf(read: {
  readonly denied: boolean;
  readonly unserved: boolean;
  readonly loading: boolean;
}): PairConversationStatus {
  if (read.denied) return "denied";
  if (read.unserved) return "fallback";
  return read.loading ? "loading" : "ready";
}

function replayOf(
  unreplayed: Unreplayed | null,
  reconnecting: boolean,
): PairReplay {
  if (unreplayed === null) return "done";
  return reconnecting ? "stalled" : "running";
}
