import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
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
import {
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionHandle,
  type CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
  type CommGraphHostStatus,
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
const FEED_ENDED: ReadonlySet<CommGraphHostStatus> = new Set([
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
 *   the task's whole feed. The two sides have more chats than `MAX_READS`
 *   covers, the cloud answered `unavailable`, or the host predates the method.
 */
export type PairConversationStatus = "loading" | "ready" | "fallback";

export interface PairConversation {
  readonly status: PairConversationStatus;
  /** Every message read so far, each once, in display order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The pair's first message is in. */
  readonly reachedStart: boolean;
  readonly loadingOlder: boolean;
  /** Asks for the next older page; a no-op while one is in flight or none is left. */
  readonly loadOlder: () => void;
}

/** One paged read, of the whole conversation or a share of its chats. */
interface PairRead {
  readonly sides: { readonly a: string[]; readonly b: string[] };
  /** Where its next older page ends, `null` once its first message is in. */
  readonly before: PairCursor | null;
}

interface PairState {
  /** The one store: each message once, by event id, normalized on arrival. */
  readonly events: ReadonlyMap<string, CommGraphEvent>;
  /** `null` until the newest page of every read is in. */
  readonly reads: ReadonlyArray<PairRead> | null;
  readonly loadingOlder: boolean;
  readonly fallback: boolean;
}

const INITIAL: PairState = {
  events: new Map(),
  reads: null,
  loadingOlder: false,
  fallback: false,
};

function chunked<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * The fewest reads that cover every combination of the two sides, or `null`
 * when that is more than `MAX_READS`. Two bots with a few threads each already
 * name more than one read takes.
 */
function pairReads(
  sides: AgentConversationSides,
): ReadonlyArray<PairRead> | null {
  const a = [...sides.a];
  const b = [...sides.b];
  let fewest: ReadonlyArray<PairRead> | null = null;
  let most = MAX_READS;
  const largestShare = Math.min(a.length, MAX_COMBINATIONS_PER_READ);
  for (let share = 1; share <= largestShare; share += 1) {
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
 * The read that has come back the least far, which holds the conversation
 * there: another read's older messages would leave a gap where its own are
 * missing. `null` once every read has reached its first message.
 */
function leastFarBack(
  reads: ReadonlyArray<PairRead>,
): { readonly index: number; readonly before: PairCursor } | null {
  let least: { readonly index: number; readonly before: PairCursor } | null =
    null;
  for (const [index, { before }] of reads.entries()) {
    if (before === null) continue;
    if (least === null || cursorAfter(before, least.before)) {
      least = { index, before };
    }
  }
  return least;
}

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

/** `events` without those the cloud has deleted: all below its frontier. */
function withoutDeleted(
  events: ReadonlyMap<string, CommGraphEvent>,
  frontier: number,
): ReadonlyMap<string, CommGraphEvent> {
  const kept = [...events].filter(
    ([, event]) => (event.ingestVersion ?? 0) >= frontier,
  );
  return kept.length === events.size ? events : new Map(kept);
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

/**
 * The messages `sides` sent each other, read a page at a time from cloud
 * history (`host.communicationGraph.readPairPage`) through `relayHostId`, and
 * followed live through the task's cloud feed opened where the newest page
 * left it, only while `visible`.
 *
 * A read or a feed that fails is the relay's to answer for: `rejectRelay`
 * hands over to the next host, which goes on from what is held, and with no
 * host left nothing is asked.
 *
 * The live cursor moves with the feed alone: an older page never touches it,
 * and a feed that redials resumes after the last row or `caughtUp` it applied.
 */
export function usePairConversation(args: {
  readonly epicId: string;
  readonly sides: AgentConversationSides;
  readonly relayHostId: string | null;
  readonly rejectRelay: () => void;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
}): PairConversation {
  const { epicId, sides, relayHostId, rejectRelay, client, opener, visible } =
    args;
  const [state, setState] = useState<PairState>(INITIAL);
  const liveCursorRef = useRef<PairCursor | null>(null);
  const { reads } = state;
  const newest = useMemo(() => pairReads(sides), [sides]);
  const fallback = state.fallback || newest === null;
  const fallBack = useCallback(() => {
    setState((current) => ({ ...current, fallback: true }));
  }, []);

  /**
   * One page of each of `asked`, or `fallback` when one of them cannot serve
   * the conversation; throws when one failed or was aborted.
   */
  const readPages = useCallback(
    async (
      readClient: HostClient<HostRpcRegistry>,
      asked: ReadonlyArray<PairRead>,
      signal: AbortSignal,
    ): Promise<ReadonlyArray<PairPageOf> | "fallback"> => {
      try {
        const answers = await Promise.all(
          asked.map(({ before, sides: askedSides }) =>
            readClient.requestWithSignal(
              METHOD,
              {
                epicId,
                sides: askedSides,
                before,
                maxRows: PAGE_ROWS,
                maxBytes: PAGE_BYTES,
              },
              signal,
            ),
          ),
        );
        const pages = answers.filter((answer) => answer.result === "page");
        return pages.length === answers.length ? pages : "fallback";
      } catch (error) {
        if (error instanceof HostRpcError && isUnservedMethodCode(error.code)) {
          return "fallback";
        }
        throw error;
      }
    },
    [epicId],
  );

  // The newest page of every read, once a relay can be asked.
  useEffect(() => {
    if (client === null || relayHostId === null) return;
    if (newest === null || reads !== null || fallback) return;
    const controller = new AbortController();
    void readPages(client, newest, controller.signal).then(
      (pages) => {
        if (controller.signal.aborted) return;
        if (pages === "fallback") {
          fallBack();
          return;
        }
        liveCursorRef.current = oldestCursor(
          pages.map((page) => page.resumeCursor),
        );
        setState((current) => ({
          ...current,
          events: withEvents(
            current.events,
            pages.flatMap((page) => page.events),
          ),
          reads: newest.map((read, index) => ({
            ...read,
            before: pages[index].before,
          })),
        }));
      },
      () => {
        if (controller.signal.aborted) return;
        controller.abort();
        rejectRelay();
      },
    );
    return () => {
      controller.abort();
    };
  }, [
    client,
    fallBack,
    fallback,
    newest,
    readPages,
    reads,
    rejectRelay,
    relayHostId,
  ]);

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
      reads === null ||
      fallback ||
      // A ref, not `state.loadingOlder`: two calls in one frame both see the
      // state before either set it, and must still send one request.
      olderRef.current !== null
    ) {
      return;
    }
    const next = leastFarBack(reads);
    if (next === null) return;
    const controller = new AbortController();
    olderRef.current = controller;
    setState((current) => ({ ...current, loadingOlder: true }));
    void readPages(client, [reads[next.index]], controller.signal).then(
      (pages) => {
        if (controller.signal.aborted) return;
        olderRef.current = null;
        if (pages === "fallback") {
          fallBack();
          return;
        }
        const [page] = pages;
        setState((current) => ({
          ...current,
          events: withEvents(current.events, page.events),
          reads: reads.with(next.index, {
            ...reads[next.index],
            before: page.before,
          }),
          loadingOlder: false,
        }));
      },
      () => {
        if (controller.signal.aborted) return;
        olderRef.current = null;
        setState((current) => ({ ...current, loadingOlder: false }));
        rejectRelay();
      },
    );
  }, [client, fallBack, fallback, readPages, reads, rejectRelay, relayHostId]);

  // The live tail: only while the tab is shown, resumed where it left off.
  const following = reads !== null && !fallback;
  useEffect(() => {
    if (!following || !visible || relayHostId === null) return;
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
      setState((current) => ({
        ...current,
        events: withEvents(current.events, matching),
      }));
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
            if (frontier !== null) {
              setState((current) => ({
                ...current,
                events: withoutDeleted(current.events, frontier),
              }));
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
            if (FEED_ENDED.has(status)) rejectRelay();
          },
        },
      });
    } catch {
      // A feed that cannot be opened at all: hand over after this effect, so
      // no state is set while it runs.
      void Promise.resolve().then(() => {
        if (!closed) rejectRelay();
      });
    }
    return () => {
      closed = true;
      handle?.close();
    };
  }, [epicId, following, opener, rejectRelay, relayHostId, sides, visible]);

  const events = useMemo(() => {
    const held = reads === null ? null : leastFarBack(reads);
    const drawn: CommGraphEvent[] = [];
    for (const [eventId, event] of state.events) {
      const ingestVersion = event.ingestVersion ?? 0;
      if (
        held === null ||
        !cursorAfter(held.before, { ingestVersion, eventId })
      ) {
        drawn.push(event);
      }
    }
    return drawn.sort(compareCommGraphEvents);
  }, [reads, state.events]);
  let status: PairConversationStatus = reads === null ? "loading" : "ready";
  if (fallback) status = "fallback";
  return {
    status,
    events,
    reachedStart: reads !== null && leastFarBack(reads) === null,
    loadingOlder: state.loadingOlder,
    loadOlder,
  };
}
