import { useCallback, useEffect, useMemo, useRef } from "react";
import { readCommunicationGraphPairPage } from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import {
  leastFarBack,
  shownPairMessages,
  unreadInOtherFeeds,
  type FeedRead,
  type PairCursor,
  type PairOpening,
  type PairPageOf,
  type PairPosition,
  type PairRead,
  type PairState,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { CommGraphRelayTurn } from "@/lib/comm-graph/comm-graph-cloud-relay";
import type {
  CommGraphCloudSubscriptionHandle,
  CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { isPersonCommGraphFeed } from "@/lib/comm-graph/comm-graph-feed";
import { isCommGraphCursorAfter } from "@/lib/comm-graph/comm-graph-feed-evidence";

const METHOD = "host.communicationGraph.readPairPage";
/** One page: what a conversation shows at once, and what scrolling adds. */
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;

export interface PairConversation {
  /** Every message shown so far, each once, in display order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The live feed has yet to bring messages the newest pages told of. */
  readonly replaying: boolean;
  /** No message of the feed being read is left to read or held back. */
  readonly complete: boolean;
  /**
   * Where the messages of the feed being read break off: those sent before then
   * are on its older pages. `null` with none left.
   */
  readonly before: PairPosition | null;
  /**
   * Where those of another feed do, which this host cannot bring. `null` with
   * none missing, and until the feed being read has brought its newest.
   */
  readonly unread: PairPosition | null;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; `null` while none can be asked for. */
  readonly loadOlder: (() => void) | null;
}

/** A host's turn, and the word that it is over, given in the call that ends it. */
export interface ConversationTurn extends CommGraphRelayTurn {
  readonly ended: AbortSignal;
}

/**
 * What can be read from: a host in its turn. Another object once anything in it
 * is another.
 */
export interface PairRelay {
  readonly turn: ConversationTurn;
  /** `null` while no request can be made. */
  readonly client: HostClient<HostRpcRegistry> | null;
}

/** What a read or a live feed tells the tab, whose state they are kept in. */
export interface PairReaders {
  readonly onStep: (step: PairStep) => void;
  /** The cloud or a host does not serve this read. */
  readonly onUnserved: () => void;
  /** The cloud has refused the task's messages to whom `feed` is read for. */
  readonly onDenied: (feed: string) => void;
}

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
          const answer = await readCommunicationGraphPairPage(
            client,
            METHOD,
            {
              epicId,
              sides,
              before,
              maxRows: PAGE_ROWS,
              maxBytes: PAGE_BYTES,
            },
            { responseTimeoutMs: null, signal: batch.signal },
          );
          return answer.result === "unavailable" ? "unserved" : answer;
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
 * How far the live feed has come from the pages it goes on from, for those it
 * has moved past.
 */
type LiveCursors = WeakMap<PairOpening, PairCursor>;

/**
 * Has `stop` called once: as `turn` ends, without waiting for React to clean
 * up, or by what it returns.
 */
function stopWithTurn(turn: ConversationTurn, stop: () => void): () => void {
  const { ended } = turn;
  // A feed can end the turn while it is being opened.
  if (ended.aborted) stop();
  else ended.addEventListener("abort", stop, { once: true });
  return () => {
    if (ended.aborted) return;
    ended.removeEventListener("abort", stop);
    stop();
  };
}

/**
 * Acts on the cloud's refusal of the feed of `turn`: what it brought goes. In
 * the person's own that is final. In a team's it also says that this host cannot
 * help, and the next one is asked.
 */
function refuse(turn: ConversationTurn, readers: PairReaders): void {
  if (!turn.isCurrent()) return;
  readers.onDenied(turn.feed);
  if (!isPersonCommGraphFeed(turn.feed)) turn.report("unreachable");
}

/**
 * Reads the pages of `asked` in the relay's turn. With nothing asked, or no
 * client, nothing is read. A read that fails ends the turn, and the next host
 * is asked. An answer that comes once its turn is over says nothing.
 */
function usePages(args: {
  readonly epicId: string;
  readonly relay: PairRelay | null;
  readonly asked: ReadonlyArray<PairRead> | null;
  /** The pages that `asked` goes on from, `null` when it is the newest ones. */
  readonly opening: PairOpening | null;
  readonly readers: PairReaders;
}): void {
  const { epicId, relay, asked, opening, readers } = args;
  useEffect(() => {
    if (relay === null || asked === null) return;
    const { turn, client } = relay;
    if (client === null || !turn.isCurrent()) return;
    const batch = new AbortController();
    let over = false;
    void readPages({ client, epicId, asked, batch }).then((answer) => {
      if (over || !turn.isCurrent()) return;
      switch (answer.kind) {
        case "denied":
          refuse(turn, readers);
          return;
        case "unserved":
          readers.onUnserved();
          return;
        case "failed":
          turn.report("unreachable");
          return;
        case "pages": {
          const { pages } = answer;
          if (opening === null) {
            readers.onStep({ type: "newest", feed: turn.feed, pages });
            return;
          }
          const [page] = pages;
          readers.onStep({ type: "older", opening, asked: asked[0], page });
        }
      }
    });
    const stop = stopWithTurn(turn, () => {
      batch.abort();
    });
    return () => {
      over = true;
      stop();
    };
  }, [asked, epicId, opening, readers, relay]);
}

/**
 * Follows the cloud feed `relay` reads, in its turn, from where the pages of
 * `opening` left it on, past each row and `caughtUp` it has applied since. With
 * no relay or no pages it is closed. A client that comes and goes leaves it open.
 */
function useLiveTail(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relay: PairRelay | null;
  readonly opening: PairOpening | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly readers: PairReaders;
}): void {
  const { epicId, sides, relay, opening, opener, readers } = args;
  const cursorsRef = useRef<LiveCursors>(new WeakMap());
  const turn = relay?.turn ?? null;
  useEffect(() => {
    if (turn === null || opening === null) return;
    if (!turn.isCurrent()) return;
    const { onStep } = readers;
    const cursors = cursorsRef.current;
    const place = (): PairCursor | null =>
      cursors.get(opening) ?? opening.cursor;
    const moveTo = (cursor: PairCursor): void => {
      if (isCommGraphCursorAfter(cursor, place())) cursors.set(opening, cursor);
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
      onStep({ type: "rows", opening, events: matching });
    };
    let handle: CommGraphCloudSubscriptionHandle | null = null;
    try {
      handle = opener({
        hostId: turn.hostId,
        epicId,
        readSinceCursor: place,
        handlers: {
          onAvailability: () => {},
          onSnapshot: (events, _headVersion, frontier) => {
            if (!turn.isCurrent()) return;
            if (frontier !== null)
              onStep({ type: "deleted", opening, below: frontier });
            add(events);
          },
          onEvent: (event) => {
            if (!turn.isCurrent()) return;
            add([event]);
          },
          onCaughtUp: (cursor, headVersion) => {
            if (!turn.isCurrent()) return;
            if (cursor !== null) moveTo(cursor);
            onStep({ type: "caughtUp", opening, version: headVersion });
          },
          onStatus: (status) => {
            if (status === "denied") refuse(turn, readers);
            else turn.report(status);
          },
        },
      });
    } catch {
      turn.report("unreachable");
    }
    return stopWithTurn(turn, () => {
      handle?.close();
    });
  }, [epicId, opener, opening, readers, sides, turn]);
}

interface NextRead {
  /** What the feed being read has brought. */
  readonly current: FeedRead | undefined;
  /** `PairConversation.unread`. */
  readonly unread: PairPosition | null;
  /** The read whose older page comes next, `null` with none left. */
  readonly older: PairRead | null;
  /** An older page has been asked of this relay and is not back. */
  readonly olderOut: boolean;
  /**
   * What to read now: the feed's newest pages, then one older page at a time,
   * each once it is asked for.
   */
  readonly asked: ReadonlyArray<PairRead> | null;
}

function useNextRead(read: PairState, relay: PairRelay | null): NextRead {
  const { feeds, newest, olderAsked } = read;
  // With nobody to read from, the feed that was opened last stands.
  const feed = relay === null ? [...feeds.keys()].at(-1) : relay.turn.feed;
  const current = feed === undefined ? undefined : feeds.get(feed);
  const reads = current?.reads ?? newest;
  const older = useMemo(() => leastFarBack(reads), [reads]);
  const isNewest = relay !== null && current === undefined;
  const olderOut = relay !== null && olderAsked === relay;
  const asked = useMemo((): ReadonlyArray<PairRead> | null => {
    if (isNewest) return newest;
    return olderOut && older !== null ? [older] : null;
  }, [isNewest, newest, older, olderOut]);
  const unread =
    feed === undefined || current === undefined
      ? null
      : unreadInOtherFeeds(read, feed);
  return { current, unread, older, olderOut, asked };
}

/**
 * The messages `sides` sent each other, read a page at a time from cloud
 * history (`host.communicationGraph.readPairPage`), and followed live through
 * the task's cloud feed opened where the newest page left it, only while
 * `visible`. What it reads goes to the tab's state (`readers`), and comes back
 * as `read`.
 *
 * Both run in one relay's turn. A read or a feed that fails is the relay's to
 * answer for, and the turn ends. Whatever it still had out is stopped as it
 * ends, so it can neither add a row nor end the turn after it.
 *
 * A cursor is good in the feed it came from. So a host of a feed the tab has
 * read goes on from there, and one of another is asked for the newest pages
 * first. What the other feed brought stays on screen.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly read: PairState;
  /** Whom to read from, `null` while no host can be asked. */
  readonly relay: PairRelay | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly readers: PairReaders;
}): PairConversation {
  const { epicId, sides, read, relay, opener, visible, readers } = args;
  const { feeds, earlier } = read;
  const { current, unread, older, olderOut, asked } = useNextRead(read, relay);
  const opening = current?.opening ?? null;
  usePages({ epicId, relay, asked, opening, readers });
  // The live tail: only while the tab is shown, resumed where it left off.
  useLiveTail({
    epicId,
    sides,
    relay: visible ? relay : null,
    opening,
    opener,
    readers,
  });
  const shown = useMemo(
    () => shownPairMessages({ feeds, earlier }),
    [earlier, feeds],
  );
  const askOlder = useCallback(() => {
    if (relay !== null) readers.onStep({ type: "askOlder", of: relay });
  }, [readers, relay]);
  const canAskOlder = relay !== null && relay.client !== null && older !== null;
  return {
    events: shown,
    replaying: (current?.unreplayed ?? null) !== null,
    complete:
      current !== undefined && older === null && current.unreplayed === null,
    before: older?.before ?? null,
    unread,
    loadingOlder: canAskOlder && olderOut,
    // A hidden tab asks for nothing more. What it has out still comes in, and
    // is not asked for again when it does not.
    loadOlder: visible && canAskOlder && !olderOut ? askOlder : null,
  };
}
