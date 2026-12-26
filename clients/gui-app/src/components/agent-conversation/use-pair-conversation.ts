import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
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
  cursorAfter,
  leastFarBack,
  oldestCursor,
  shownPairEvents,
  type PairCursor,
  type PairPageOf,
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

const METHOD = "host.communicationGraph.readPairPage";
/** One page: what a conversation shows at once, and what scrolling adds. */
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;

export interface PairConversation {
  /** Every message shown so far, each once, in display order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The live feed has yet to bring messages the newest pages told of. */
  readonly replaying: boolean;
  /** No message is left to read or held back: with no events, there are none. */
  readonly complete: boolean;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; `null` while none can be asked for. */
  readonly loadOlder: (() => void) | null;
}

/** What a read or a live feed tells the tab, whose state they are kept in. */
export interface PairReaders {
  readonly onStep: (step: PairStep) => void;
  /** The cloud or a host does not serve this read. */
  readonly onUnserved: () => void;
  /** The cloud has refused this person the task's messages. */
  readonly onDenied: () => void;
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
 * Reads the pages of `asked` in the relay's turn. With nothing asked, or no
 * relay, nothing is read. A read that fails ends the turn, and the next host is
 * asked.
 */
function usePages(args: {
  readonly epicId: string;
  readonly turn: CommGraphRelayTurn | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly asked: ReadonlyArray<PairRead> | null;
  /** `asked` is the newest pages: where the live feed goes on from. */
  readonly isNewest: boolean;
  readonly cursorRef: RefObject<PairCursor | null>;
  readonly readers: PairReaders;
}): void {
  const { epicId, turn, client, asked, isNewest, cursorRef, readers } = args;
  useEffect(() => {
    if (client === null || turn === null || asked === null) return;
    const batch = new AbortController();
    let over = false;
    void readPages({ client, epicId, asked, batch }).then((answer) => {
      if (over) return;
      switch (answer.kind) {
        case "denied":
          readers.onDenied();
          return;
        case "unserved":
          readers.onUnserved();
          return;
        case "failed":
          turn.report("unreachable");
          return;
        case "pages": {
          const { pages } = answer;
          if (!isNewest) {
            readers.onStep({ type: "older", asked: asked[0], page: pages[0] });
            return;
          }
          cursorRef.current = oldestCursor(
            pages.map((page) => page.resumeCursor),
          );
          readers.onStep({ type: "newest", from: turn.hostId, pages });
        }
      }
    });
    return () => {
      over = true;
      batch.abort();
    };
  }, [asked, client, cursorRef, epicId, isNewest, readers, turn]);
}

/**
 * Follows the task's cloud feed in the relay's turn from `cursorRef` on, moving
 * the cursor with each row and `caughtUp` it applies. With no turn it is closed.
 */
function useLiveTail(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly turn: CommGraphRelayTurn | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly cursorRef: RefObject<PairCursor | null>;
  readonly readers: PairReaders;
}): void {
  const { epicId, sides, turn, opener, cursorRef, readers } = args;
  useEffect(() => {
    if (turn === null) return;
    const { onDenied, onStep } = readers;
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
      if (matching.length > 0) onStep({ type: "rows", events: matching });
    };
    let handle: CommGraphCloudSubscriptionHandle | null = null;
    try {
      handle = opener({
        hostId: turn.hostId,
        epicId,
        readSinceCursor: () => cursorRef.current,
        handlers: {
          onAvailability: () => {},
          onSnapshot: (events, _headVersion, frontier) => {
            if (frontier !== null) onStep({ type: "deleted", below: frontier });
            add(events);
          },
          onEvent: (event) => {
            add([event]);
          },
          onCaughtUp: (cursor, headVersion) => {
            if (cursor !== null) moveTo(cursor);
            onStep({ type: "caughtUp", version: headVersion });
          },
          onStatus: (status) => {
            if (status === "denied") onDenied();
            else turn.report(status);
          },
        },
      });
    } catch {
      turn.report("unreachable");
    }
    return () => {
      handle?.close();
    };
  }, [cursorRef, epicId, opener, readers, sides, turn]);
}

/**
 * The messages `sides` sent each other, read a page at a time from cloud
 * history (`host.communicationGraph.readPairPage`), and followed live through
 * the task's cloud feed opened where the newest page left it, only while
 * `visible`. What it reads goes to the tab's state (`readers`), and comes back
 * as `read`.
 *
 * Both run in one relay's turn. A read or a feed that fails is the relay's to
 * answer for, and the turn ends. Whatever it still had out is dropped, so it
 * can neither add a row nor end the turn after it.
 *
 * A cursor is only good with the host that gave it: a team's computer reads
 * another feed than a person's, in an order of its own. So the next host is
 * asked for the newest pages first, and its feed is opened where they end. What
 * is held stays on screen meanwhile.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly read: PairState;
  /** Whose turn it is to relay, `null` while no host can be asked. */
  readonly turn: CommGraphRelayTurn | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly readers: PairReaders;
}): PairConversation {
  const { epicId, sides, read, turn, client, opener, visible, readers } = args;
  const { events, from, olderAsked, reads, unreplayed } = read;
  const liveCursorRef = useRef<PairCursor | null>(null);
  const older = useMemo(() => leastFarBack(reads), [reads]);
  const newest = useMemo(
    () => reads.map(({ sides: share }) => ({ sides: share, before: null })),
    [reads],
  );
  // What to read next: the newest page of every read from this host, then one
  // older page at a time, each once it is asked for.
  const isNewest = turn !== null && turn.hostId !== from;
  const asked = useMemo((): ReadonlyArray<PairRead> | null => {
    if (isNewest) return newest;
    return olderAsked && older !== null ? [older] : null;
  }, [isNewest, newest, older, olderAsked]);
  usePages({
    epicId,
    turn,
    client,
    asked,
    isNewest,
    cursorRef: liveCursorRef,
    readers,
  });
  // The live tail: only while the tab is shown, resumed where it left off.
  useLiveTail({
    epicId,
    sides,
    turn: visible && !isNewest ? turn : null,
    opener,
    cursorRef: liveCursorRef,
    readers,
  });
  const shown = useMemo(
    () => shownPairEvents({ events, reads, unreplayed }),
    [events, reads, unreplayed],
  );
  const askOlder = useCallback(() => {
    readers.onStep({ type: "askOlder" });
  }, [readers]);
  const canAskOlder = client !== null && turn !== null && older !== null;
  return {
    events: shown,
    replaying: unreplayed !== null,
    complete: from !== null && older === null && unreplayed === null,
    loadingOlder: canAskOlder && olderAsked,
    // A hidden tab asks for nothing more. What it has out still comes in.
    loadOlder: visible && canAskOlder && !olderAsked ? askOlder : null,
  };
}
