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
  drawnMessages,
  leastFarBack,
  sentAfter,
  type DrawnMessages,
  type PairCursor,
  type PairOpening,
  type PairPageOf,
  type PairPosition,
  type PairRead,
  type PairState,
  type PairStep,
} from "@/components/agent-conversation/conversation-source";
import type { CommGraphRelayTurn } from "@/lib/comm-graph/comm-graph-cloud-relay";
import { readCommGraphEventDetails } from "@/lib/comm-graph/comm-graph-event-details";
import { readGraphPage } from "@/lib/comm-graph/held-stretch-page";
import {
  isCursorAfter,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";

const METHOD = "host.communicationGraph.readPairPage";
/** One page: what a conversation shows at once, and what scrolling adds. */
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;

export interface PairConversation {
  readonly drawn: DrawnMessages;
  /** The newest messages are in, or those of the read before are still drawn. */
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
  readonly onStep: (
    step: PairStep,
    supplier: ConversationTurn | undefined,
  ) => void;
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

async function readFeedPage(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly before: PairPosition | null;
  readonly sides: AgentConversationSides;
  readonly signal: AbortSignal;
}): Promise<PairPageOf> {
  const { client, epicId, before, sides, signal } = input;
  const { events, next, resumeCursor } = await readGraphPage(
    client,
    epicId,
    { direction: "before", cursor: before, includeCursor: false, maxRows: 500 },
    signal,
  );
  if (before !== null && next !== null && !sentAfter(before, next)) {
    throw new Error("The feed page does not extend the conversation read");
  }
  const messages = events.filter(
    (event) =>
      event.kind === "a2a_message" && isConversationMessage(sides, event),
  );
  const details = await readCommGraphEventDetails(
    client,
    epicId,
    messages.map((event) => event.eventId),
    signal,
  );
  return {
    result: "page",
    events: messages.flatMap((event) => {
      const detail = details.get(event.eventId);
      return detail === undefined
        ? []
        : [{ ...event, ...detail, kind: "a2a_message" as const }];
    }),
    next,
    resumeCursor,
  };
}

/**
 * One page of each of `asked`, or why there is none. A denial stops the reads
 * still out. Any other failure waits for them, as one of them can yet come back
 * with a denial, which goes first.
 */
async function readPages(input: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly asked: ReadonlyArray<PairRead>;
  readonly batch: AbortController;
}): Promise<PairAnswer> {
  const { client, epicId, sides, asked, batch } = input;
  const answers = await Promise.all(
    asked.map(
      async ({
        sides: pair,
        before,
      }): Promise<PairPageOf | PairReadFailure> => {
        try {
          if (pair === null) {
            return await readFeedPage({
              client,
              epicId,
              before,
              sides,
              signal: batch.signal,
            });
          }
          const answer = await readCommunicationGraphPairPage(
            client,
            METHOD,
            {
              epicId,
              sides: pair,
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
 * Reads the pages of `asked` in the relay's turn. With nothing asked, or no
 * client, nothing is read. A read that fails ends the turn, and the next host
 * is asked. An answer that comes once its turn is over says nothing.
 */
function usePages(args: {
  readonly epicId: string;
  readonly from: "pair" | "feed";
  readonly sides: AgentConversationSides;
  readonly relay: PairRelay | null;
  readonly asked: ReadonlyArray<PairRead> | null;
  /** `asked` is for the newest pages. */
  readonly newest: boolean;
  readonly readers: PairReaders;
}): void {
  const { epicId, from, sides, relay, asked, newest, readers } = args;
  useEffect(() => {
    if (relay === null || asked === null) return;
    const { turn, client } = relay;
    if (client === null || !turn.isCurrent()) return;
    const batch = new AbortController();
    let over = false;
    void readPages({ client, epicId, sides, asked, batch }).then((answer) => {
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
  }, [asked, epicId, from, newest, readers, relay, sides]);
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
            if (status !== "denied") turn.report(status);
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
 * The messages the two sides sent each other, read one page at a time from
 * cloud history. The newest page comes first, then older ones on demand.
 * They are followed live
 * through the task's cloud feed, opened where the newest page left it, only while
 * `visible`. What comes in goes to the tab's state (`readers`), and comes back as
 * `read`.
 *
 * Both run in one relay's turn, and every relay reads the one feed `read` is of.
 * A read or a feed that fails is the relay's to answer for: the turn ends, and
 * the next one goes on from where it was. Whatever a turn still had out is
 * stopped as it ends, so it can neither add a row nor end the turn after it.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly from: "pair" | "feed";
  readonly read: PairState;
  /** Whom to read from, `null` while no host can be asked. */
  readonly relay: PairRelay | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly readers: PairReaders;
}): PairConversation {
  const { epicId, from, read, relay, opener, visible, readers } = args;
  const { sides, reads, opening, olderAsked } = read;
  const older = useMemo(() => leastFarBack(reads), [reads]);
  // An older page has been asked of this relay and is not back.
  const olderOut = relay !== null && olderAsked === relay;
  const asked = useMemo((): ReadonlyArray<PairRead> | null => {
    if (opening === null) return reads;
    return olderOut && older !== null ? [older] : null;
  }, [older, olderOut, opening, reads]);
  usePages({
    epicId,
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
  const drawn = useMemo(() => drawnMessages(read), [read]);
  const askOlder = useCallback(() => {
    if (relay !== null)
      readers.onStep({ type: "askOlder", of: relay }, undefined);
  }, [readers, relay]);
  const canAskOlder = relay !== null && relay.client !== null && older !== null;
  return {
    drawn,
    opened: opening !== null || read.previous !== null,
    replaying: read.unreplayed !== null,
    complete: opening !== null && older === null && read.unreplayed === null,
    before: older?.before ?? null,
    loadingOlder: canAskOlder && olderOut,
    // A hidden tab asks for nothing more. What it has out still comes in, and
    // is not asked for again when it does not.
    loadOlder: visible && canAskOlder && !olderOut ? askOlder : null,
  };
}
