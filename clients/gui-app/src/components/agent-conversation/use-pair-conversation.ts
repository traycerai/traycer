import { useCallback, useEffect, useMemo, useRef } from "react";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import {
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import {
  conversationOf,
  type PairConversation,
  type PairCursor,
  type PairOpening,
  type PairPageOf,
  type PairPosition,
  type PairRead,
  type PairState,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { CommGraphRelayTurn } from "@/lib/comm-graph/comm-graph-cloud-relay";
import {
  readFeedPageBefore,
  withFeedTexts,
  type CommGraphFeedReads,
} from "@/lib/comm-graph/comm-graph-feed-reads";
import { pairReachHolding } from "@/lib/comm-graph/comm-graph-pair-reach";
import {
  commGraphRelayStatus,
  isCursorAfter,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionHandlers,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";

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
  readonly reads: CommGraphFeedReads | null;
}

/** What a read or a live feed tells the tab, whose state they are kept in. */
export interface PairReaders {
  readonly onStep: (
    step: PairStep,
    supplier: ConversationTurn | undefined,
  ) => void;
  /** The cloud or a host does not serve this read. */
  readonly onUnserved: () => void;
  /** The cloud has refused the task's messages to whom `feed` is read for. */
  readonly onDenied: (feed: string) => void;
}

/** What a live feed tells the tab. */
interface PairFeedHandlers extends CommGraphCloudSubscriptionHandlers {
  /** The feed has come as far as `cursor`, whatever it brought. */
  readonly onProgress: (cursor: PairCursor) => void;
}

export type PairFeedOpener = (
  request: CommGraphCloudSubscriptionRequest & {
    readonly handlers: PairFeedHandlers;
  },
) => CommGraphCloudSubscriptionHandle;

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
export function readFailureOf(error: unknown): PairReadFailure {
  if (!(error instanceof HostRpcError)) return "failed";
  if (isUnservedMethodCode(error.code)) return "unserved";
  // A host that refuses the app at its own door has not asked the cloud.
  return error.code === "FORBIDDEN" && hostRefusalOf(error) === null
    ? "denied"
    : "failed";
}

/** A page of the feed's own, with the messages of `sides` alone. */
async function readFeedPage(
  reads: CommGraphFeedReads,
  before: PairPosition | null,
  sides: AgentConversationSides,
  signal: AbortSignal,
): Promise<PairPageOf> {
  const page = await readFeedPageBefore(reads, before, signal);
  const messages = page.events.filter(
    (event) =>
      event.kind === "a2a_message" && isConversationMessage(sides, event),
  );
  const whole = await withFeedTexts(reads, messages, signal);
  return {
    result: "page",
    events: whole.map((event) => ({ ...event, kind: "a2a_message" as const })),
    next: page.next,
    resumeCursor: page.resumeCursor,
  };
}

/**
 * One page of each of `asked`, or why there is none. A denial stops the reads
 * still out. Any other failure waits for them, as one of them can yet come back
 * with a denial, which goes first.
 */
async function readPages(input: {
  readonly reads: CommGraphFeedReads;
  readonly sides: AgentConversationSides;
  readonly asked: ReadonlyArray<PairRead>;
  readonly batch: AbortController;
}): Promise<PairAnswer> {
  const { reads, sides, asked, batch } = input;
  const { signal } = batch;
  // One read of the conversation, which `pairReads` split for its many chats.
  const answers = await Promise.all(
    asked.map(
      async ({
        sides: pair,
        before,
      }): Promise<PairPageOf | PairReadFailure> => {
        try {
          if (pair === null) {
            return await readFeedPage(reads, before, sides, signal);
          }
          const page = await reads.pairPage(
            { sides: pair, before, maxRows: 50, maxBytes: 256 * 1024 },
            signal,
          );
          return page ?? "unserved";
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
 * Reads the pages of `asked` in the relay's turn. With nothing asked, or nobody
 * to ask it of, nothing is read. A read that fails ends the turn, and the next
 * host is asked. An answer that comes once its turn is over says nothing.
 */
function usePages(args: {
  readonly from: "pair" | "feed";
  readonly sides: AgentConversationSides;
  readonly relay: PairRelay | null;
  readonly asked: ReadonlyArray<PairRead> | null;
  /** `asked` is for the newest pages. */
  readonly newest: boolean;
  readonly readers: PairReaders;
}): void {
  const { from, sides, relay, asked, newest, readers } = args;
  useEffect(() => {
    if (relay === null || asked === null) return;
    const { turn, reads } = relay;
    if (reads === null || !turn.isCurrent()) return;
    const batch = new AbortController();
    let over = false;
    void readPages({ reads, sides, asked, batch }).then((answer) => {
      if (over || !turn.isCurrent()) return;
      switch (answer.kind) {
        case "denied":
          readers.onDenied(turn.feed);
          return;
        case "unserved":
          if (from === "feed") turn.report("unsupported");
          else readers.onUnserved();
          return;
        case "failed":
          turn.report("unreachable");
          return;
        case "pages": {
          const { pages } = answer;
          if (newest) {
            readers.onStep({ type: "newest", pages }, turn);
            return;
          }
          const [page] = pages;
          readers.onStep({ type: "older", asked: asked[0], page }, turn);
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
  }, [asked, from, newest, readers, relay, sides]);
}

/**
 * Follows the cloud feed `relay` reads, in its turn, from where the pages of
 * `opening` left it on, past all it has applied since. With no relay or no pages
 * it is closed. While pages cannot be asked for it stays open.
 */
function useLiveTail(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relay: PairRelay | null;
  readonly opening: PairOpening | null;
  readonly opener: PairFeedOpener;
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
    const moveTo = (cursor: PairCursor): boolean => {
      if (!isCursorAfter(cursor, place())) return false;
      cursors.set(opening, cursor);
      return true;
    };
    let supplied = false;
    const add = (
      events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    ): void => {
      let advanced = false;
      for (const { ingestVersion, eventId } of events) {
        if (moveTo({ ingestVersion, eventId })) advanced = true;
      }
      const matching = events.filter((event) =>
        isConversationMessage(sides, event),
      );
      if (matching.length === 0 && (supplied || !advanced)) return;
      supplied = true;
      onStep({ type: "rows", events: matching }, turn);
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
              onStep({ type: "deleted", below: frontier }, turn);
            add(events);
          },
          onEvent: (event) => {
            if (!turn.isCurrent()) return;
            add([event]);
          },
          onProgress: (cursor) => {
            if (turn.isCurrent()) moveTo(cursor);
          },
          onCaughtUp: (cursor, headVersion) => {
            if (!turn.isCurrent()) return;
            const advanced = cursor !== null && moveTo(cursor);
            if (advanced) supplied = true;
            onStep(
              { type: "caughtUp", version: headVersion },
              advanced ? turn : undefined,
            );
          },
          onStatus: (status) => {
            if (status !== "denied") turn.report(commGraphRelayStatus(status));
            else if (turn.isCurrent()) readers.onDenied(turn.feed);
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

/**
 * The messages the two sides sent each other in one feed, read one page at a time
 * from cloud history. The newest page comes first. Older ones come on demand,
 * and by themselves until the read has joined the list. They are followed live
 * through the feed's stream, opened where the newest page left it, only while
 * `visible`. What comes in goes to the tab's state (`readers`), and comes back as
 * `read`.
 *
 * Both run in one relay's turn, and every relay reads the one feed `read` is of.
 * A read or a feed that fails is the relay's to answer for: the turn ends, and
 * the next one goes on from where it was. Whatever a turn still had out is
 * stopped as it ends, so it can neither add a row nor end the turn after it.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last of it that was applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly from: "pair" | "feed";
  readonly read: PairState;
  /** Whom to read from, `null` while no host can be asked. */
  readonly relay: PairRelay | null;
  /** Of whom an older page is asked. It is given up once that is another. */
  readonly askedOf: object | null;
  readonly opener: PairFeedOpener;
  readonly visible: boolean;
  readonly readers: PairReaders;
}): PairConversation {
  const { epicId, from, read, relay, askedOf, opener, visible, readers } = args;
  const { sides, reads, opening, olderAsked } = read;
  const older = useMemo(() => pairReachHolding(reads), [reads]);
  // An older page has been asked for and is not back.
  const olderOut = relay !== null && olderAsked === askedOf;
  const asked = useMemo((): ReadonlyArray<PairRead> | null => {
    if (opening === null) return reads;
    return olderOut && older !== null ? [older] : null;
  }, [older, olderOut, opening, reads]);
  usePages({
    from,
    sides,
    relay,
    asked,
    newest: opening === null,
    readers,
  });
  // The live tail: only while the tab is shown, resumed where it left off.
  useLiveTail({
    epicId,
    sides,
    relay: visible ? relay : null,
    opening,
    opener,
    readers,
  });
  const askOlder = useCallback(() => {
    if (askedOf !== null)
      readers.onStep({ type: "askOlder", of: askedOf }, undefined);
  }, [askedOf, readers]);
  const canAskOlder = relay !== null && relay.reads !== null && older !== null;
  const loadingOlder = canAskOlder && olderOut;
  // A hidden tab asks for nothing more. What it has out still comes in, and
  // is not asked for again when it does not.
  const loadOlder = visible && canAskOlder && !olderOut ? askOlder : null;
  const readsOn = !read.hasJoined && opening !== null && older !== null;
  useEffect(() => {
    if (readsOn) loadOlder?.();
  }, [loadOlder, readsOn]);
  return useMemo(
    () => conversationOf(read, { loadingOlder, loadOlder }),
    [loadOlder, loadingOlder, read],
  );
}
