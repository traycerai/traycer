import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readCommunicationGraphPairPage } from "@traycer-clients/shared/host-client/communication-graph-reads";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphPairPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  compareBySentTime,
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import {
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type {
  CommGraphEvent,
  CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";

const METHOD = "host.communicationGraph.readPairPage";
/** One page: what a conversation shows at once, and what scrolling adds. */
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;
/** The read's own bound on a side; a larger side reads the whole feed. */
const MAX_SIDE_CHATS = 32;
/** Feed states this read does not ride out: the whole-feed reader does. */
const FEED_ENDED: ReadonlySet<CommGraphHostStatus> = new Set([
  "unreachable",
  "failed",
  "unsupported",
]);

type PairPageOf = Extract<
  HostCommunicationGraphPairPageResponseV10,
  { readonly result: "page" }
>;
/** Where the next older page starts: a stored time, never a place in the feed. */
type PairPosition = NonNullable<PairPageOf["next"]>;
type LiveCursor = HostCommunicationGraphCloudFeedCursor;

/**
 * Where the pair's history stands:
 *
 * - `loading`: the first page has not come back yet.
 * - `ready`: the newest messages are in; older ones load on request.
 * - `fallback`: this read cannot serve the conversation, so the tab reads
 *   the task's whole feed as it always has.
 */
export type PairConversationStatus = "loading" | "ready" | "fallback";

export interface PairConversation {
  readonly status: PairConversationStatus;
  /** Every message read so far, each once, in display order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** There is no further page for this reader. */
  readonly reachedStart: boolean;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; a no-op while one is in flight or none is left. */
  readonly loadOlder: () => void;
}

interface PairState {
  readonly status: PairConversationStatus;
  /** The one store: each message once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  readonly before: PairPosition | null;
  readonly reachedStart: boolean;
  readonly loadingOlder: boolean;
}

const INITIAL: PairState = {
  status: "loading",
  events: new Map(),
  before: null,
  reachedStart: false,
  loadingOlder: false,
};

/**
 * `events` with `added` in, keeping every stored row object as it was, so a
 * row drawn from it is built once however many pages and live rows arrive.
 */
function withEvents(
  events: ReadonlyMap<string, CommGraphEvent>,
  added: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): ReadonlyMap<string, CommGraphEvent> {
  const fresh = added.filter((event) => !events.has(event.eventId));
  if (fresh.length === 0) return events;
  const next = new Map(events);
  for (const event of fresh)
    next.set(event.eventId, normalizeCloudEvent(event));
  return next;
}

function cursorAfter(
  candidate: LiveCursor,
  current: LiveCursor | null,
): boolean {
  return (
    current === null ||
    candidate.ingestVersion > current.ingestVersion ||
    (candidate.ingestVersion === current.ingestVersion &&
      candidate.eventId > current.eventId)
  );
}

/**
 * The messages `sides` sent each other, read a page at a time from cloud
 * history (`host.communicationGraph.readPairPage`) through `relayHostId`, and
 * followed live through the task's cloud feed opened where the first page
 * left it, only while `visible`.
 *
 * It reads through one relay for its life: `relayHostId` is that relay, or
 * null while it cannot be asked. Another relay can serve another feed, with
 * places of its own, so a view that changes relay mounts this anew.
 *
 * It serves the conversation's ordinary course only: pages, live rows and
 * `caughtUp`. Everything else sends the tab, for its life, to the whole-feed
 * reader, which already rides it out: a page the cloud cannot serve or that
 * fails, a feed that ends (unreachable, failed, unsupported) or cannot be
 * opened, a feed that publishes a deletion frontier, and a side larger than
 * the read takes.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relayHostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
}): PairConversation {
  const { epicId, sides, relayHostId, client, opener, visible } = args;
  const [state, setState] = useState<PairState>(INITIAL);
  const liveCursorRef = useRef<LiveCursor | null>(null);
  const sideArrays = useMemo(
    () => ({ a: [...sides.a], b: [...sides.b] }),
    [sides],
  );
  const tooLarge =
    sideArrays.a.length > MAX_SIDE_CHATS ||
    sideArrays.b.length > MAX_SIDE_CHATS;

  const fallBack = useCallback(() => {
    setState((current) =>
      current.status === "fallback"
        ? current
        : { ...current, status: "fallback" },
    );
  }, []);

  /**
   * One page, `fallback` when the read cannot serve this conversation (the
   * cloud answered `unavailable`, the peer predates the method and refused
   * before sending, or the read failed), or `null` once aborted.
   */
  const readPage = useCallback(
    async (
      readClient: HostClient<HostRpcRegistry>,
      before: PairPosition | null,
      signal: AbortSignal,
    ): Promise<PairPageOf | "fallback" | null> => {
      try {
        const page = await readCommunicationGraphPairPage(
          readClient,
          METHOD,
          {
            epicId,
            sides: sideArrays,
            before,
            maxRows: PAGE_ROWS,
            maxBytes: PAGE_BYTES,
          },
          { responseTimeoutMs: null, signal },
        );
        return page.result === "page" ? page : "fallback";
      } catch {
        return signal.aborted ? null : "fallback";
      }
    },
    [epicId, sideArrays],
  );

  // The first page, once a relay can be asked.
  useEffect(() => {
    // A side too large for the read is already `fallback` (derived below).
    if (tooLarge || client === null || relayHostId === null) return;
    if (state.status !== "loading") return;
    const controller = new AbortController();
    void readPage(client, null, controller.signal).then((page) => {
      if (page === null || controller.signal.aborted) return;
      if (page === "fallback") {
        fallBack();
        return;
      }
      liveCursorRef.current = page.resumeCursor;
      setState((current) =>
        current.status !== "loading"
          ? current
          : {
              status: "ready",
              events: withEvents(current.events, page.events),
              before: page.next,
              reachedStart: page.next === null,
              loadingOlder: false,
            },
      );
    });
    return () => {
      controller.abort();
    };
  }, [client, fallBack, readPage, relayHostId, state.status, tooLarge]);

  // Older pages, one at a time, never moving the live cursor.
  const olderRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      olderRef.current?.abort();
    },
    [],
  );
  const loadOlder = useCallback(() => {
    if (
      // Without a relay nothing is asked, and nothing is held: a later call,
      // once the relay is back, asks then.
      client === null ||
      relayHostId === null ||
      state.status !== "ready" ||
      state.reachedStart ||
      state.before === null ||
      // A ref, not `state.loadingOlder`: two calls in one frame both see the
      // state before either set it, and must still send one request.
      olderRef.current !== null
    ) {
      return;
    }
    const before = state.before;
    const controller = new AbortController();
    olderRef.current = controller;
    setState((current) => ({ ...current, loadingOlder: true }));
    void readPage(client, before, controller.signal).then((page) => {
      if (page === null || controller.signal.aborted) return;
      olderRef.current = null;
      if (page === "fallback") {
        fallBack();
        return;
      }
      setState((current) =>
        current.status !== "ready"
          ? current
          : {
              ...current,
              events: withEvents(current.events, page.events),
              before: page.next,
              reachedStart: page.next === null,
              loadingOlder: false,
            },
      );
    });
  }, [client, fallBack, readPage, relayHostId, state]);

  // The live tail: only while the tab is shown, resumed where it left off.
  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready || !visible || relayHostId === null) return;
    let closed = false;
    const add = (
      events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    ): void => {
      for (const event of events) {
        const key = {
          ingestVersion: event.ingestVersion,
          eventId: event.eventId,
        };
        if (cursorAfter(key, liveCursorRef.current)) {
          liveCursorRef.current = key;
        }
      }
      const matching = events.filter((event) =>
        isConversationMessage(sides, event),
      );
      if (matching.length === 0) return;
      setState((current) =>
        current.status !== "ready"
          ? current
          : { ...current, events: withEvents(current.events, matching) },
      );
    };
    let handle: CommGraphCloudSubscriptionHandle | null = null;
    try {
      handle = opener({
        hostId: relayHostId,
        epicId,
        readSinceCursor: () => liveCursorRef.current,
        handlers: {
          onAvailability: () => {},
          onSnapshot: (events, _headVersion, frontier) => {
            // A deletion frontier makes rows already drawn obsolete; the
            // whole-feed reader prunes them, this read does not.
            if (frontier !== null) {
              fallBack();
              return;
            }
            add(events);
          },
          onEvent: (event) => {
            add([event]);
          },
          onCaughtUp: (cursor) => {
            if (cursor !== null && cursorAfter(cursor, liveCursorRef.current)) {
              liveCursorRef.current = cursor;
            }
          },
          onStatus: (status) => {
            if (FEED_ENDED.has(status)) fallBack();
          },
        },
      });
    } catch {
      // A feed that cannot be opened at all: hand over after this effect, so
      // no state is set while it runs.
      void Promise.resolve().then(() => {
        if (!closed) fallBack();
      });
    }
    return () => {
      closed = true;
      handle?.close();
    };
  }, [epicId, fallBack, opener, ready, relayHostId, sides, visible]);

  const events = useMemo(
    () => [...state.events.values()].sort(compareBySentTime),
    [state.events],
  );
  return {
    status: tooLarge ? "fallback" : state.status,
    events,
    reachedStart: state.reachedStart,
    loadingOlder: state.loadingOlder,
    loadOlder,
  };
}
