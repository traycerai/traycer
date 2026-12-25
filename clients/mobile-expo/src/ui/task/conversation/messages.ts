import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  isConversationMessage,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import {
  CommGraphCloudSubscriptionManager,
  normalizeCloudEvent,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { COMM_GRAPH_DATA_COMMIT_WINDOW_MS } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
  type CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import { createPlane, type Readable } from "../../../live/directory/plane";
import { call, type Remote } from "../../../live/directory/rpc";

const METHOD = "host.communicationGraph.readPairPage";
const PAGE_ROWS = 50;
const PAGE_BYTES = 256 * 1024;
/** The page read's own bound on a side. */
const MAX_SIDE_CHATS = 32;

type Cursor = HostCommunicationGraphCloudFeedCursor;
type CloudEvent = HostCommunicationGraphCloudFeedEvent;

const ENDED: ReadonlySet<CommGraphHostStatus> = new Set([
  "unreachable",
  "failed",
  "unsupported",
]);

export interface PairMessages {
  /** `complete` once an empty list means that nothing was said. */
  readonly history: "loading" | "complete" | "unavailable";
  /** Oldest first. */
  readonly events: readonly CommGraphEvent[];
  readonly older: "none" | "available" | "loading";
}

export interface PairReader extends Readable<PairMessages> {
  loadOlder(): void;
  /** Messages another source holds. One already here is not taken twice. */
  add(events: readonly CloudEvent[]): void;
}

const LOADING: PairMessages = { history: "loading", events: [], older: "none" };

function after(candidate: Cursor, current: Cursor | null): boolean {
  return (
    current === null ||
    candidate.ingestVersion > current.ingestVersion ||
    (candidate.ingestVersion === current.ingestVersion &&
      candidate.eventId > current.eventId)
  );
}

function byKey(
  events: readonly CommGraphEvent[],
  sides: AgentConversationSides,
): Map<string, CommGraphEvent> {
  return new Map(
    events
      .filter((event) => isConversationMessage(sides, event))
      .map((event) => [event.eventId ?? `${event.hostId}:${event.id}`, event]),
  );
}

/**
 * The messages two sides of a task sent each other: the newest page at once,
 * older ones on request, new ones live while someone reads. When the computer
 * cannot page one conversation, it reads the whole task's log instead and
 * stays with that.
 */
export function pairMessages(
  remote: Remote,
  taskId: string,
  sides: AgentConversationSides,
): PairReader {
  const pair = { a: [...sides.a], b: [...sides.b] };
  let main: ReadonlyMap<string, CommGraphEvent> = new Map();
  let added: ReadonlyMap<string, CommGraphEvent> = new Map();
  let whole = pair.a.length > MAX_SIDE_CHATS || pair.b.length > MAX_SIDE_CHATS;
  let paged = false;
  let before: Cursor | null = null;
  let resume: Cursor | null = null;
  let reading: AbortController | null = null;
  let feed: (() => void) | null = null;
  let log: CommGraphCloudSubscriptionManager | null = null;

  const opener = createCommGraphCloudSubscriptionOpener(() => ({
    wsStreamClient: remote.streamClient,
    close: () => undefined,
  }));

  const plane = createPlane<PairMessages>(LOADING, () => {
    if (whole) followLog();
    else if (paged) followPair();
    else readPage(null);
    return () => {
      reading?.abort();
      reading = null;
      feed?.();
      feed = null;
      const last = plane.get();
      if (last.older === "loading") plane.set({ ...last, older: "available" });
    };
  });

  /** Publishes, sorting the messages again only when one came or went. */
  function show(
    next: Partial<Pick<PairMessages, "history" | "older">>,
    changed: boolean,
  ): void {
    const last = plane.get();
    const history = next.history ?? last.history;
    const older = next.older ?? last.older;
    if (!changed && history === last.history && older === last.older) return;
    plane.set({
      history,
      older,
      events: changed
        ? [...new Map([...added, ...main]).values()].sort(
            compareCommGraphEvents,
          )
        : last.events,
    });
  }

  /** Adds what `main` does not hold, and says whether there was any. */
  function take(events: readonly CloudEvent[]): boolean {
    const fresh = byKey(events.map(normalizeCloudEvent), sides);
    for (const key of main.keys()) fresh.delete(key);
    if (fresh.size === 0) return false;
    main = new Map([...main, ...fresh]);
    return true;
  }

  function readPage(from: Cursor | null): void {
    const mine = new AbortController();
    reading = mine;
    void call(
      remote,
      METHOD,
      {
        epicId: taskId,
        sides: pair,
        before: from,
        maxRows: PAGE_ROWS,
        maxBytes: PAGE_BYTES,
      },
      mine.signal,
    ).then(
      (page) => {
        if (reading !== mine) return;
        reading = null;
        if (page.result !== "page") {
          readWhole();
          return;
        }
        before = page.before;
        show(
          { history: "complete", older: before ? "available" : "none" },
          take(page.events),
        );
        if (paged) return;
        paged = true;
        resume = page.resumeCursor;
        followPair();
      },
      () => {
        if (reading !== mine) return;
        reading = null;
        readWhole();
      },
    );
  }

  function followPair(): void {
    let open = true;
    // Whatever ends this feed, the whole log knows how to ride out.
    const end = () => {
      if (!open) return;
      open = false;
      readWhole();
    };
    const received = (events: readonly CloudEvent[]) => {
      for (const { ingestVersion, eventId } of events)
        if (after({ ingestVersion, eventId }, resume))
          resume = { ingestVersion, eventId };
      show({}, take(events));
    };
    try {
      const handle = opener({
        hostId: remote.hostId,
        epicId: taskId,
        readSinceCursor: () => resume,
        handlers: {
          onAvailability: () => undefined,
          onSnapshot: (events, _head, frontier) => {
            // A frontier says that messages already drawn were deleted.
            if (frontier !== null) end();
            else if (open) received(events);
          },
          onEvent: (event) => {
            if (open) received([event]);
          },
          onCaughtUp: (cursor) => {
            if (cursor !== null && after(cursor, resume)) resume = cursor;
          },
          onStatus: (status) => {
            if (ENDED.has(status)) end();
          },
        },
      });
      const close = () => {
        open = false;
        handle.close();
      };
      // It can end before the call that opened it returns.
      if (open) feed = close;
      else close();
    } catch {
      end();
    }
  }

  function readWhole(): void {
    whole = true;
    reading?.abort();
    reading = null;
    feed?.();
    feed = null;
    followLog();
  }

  function followLog(): void {
    const manager = (log ??= new CommGraphCloudSubscriptionManager(
      taskId,
      opener,
      () => undefined,
      COMM_GRAPH_DATA_COMMIT_WINDOW_MS,
    ));
    const read = () => {
      const status = manager.getPublishedRelayStatus();
      const caughtUp = manager.isInitialHistoryCaughtUp();
      const found = byKey(manager.getSnapshot().events, sides);
      // Pages already drawn stay until the log holds everything they did.
      const next = caughtUp ? found : new Map([...main, ...found]);
      const changed =
        next.size !== main.size || [...next.keys()].some((k) => !main.has(k));
      if (changed) main = next;
      const away = status === "reconnecting" || ENDED.has(status);
      show(
        {
          history: away ? "unavailable" : caughtUp ? "complete" : "loading",
          older: "none",
        },
        changed,
      );
    };
    const stop = manager.subscribe(read);
    manager.setRelayHostIds([remote.hostId]);
    manager.attach();
    read();
    feed = () => {
      stop();
      manager.detach();
    };
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    loadOlder() {
      if (plane.get().older !== "available" || reading !== null) return;
      show({ older: "loading" }, false);
      readPage(before);
    },
    add(events) {
      const fresh = byKey(events.map(normalizeCloudEvent), sides);
      if ([...fresh.keys()].every((key) => added.has(key))) return;
      added = new Map([...added, ...fresh]);
      show({}, true);
    },
  };
}
