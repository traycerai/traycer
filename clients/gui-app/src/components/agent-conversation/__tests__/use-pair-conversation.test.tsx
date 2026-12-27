import { QueryClient } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { useLayoutEffect, useMemo, useReducer, type Dispatch } from "react";
import { describe, expect, it, vi, type Mock } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  CommGraphCloudSubscriptionOpener,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphHostStatus } from "@/lib/comm-graph/comm-graph-events";
import {
  conversationSource,
  messagesOf,
  openedConversation,
  type ConversationAction,
  type ConversationSource,
  type PairState,
} from "@/components/agent-conversation/conversation-source";
import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import {
  usePairConversation,
  type ConversationTurn,
  type PairConversation,
  type PairReaders,
} from "@/components/agent-conversation/use-pair-conversation";
import {
  deferred,
  pairCursor,
  pairEvent,
  pairPosition,
  type Deferred,
  type PairPage,
  type PairPosition,
} from "./pair-read-fixtures";

const METHOD = "host.communicationGraph.readPairPage";
const EPIC_ID = "pair-conversation-test";
const SIDES: AgentConversationSides = {
  a: new Set(["bot-a"]),
  b: new Set(["bot-b", "thread-b"]),
};
const INITIAL_CURSOR = pairCursor(9);

type PairRequest = RequestOfMethod<HostRpcRegistry, typeof METHOD>;
type PairResponse = ResponseOfMethod<HostRpcRegistry, typeof METHOD>;
type PairEvent = PairPage["events"][number];

function event(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
): PairEvent {
  return pairEvent({
    id,
    from: senderAgentId,
    to: receiverAgentId,
    messageText: `message ${String(id)}`,
    originRefId: `receipt-${String(id)}`,
  });
}

function page(
  events: PairPage["events"],
  next: PairPosition | null,
  resumeCursor: HostCommunicationGraphCloudFeedCursor | null,
): PairPage {
  return { result: "page", events, next, resumeCursor };
}

type Respond = (request: PairRequest) => PairResponse | Promise<PairResponse>;

function createClient(respond: Respond): PairClient {
  const requests: PairRequest[] = [];
  const reached: Array<Deferred<void>> = [];
  const arrival = (count: number) => (reached[count - 1] ??= deferred<void>());
  let requestId = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `pair-read-${String((requestId += 1))}`,
    handlers: {
      [METHOD]: (request) => {
        requests.push(request);
        arrival(requests.length).resolve();
        return respond(request);
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pair-test",
    }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    spine,
    requests,
    asked: (count) => arrival(count).promise,
  };
}

interface PairClient {
  readonly client: HostClient<HostRpcRegistry>;
  readonly spine: HostClient<HostRpcRegistry>;
  readonly requests: PairRequest[];
  /** Resolves once the `count`th request has reached the host. */
  readonly asked: (count: number) => Promise<void>;
}

interface HeldClient extends PairClient {
  readonly answers: Array<Deferred<PairResponse>>;
}

/** A client whose reads are answered by hand, one deferred per request. */
function createHeldClient(): HeldClient {
  const answers: Array<Deferred<PairResponse>> = [];
  const fake = createClient(() => {
    const answer = deferred<PairResponse>();
    answers.push(answer);
    return answer.promise;
  });
  return { ...fake, answers };
}

/** Waits for the `count`th request, and for all it has answered to apply. */
async function answered(
  fake: { readonly asked: (count: number) => Promise<void> },
  count: number,
): Promise<void> {
  await act(() => fake.asked(count));
}

async function answer(
  held: Deferred<PairResponse>,
  response: PairResponse,
): Promise<void> {
  await act(async () => {
    held.resolve(response);
    await held.promise;
  });
}

async function refuse(
  held: Deferred<PairResponse>,
  error: Error,
): Promise<void> {
  await act(async () => {
    held.reject(error);
    await expect(held.promise).rejects.toBe(error);
  });
}

interface RecordedOpener {
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly calls: CommGraphCloudSubscriptionRequest[];
  readonly close: () => void;
}

function createOpener(): RecordedOpener {
  const calls: CommGraphCloudSubscriptionRequest[] = [];
  const close = vi.fn();
  return {
    calls,
    close,
    opener: (request) => {
      calls.push(request);
      return { close };
    },
  };
}

function feed(
  tail: { readonly calls: CommGraphCloudSubscriptionRequest[] },
  index: number,
): CommGraphCloudSubscriptionRequest {
  const request = tail.calls.at(index);
  if (request === undefined) throw new Error("the feed was not opened");
  return request;
}

/** What the first opened feed says of itself. */
function report(tail: RecordedOpener, status: "live" | "reconnecting"): void {
  act(() => feed(tail, 0).handlers.onStatus(status));
}

/** One host's turn. The same object for as long as the turn lasts. */
interface Turn extends ConversationTurn {
  readonly report: Mock<(status: CommGraphHostStatus) => void>;
  /** What the relay does in the call that gives the turn up. */
  readonly end: () => void;
}

function turn(hostId: string): Turn {
  const over = new AbortController();
  return {
    hostId,
    ended: over.signal,
    isCurrent: () => !over.signal.aborted,
    report: vi.fn<(status: CommGraphHostStatus) => void>(),
    end: () => {
      over.abort();
    },
  };
}

/** The feed of the person's own computers. */
const PERSON = "person";
/** The feed of one team's computers. */
const TEAM = "team:launch";

interface Relayed {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly turn: Turn | null;
  /** The feed the turn's host reads. */
  readonly feed: string;
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly visible: boolean;
  readonly sides: AgentConversationSides;
}

/** What the tab has to draw: the pair read's own, or what is left of it. */
interface Shown extends PairConversation {
  readonly status: "loading" | "ready" | "feed" | "denied";
}

interface ShownRef {
  current: Shown;
}

const SIDES_KEY = "sides";
const NOTHING_SHOWN: Shown = {
  status: "loading",
  events: [],
  replaying: false,
  complete: false,
  loadingOlder: false,
  loadOlder: null,
};

function PairBody(props: {
  readonly current: Relayed;
  readonly read: PairState;
  readonly dispatch: Dispatch<ConversationAction>;
  readonly shownRef: ShownRef;
}): null {
  const { current, read, dispatch, shownRef } = props;
  const readers = useMemo(
    (): PairReaders => ({
      onStep: (step) => {
        dispatch({ type: "read", key: SIDES_KEY, step });
      },
      onUnserved: () => {
        dispatch({ type: "leave", key: SIDES_KEY });
      },
      onDenied: () => {
        dispatch({ type: "denied" });
      },
    }),
    [dispatch],
  );
  const { client, turn: held, feed: heldFeed, ...rest } = current;
  // The same object while nothing in it is another, as the tile keeps it.
  const relay = useMemo(
    () => (held === null ? null : { turn: held, feed: heldFeed, client }),
    [client, held, heldFeed],
  );
  const pair = usePairConversation({
    epicId: EPIC_ID,
    ...rest,
    relay,
    read,
    readers,
  });
  useLayoutEffect(() => {
    shownRef.current = {
      ...pair,
      status: read.feeds.size === 0 ? "loading" : "ready",
    };
  });
  return null;
}

function LeftPair(props: {
  readonly source: Exclude<ConversationSource, { readonly kind: "pair" }>;
  readonly shownRef: ShownRef;
}): null {
  const { source, shownRef } = props;
  useLayoutEffect(() => {
    shownRef.current = {
      ...NOTHING_SHOWN,
      status: source.kind,
      events: source.kind === "feed" ? messagesOf(source.held) : [],
    };
  });
  return null;
}

/** The tab's state over the pair read, which is mounted only while it serves. */
function Tab(props: {
  readonly current: Relayed;
  readonly shownRef: ShownRef;
}) {
  const { current, shownRef } = props;
  const [source, dispatch] = useReducer(conversationSource, null, () =>
    openedConversation(current.sides, SIDES_KEY, new Map()),
  );
  return source.kind === "pair" ? (
    <PairBody
      current={current}
      read={source.read}
      dispatch={dispatch}
      shownRef={shownRef}
    />
  ) : (
    <LeftPair source={source} shownRef={shownRef} />
  );
}

/** A pair read in the turn of `props.turn`, which a rerender can move on. */
function renderPair(props: Relayed) {
  const result: ShownRef = { current: NOTHING_SHOWN };
  const view = render(<Tab current={props} shownRef={result} />);
  let held = props.turn;
  return {
    result,
    rerender: (next: Relayed) => {
      // The relay ends a turn before React draws the one after it.
      const left = held;
      held = next.turn;
      if (left !== null && left !== next.turn) act(left.end);
      view.rerender(<Tab current={next} shownRef={result} />);
    },
  };
}

function relayed(
  client: HostClient<HostRpcRegistry>,
  opener: CommGraphCloudSubscriptionOpener,
  relay: Turn,
): Relayed {
  return {
    client,
    opener,
    turn: relay,
    feed: PERSON,
    visible: true,
    sides: SIDES,
  };
}

function noFeed(): { readonly close: () => void } {
  return { close: () => undefined };
}

function loadOlder(result: { readonly current: Shown }): void {
  const load = result.current.loadOlder;
  if (load === null) throw new Error("no older page can be asked for");
  act(load);
}

const UNAVAILABLE: PairResponse = {
  result: "unavailable",
  reason: "too-many-pairs",
};

/** What a host that predates the read answers. */
function unserved(): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "method not served",
    requestId: "pair-read-unserved",
    method: METHOD,
    fatalDetails: null,
  });
}

function forbidden(hostRefused: boolean): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "not allowed",
    requestId: "pair-read-forbidden",
    method: METHOD,
    fatalDetails: hostRefused
      ? {
          code: "FORBIDDEN",
          reason: "not allowed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        }
      : null,
  });
}

function chats(prefix: string, count: number): ReadonlySet<string> {
  return new Set(
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index)}`),
  );
}

/** Every chat-to-chat combination the two sides name, sorted. */
function combinations(a: Iterable<string>, b: Iterable<string>): string[] {
  const other = [...b];
  return [...a]
    .flatMap((from) => other.map((to) => `${from}|${to}`))
    .sort((left, right) => left.localeCompare(right));
}

/** One chat more than a read takes on a side, so two reads. */
const WIDE_SIDES: AgentConversationSides = {
  a: chats("bot", 33),
  b: new Set(["bot-b"]),
};
/** Whether a read is the one that does not take the last chat of the wide side. */
function isFirstRead(request: PairRequest): boolean {
  return !request.sides.a.includes("bot-32");
}
/** A message of the wide side's first read, and one of its second. */
function wide(id: number): PairEvent {
  return event(id, "bot-0", "bot-b");
}
function narrow(id: number): PairEvent {
  return event(id, "bot-32", "bot-b");
}
/** `row` as the cloud holds it when its whole batch took one ingest version. */
function inBatch(row: PairEvent): PairEvent {
  return { ...row, ingestVersion: 50 };
}
function batchCursor(id: number): HostCommunicationGraphCloudFeedCursor {
  return { ingestVersion: 50, eventId: pairCursor(id).eventId };
}

/** `row` sent in the same millisecond as every other one made so. */
function atOnce(row: PairEvent): PairEvent {
  return { ...row, capturedAt: 50_000 };
}
function momentPosition(id: number): PairPosition {
  return { capturedAt: 50_000, eventId: pairCursor(id).eventId };
}
/** `row` as a computer that was offline since uploads it: arriving as `id`. */
function uploadedAs(id: number, row: PairEvent): PairEvent {
  return { ...row, ingestVersion: id };
}

function rowIds(events: ReadonlyArray<{ readonly id: number }>): number[] {
  return events.map((row) => row.id);
}

interface ReturnedPair {
  readonly result: { readonly current: Shown };
  readonly rerender: (next: Relayed) => void;
}

interface Heads {
  readonly pair: ReturnedPair;
  readonly result: { readonly current: Shown };
  readonly tail: RecordedOpener;
  readonly props: Relayed;
  readonly relay: Turn;
}

/** Two reads whose newest pages are `first` and `second`, their feed open. */
async function renderHeads(
  first: PairResponse,
  second: PairResponse,
): Promise<Heads> {
  const fake = createClient((request) =>
    isFirstRead(request) ? first : second,
  );
  const tail = createOpener();
  const relay = turn("host-a");
  const props = {
    ...relayed(fake.client, tail.opener, relay),
    sides: WIDE_SIDES,
  };
  const pair = renderPair(props);
  await answered(fake, 2);
  return { pair, result: pair.result, tail, props, relay };
}

/** The newest page's rows, one row older than it still to read. */
const NEWEST = page(
  [event(9, "bot-a", "bot-b")],
  pairPosition(8),
  INITIAL_CURSOR,
);

describe("usePairConversation", () => {
  it("shows the first page and becomes ready", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const fake = createClient(() => page([newest], null, INITIAL_CURSOR));
    const { result } = renderPair(relayed(fake.client, noFeed, turn("host-a")));
    await answered(fake, 1);

    expect(result.current.status).toBe("ready");
    expect(result.current.events).toEqual([normalizeCloudEvent(newest)]);
    expect(result.current.complete).toBe(true);
    expect(result.current.loadOlder).toBeNull();
    expect(fake.requests).toEqual([
      {
        epicId: EPIC_ID,
        sides: { a: ["bot-a"], b: ["bot-b", "thread-b"] },
        before: null,
        maxRows: 50,
        maxBytes: 262144,
      },
    ]);
  });

  it("is not complete while the first page is still out", async () => {
    const fake = createHeldClient();
    const { result } = renderPair(relayed(fake.client, noFeed, turn("host-a")));
    await answered(fake, 1);

    expect(result.current.complete).toBe(false);
  });

  it("offers no older page while the tab is hidden", async () => {
    const fake = createClient(() => NEWEST);
    const props = relayed(fake.client, noFeed, turn("host-a"));
    const { result, rerender } = renderPair({ ...props, visible: false });
    await answered(fake, 1);
    expect(result.current.status).toBe("ready");
    expect(result.current.loadOlder).toBeNull();

    rerender(props);

    expect(result.current.loadOlder).not.toBeNull();
  });

  it("fails the turn, staying on the pair read, on an error that is no host's answer", async () => {
    const fake = createHeldClient();
    const failure = deferred<PairResponse>();
    vi.spyOn(fake.spine, "requestForWithOptions").mockReturnValue(
      failure.promise,
    );
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, noFeed, relay));

    await refuse(failure, new Error("not a host error"));

    expect(relay.report.mock.calls).toEqual([["unreachable"]]);
    expect(result.current.status).toBe("loading");
  });

  it("does not move the live cursor back for an older feed row", async () => {
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    renderPair(relayed(fake.client, tail.opener, turn("host-a")));
    await answered(fake, 1);

    act(() => feed(tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")));
    act(() => feed(tail, 0).handlers.onEvent(event(10, "bot-a", "bot-b")));

    expect(feed(tail, 0).readSinceCursor()).toEqual(pairCursor(11));
  });

  it("appends the older page to the start without moving the live cursor", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const older = event(4, "thread-b", "bot-a");
    const fake = createHeldClient();
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);
    await answer(
      fake.answers[0],
      page([newest], pairPosition(4), INITIAL_CURSOR),
    );
    expect(result.current.complete).toBe(false);

    loadOlder(result);
    expect(result.current.loadingOlder).toBe(true);
    expect(result.current.loadOlder).toBeNull();
    await answered(fake, 2);
    // Every page has one: a later page's is past the first one's.
    await answer(fake.answers[1], page([older], null, pairCursor(20)));

    expect(result.current.events).toEqual([
      normalizeCloudEvent(older),
      normalizeCloudEvent(newest),
    ]);
    expect(result.current.complete).toBe(true);
    expect(result.current.loadingOlder).toBe(false);
    expect(result.current.loadOlder).toBeNull();
    expect(feed(tail, 0).readSinceCursor()).toEqual(INITIAL_CURSOR);
  });

  it("opens the tail only while visible and resumes after applied rows and caught-up cursors", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const live = event(11, "bot-b", "bot-a");
    const caughtUp = pairCursor(12);
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const props = {
      ...relayed(fake.client, tail.opener, turn("host-a")),
      visible: false,
    };
    const { result, rerender } = renderPair(props);
    await answered(fake, 1);
    expect(result.current.status).toBe("ready");
    expect(tail.calls).toHaveLength(0);

    rerender({ ...props, visible: true });
    expect(feed(tail, 0).readSinceCursor()).toEqual(INITIAL_CURSOR);
    act(() => feed(tail, 0).handlers.onEvent(live));
    expect(result.current.events).toContainEqual(normalizeCloudEvent(live));

    rerender(props);
    expect(tail.close).toHaveBeenCalledTimes(1);
    rerender({ ...props, visible: true });
    expect(feed(tail, 1).readSinceCursor()).toEqual(pairCursor(11));
    act(() => feed(tail, 1).handlers.onCaughtUp(caughtUp, 12));
    rerender(props);
    rerender({ ...props, visible: true });
    expect(feed(tail, 2).readSinceCursor()).toEqual(caughtUp);
  });

  it("deduplicates an event delivered by both the page and the feed", async () => {
    const shared = event(8, "bot-a", "bot-b");
    const fake = createClient(() => page([shared], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);

    const held = result.current.events[0];

    act(() => feed(tail, 0).handlers.onEvent(shared));
    expect(result.current.events).toEqual([normalizeCloudEvent(shared)]);
    expect(result.current.events[0]).toBe(held);
  });

  it("drops feed rows that do not cross the sides, moving past them", async () => {
    const matching = event(10, "thread-b", "bot-a");
    const sameSide = event(11, "bot-a", "bot-a");
    const otherChats = event(12, "other", "bot-a");
    const fake = createClient(() => page([], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);

    act(() =>
      feed(tail, 0).handlers.onSnapshot(
        [matching, sameSide, otherChats],
        12,
        null,
      ),
    );
    expect(result.current.events).toEqual([normalizeCloudEvent(matching)]);
    expect(feed(tail, 0).readSinceCursor()).toEqual(pairCursor(12));
  });

  it("stays ready through reconnecting and resumes from the live cursor", async () => {
    const fake = createClient(() =>
      page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR),
    );
    const tail = createOpener();
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, tail.opener, relay));
    await answered(fake, 1);

    act(() => feed(tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")));
    act(() => feed(tail, 0).handlers.onStatus("reconnecting"));
    act(() => feed(tail, 0).handlers.onStatus("live"));

    expect(relay.report.mock.calls).toEqual([["reconnecting"], ["live"]]);
    expect(result.current.status).toBe("ready");
    expect(feed(tail, 0).readSinceCursor()).toEqual(pairCursor(11));
  });

  it("retains existing event objects across matching and unrelated feed appends", async () => {
    const initial = event(9, "bot-a", "bot-b");
    const fake = createClient(() => page([initial], null, INITIAL_CURSOR));
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);
    const original = result.current.events[0];

    act(() => feed(tail, 0).handlers.onEvent(event(10, "bot-b", "bot-a")));
    expect(result.current.events[0]).toBe(original);

    act(() =>
      feed(tail, 0).handlers.onSnapshot(
        [event(12, "other", "bot-a")],
        12,
        null,
      ),
    );
    expect(result.current.events[0]).toBe(original);
  });

  it("asks once for two calls made together", async () => {
    const fake = createHeldClient();
    const sent = vi.spyOn(fake.spine, "requestForWithOptions");
    const { result } = renderPair(relayed(fake.client, noFeed, turn("host-a")));
    await answered(fake, 1);
    await answer(fake.answers[0], NEWEST);
    const load = result.current.loadOlder;
    if (load === null) throw new Error("no older page can be asked for");

    act(() => {
      load();
      load();
    });

    expect(sent).toHaveBeenCalledTimes(2);
  });

  it("asks the next host for a newest page the one before failed", async () => {
    const newest = event(9, "bot-a", "bot-b");
    const broken = createClient(() => Promise.reject(new Error("read failed")));
    const next = createClient(() => page([newest], null, INITIAL_CURSOR));
    const first = turn("host-a");
    const second = turn("host-b");
    const props = relayed(broken.client, noFeed, first);
    const { result, rerender } = renderPair(props);
    await answered(broken, 1);
    expect(first.report.mock.calls).toEqual([["unreachable"]]);
    expect(result.current.status).toBe("loading");

    rerender({ ...props, client: next.client, turn: second });
    await answered(next, 1);

    expect(result.current.status).toBe("ready");
    expect(result.current.events).toEqual([normalizeCloudEvent(newest)]);
    expect(second.report).not.toHaveBeenCalled();
  });

  it.each(["no relay", "no client"] as const)(
    "offers no older page with %s, and asks for none until it is asked again",
    async (missing) => {
      const fake = createHeldClient();
      const sent = vi.spyOn(fake.spine, "requestForWithOptions");
      const props = relayed(fake.client, noFeed, turn("host-a"));
      const without: Relayed =
        missing === "no relay"
          ? { ...props, turn: null }
          : { ...props, client: null };
      const { result, rerender } = renderPair(props);
      await answered(fake, 1);
      await answer(fake.answers[0], NEWEST);

      rerender(without);
      expect(result.current.loadOlder).toBeNull();
      // A relay that went comes back with a turn of its own.
      const back =
        missing === "no relay" ? { ...props, turn: turn("host-a") } : props;
      rerender(back);
      loadOlder(result);
      rerender(without);
      expect(result.current.loadOlder).toBeNull();
      expect(result.current.loadingOlder).toBe(false);
      expect(sent).toHaveBeenCalledTimes(2);

      rerender(
        missing === "no relay" ? { ...props, turn: turn("host-a") } : props,
      );
      expect(sent).toHaveBeenCalledTimes(2);
      expect(result.current.loadingOlder).toBe(false);
      loadOlder(result);

      expect(sent).toHaveBeenCalledTimes(3);
      expect(result.current.loadingOlder).toBe(true);
      expect(sent.mock.calls[2]?.[2]).toMatchObject({
        before: pairPosition(8),
      });
    },
  );

  describe("a turn that is over", () => {
    const LATE: ReadonlyArray<{
      readonly name: string;
      readonly arrive: (held: Deferred<PairResponse>) => Promise<void>;
    }> = [
      {
        name: "rows",
        arrive: (held) =>
          answer(held, page([event(2, "bot-a", "bot-b")], null, null)),
      },
      {
        name: "a rejection",
        arrive: (held) => refuse(held, new Error("read failed")),
      },
      { name: "unavailable", arrive: (held) => answer(held, UNAVAILABLE) },
    ];
    const NEXT_TURNS: ReadonlyArray<{
      readonly of: string;
      readonly hostId: string;
      readonly feed: string;
    }> = [
      { of: "another host of the feed", hostId: "host-b", feed: PERSON },
      { of: "a host of another feed", hostId: "host-b", feed: TEAM },
      { of: "the same host", hostId: "host-a", feed: PERSON },
    ];
    const CASES = LATE.flatMap((late) =>
      NEXT_TURNS.map((next) => ({ ...late, ...next })),
    );

    it.each(CASES)(
      "drops $name for an older page once the turn of $of has begun",
      async ({ arrive, hostId, feed: nextFeed }) => {
        const fake = createHeldClient();
        const sent = vi.spyOn(fake.spine, "requestForWithOptions");
        const first = turn("host-a");
        const second = turn(hostId);
        const props = relayed(fake.client, noFeed, first);
        const { result, rerender } = renderPair(props);
        await answered(fake, 1);
        await answer(fake.answers[0], NEWEST);
        loadOlder(result);
        await answered(fake, 2);

        rerender({ ...props, turn: second, feed: nextFeed });
        expect(sent.mock.calls[1]?.[3].signal?.aborted).toBe(true);
        // Another feed is asked for its newest page before an older one.
        const again = nextFeed === PERSON ? 2 : 3;
        if (again === 3) {
          await answered(fake, 3);
          expect(fake.requests[2]).toEqual(fake.requests[0]);
          await answer(fake.answers[2], NEWEST);
        }
        loadOlder(result);
        await answered(fake, again + 1);
        expect(fake.requests[again]).toEqual(fake.requests[1]);
        await answer(
          fake.answers[again],
          page([event(4, "bot-b", "bot-a")], null, null),
        );
        await arrive(fake.answers[1]);

        expect(rowIds(result.current.events)).toEqual([4, 9]);
        expect(result.current.status).toBe("ready");
        expect(first.report).not.toHaveBeenCalled();
        expect(second.report).not.toHaveBeenCalled();
      },
    );

    it.each(CASES)(
      "drops $name for a newest page once the turn of $of has begun",
      async ({ arrive, hostId }) => {
        const fake = createHeldClient();
        const sent = vi.spyOn(fake.spine, "requestForWithOptions");
        const first = turn("host-a");
        const second = turn(hostId);
        const props = relayed(fake.client, noFeed, first);
        const { result, rerender } = renderPair(props);
        await answered(fake, 1);

        rerender({ ...props, turn: second });
        expect(sent.mock.calls[0]?.[3].signal?.aborted).toBe(true);
        await answered(fake, 2);
        expect(fake.requests[1]).toEqual(fake.requests[0]);
        await answer(fake.answers[1], NEWEST);
        await arrive(fake.answers[0]);

        expect(rowIds(result.current.events)).toEqual([9]);
        expect(result.current.status).toBe("ready");
        expect(first.report).not.toHaveBeenCalled();
        expect(second.report).not.toHaveBeenCalled();
      },
    );
  });

  it.each(["unreachable", "failed", "unsupported"] as const)(
    "tells its turn of a live feed that is %s, keeping the rows",
    async (status) => {
      const fake = createClient(() =>
        page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR),
      );
      const tail = createOpener();
      const first = turn("host-a");
      const { result } = renderPair(relayed(fake.client, tail.opener, first));
      await answered(fake, 1);
      act(() => feed(tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")));

      act(() => feed(tail, 0).handlers.onStatus(status));

      expect(first.report.mock.calls).toEqual([[status]]);
      expect(rowIds(result.current.events)).toEqual([9, 11]);
    },
  );

  it("hands a feed that cannot be opened to the next relay, keeping the rows", async () => {
    const fake = createClient(() =>
      page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR),
    );
    const tail = createOpener();
    const first = turn("host-a");
    const props = relayed(
      fake.client,
      (request) => {
        if (request.hostId === "host-a") throw new Error("relay unavailable");
        return tail.opener(request);
      },
      first,
    );
    const { result, rerender } = renderPair(props);
    await answered(fake, 1);
    expect(first.report.mock.calls).toEqual([["unreachable"]]);
    expect(rowIds(result.current.events)).toEqual([9]);

    rerender({ ...props, turn: turn("host-b") });
    expect(fake.requests).toHaveLength(1);
    expect(feed(tail, 0).hostId).toBe("host-b");
    expect(feed(tail, 0).readSinceCursor()).toEqual(INITIAL_CURSOR);
  });

  describe("a cloud that says the person may not read the task", () => {
    /** Denied for good: nothing to ask, and a new turn is asked nothing. */
    function expectDenied(
      pair: ReturnedPair,
      props: Relayed,
      relay: Turn,
    ): void {
      expect(pair.result.current.status).toBe("denied");
      expect(pair.result.current.events).toEqual([]);
      expect(pair.result.current.loadOlder).toBeNull();
      expect(relay.report).not.toHaveBeenCalled();
      const next = createClient(() => page([], null, null));
      const sent = vi.spyOn(next.spine, "requestForWithOptions");
      const tail = createOpener();
      pair.rerender({
        ...props,
        client: next.client,
        opener: tail.opener,
        turn: turn("host-b"),
      });
      expect(sent).not.toHaveBeenCalled();
      expect(tail.calls).toHaveLength(0);
      expect(pair.result.current.status).toBe("denied");
    }

    it("is denied by the newest page", async () => {
      const fake = createClient(() => Promise.reject(forbidden(false)));
      const tail = createOpener();
      const relay = turn("host-a");
      const props = relayed(fake.client, tail.opener, relay);
      const pair = renderPair(props);
      await answered(fake, 1);

      expect(tail.calls).toHaveLength(0);
      expectDenied(pair, props, relay);
    });

    it("is denied by an older page, showing no row and closing the feed", async () => {
      const fake = createClient((request) =>
        request.before === null ? NEWEST : Promise.reject(forbidden(false)),
      );
      const tail = createOpener();
      const relay = turn("host-a");
      const props = relayed(fake.client, tail.opener, relay);
      const pair = renderPair(props);
      await answered(fake, 1);
      loadOlder(pair.result);
      await answered(fake, 2);

      expect(tail.close).toHaveBeenCalledTimes(1);
      expectDenied(pair, props, relay);
    });

    it("is denied by the feed, closing it", async () => {
      const fake = createClient(() => NEWEST);
      const tail = createOpener();
      const relay = turn("host-a");
      const props = relayed(fake.client, tail.opener, relay);
      const pair = renderPair(props);
      await answered(fake, 1);

      act(() => feed(tail, 0).handlers.onStatus("denied"));

      expect(tail.close).toHaveBeenCalledTimes(1);
      expectDenied(pair, props, relay);
    });

    it("takes a refusal by the host itself as that host's failure", async () => {
      const fake = createClient(() => Promise.reject(forbidden(true)));
      const relay = turn("host-a");
      const { result } = renderPair(relayed(fake.client, noFeed, relay));
      await answered(fake, 1);

      expect(relay.report.mock.calls).toEqual([["unreachable"]]);
      expect(result.current.status).toBe("loading");
    });
  });

  describe("several reads that come to different ends", () => {
    function renderWide() {
      const fake = createHeldClient();
      const sent = vi.spyOn(fake.spine, "requestForWithOptions");
      const tail = createOpener();
      const relay = turn("host-a");
      const pair = renderPair({
        ...relayed(fake.client, tail.opener, relay),
        sides: WIDE_SIDES,
      });
      return { ...pair, fake, sent, tail, relay };
    }

    const NOT_SERVED: ReadonlyArray<{
      readonly name: string;
      readonly arrive: (held: Deferred<PairResponse>) => Promise<void>;
    }> = [
      {
        name: "unavailable",
        arrive: (held) => answer(held, UNAVAILABLE),
      },
      {
        name: "not served by its host",
        arrive: (held) => refuse(held, unserved()),
      },
    ];

    it.each(
      NOT_SERVED.flatMap((first) =>
        [0, 1].map((firstRead) => ({ ...first, firstRead })),
      ),
    )(
      "is denied after read $firstRead has answered $name",
      async ({ arrive, firstRead }) => {
        const { result, fake, sent, relay, tail } = renderWide();
        await answered(fake, 2);

        await arrive(fake.answers[firstRead]);
        expect(sent.mock.calls[1 - firstRead]?.[3].signal?.aborted).toBe(false);
        expect(result.current.status).toBe("loading");
        await refuse(fake.answers[1 - firstRead], forbidden(false));

        expect(result.current.status).toBe("denied");
        expect(relay.report).not.toHaveBeenCalled();
        expect(tail.calls).toHaveLength(0);
      },
    );

    it("falls back once the other read has brought its page", async () => {
      const { result, fake, relay, tail } = renderWide();
      await answered(fake, 2);

      await answer(fake.answers[0], UNAVAILABLE);
      await answer(fake.answers[1], page([narrow(9)], null, INITIAL_CURSOR));

      expect(result.current.status).toBe("feed");
      expect(relay.report).not.toHaveBeenCalled();
      expect(tail.calls).toHaveLength(0);
    });

    it("falls back when a rejection is followed by unavailable", async () => {
      const { result, fake, relay, tail } = renderWide();
      await answered(fake, 2);

      await refuse(fake.answers[0], new Error("read failed"));
      await answer(fake.answers[1], UNAVAILABLE);

      expect(result.current.status).toBe("feed");
      expect(relay.report).not.toHaveBeenCalled();
      expect(tail.calls).toHaveLength(0);
    });

    it("gives up the read still out on a denial", async () => {
      const { result, fake, sent, relay, tail } = renderWide();
      await answered(fake, 2);

      await refuse(fake.answers[0], forbidden(false));

      expect(sent.mock.calls[1]?.[3].signal?.aborted).toBe(true);
      expect(result.current.status).toBe("denied");
      expect(relay.report).not.toHaveBeenCalled();
      expect(tail.calls).toHaveLength(0);
    });

    it("waits for the other read before failing the turn, adding no row", async () => {
      const { result, fake, sent, relay } = renderWide();
      await answered(fake, 2);

      await refuse(fake.answers[0], new Error("read failed"));
      expect(sent.mock.calls[1]?.[3].signal?.aborted).toBe(false);
      expect(relay.report).not.toHaveBeenCalled();
      await answer(fake.answers[1], page([narrow(9)], null, INITIAL_CURSOR));

      expect(relay.report.mock.calls).toEqual([["unreachable"]]);
      expect(result.current.events).toEqual([]);
      expect(result.current.status).toBe("loading");
    });
  });

  it("falls back on an unavailable newest page and asks nothing more", async () => {
    const fake = createClient(() => UNAVAILABLE);
    const tail = createOpener();
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, tail.opener, relay));
    await answered(fake, 1);

    expect(result.current.status).toBe("feed");
    expect(result.current.loadOlder).toBeNull();
    expect(tail.calls).toHaveLength(0);
    expect(relay.report).not.toHaveBeenCalled();
  });

  it("falls back on an unavailable older page, closing its feed", async () => {
    const fake = createClient((request) =>
      request.before === null ? NEWEST : UNAVAILABLE,
    );
    const tail = createOpener();
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, tail.opener, relay));
    await answered(fake, 1);

    loadOlder(result);
    await answered(fake, 2);

    expect(result.current.status).toBe("feed");
    expect(result.current.loadOlder).toBeNull();
    expect(tail.close).toHaveBeenCalledTimes(1);
    expect(relay.report).not.toHaveBeenCalled();
  });

  it("falls back on a host that does not serve the read, keeping its relay", async () => {
    const fake = createClient(() => Promise.reject(unserved()));
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, noFeed, relay));
    await answered(fake, 1);

    expect(result.current.status).toBe("feed");
    expect(relay.report).not.toHaveBeenCalled();
  });

  it.each([
    { a: 1, b: 1, shares: [1] },
    { a: 1, b: 32, shares: [32] },
    { a: 1, b: 33, shares: [32, 1] },
    { a: 1, b: 128, shares: [32, 32, 32, 32] },
    { a: 8, b: 16, shares: [32, 32, 32, 32] },
    { a: 10, b: 10, shares: [30, 30, 30, 10] },
    { a: 10, b: 12, shares: [30, 30, 30, 30] },
  ])(
    "reads $a × $b chats in shares of $shares, each combination once",
    async ({ a, b, shares }) => {
      const sides = { a: chats("a", a), b: chats("b", b) };
      const fake = createClient(() => page([], null, null));
      const sent = vi.spyOn(fake.spine, "requestForWithOptions");
      const { result } = renderPair({
        ...relayed(fake.client, noFeed, turn("host-a")),
        sides,
      });
      expect(sent).toHaveBeenCalledTimes(shares.length);
      await answered(fake, shares.length);

      expect(result.current.status).toBe("ready");
      expect(
        fake.requests.map(
          ({ sides: share }) => share.a.length * share.b.length,
        ),
      ).toEqual(shares);
      expect(
        fake.requests
          .flatMap(({ sides: share }) => combinations(share.a, share.b))
          .sort((left, right) => left.localeCompare(right)),
      ).toEqual(combinations(sides.a, sides.b));
    },
  );

  it.each([
    { a: 1, b: 129 },
    { a: 9, b: 13 },
    { a: 11, b: 11 },
  ])("leaves $a × $b chats to the whole feed, asking nothing", ({ a, b }) => {
    const fake = createClient(() => page([], null, null));
    const sent = vi.spyOn(fake.spine, "requestForWithOptions");
    const tail = createOpener();
    const { result } = renderPair({
      ...relayed(fake.client, tail.opener, turn("host-a")),
      sides: { a: chats("a", a), b: chats("b", b) },
    });

    expect(result.current.status).toBe("feed");
    expect(result.current.loadOlder).toBeNull();
    expect(sent).not.toHaveBeenCalled();
    expect(tail.calls).toHaveLength(0);
  });

  it("draws only what every read has reached and asks the one least far back", async () => {
    const fake = createClient((request) => {
      const first = isFirstRead(request);
      switch (request.before?.capturedAt) {
        case undefined:
          return first
            ? page([wide(12), wide(20)], pairPosition(10), INITIAL_CURSOR)
            : page([narrow(15), narrow(30)], pairPosition(15), INITIAL_CURSOR);
        case 15_000:
          return page([narrow(9)], pairPosition(8), null);
        case 10_000:
          return page([wide(5)], null, null);
        default:
          return page([], null, null);
      }
    });
    const { result } = renderPair({
      ...relayed(fake.client, noFeed, turn("host-a")),
      sides: WIDE_SIDES,
    });
    await answered(fake, 2);
    // Row 12 is older than the second read has come; row 15 is where it stands.
    expect(rowIds(result.current.events)).toEqual([15, 20, 30]);

    const older = async (count: number): Promise<number[]> => {
      loadOlder(result);
      await answered(fake, count);
      return rowIds(result.current.events);
    };
    expect(await older(3)).toEqual([12, 15, 20, 30]);
    expect(await older(4)).toEqual([9, 12, 15, 20, 30]);
    expect(result.current.complete).toBe(false);
    expect(await older(5)).toEqual([5, 9, 12, 15, 20, 30]);
    expect(result.current.complete).toBe(true);
    expect(result.current.loadOlder).toBeNull();
    expect(
      fake.requests.slice(2).map((request) => ({
        first: isFirstRead(request),
        before: request.before,
      })),
    ).toEqual([
      { first: false, before: pairPosition(15) },
      { first: true, before: pairPosition(10) },
      { first: false, before: pairPosition(8) },
    ]);
  });

  it.each([
    { name: "the first", firstBefore: 5, secondBefore: 3 },
    { name: "the second", firstBefore: 3, secondBefore: 5 },
  ])(
    "holds rows of one moment back to where $name read stands, by event id",
    async ({ firstBefore, secondBefore }) => {
      const fake = createClient((request) => {
        if (request.before !== null) return page([], null, null);
        return isFirstRead(request)
          ? page([atOnce(wide(6))], momentPosition(firstBefore), INITIAL_CURSOR)
          : page(
              [atOnce(narrow(4)), atOnce(narrow(7))],
              momentPosition(secondBefore),
              INITIAL_CURSOR,
            );
      });
      const { result } = renderPair({
        ...relayed(fake.client, noFeed, turn("host-a")),
        sides: WIDE_SIDES,
      });
      await answered(fake, 2);
      expect(rowIds(result.current.events)).toEqual([6, 7]);

      loadOlder(result);
      await answered(fake, 3);

      expect(fake.requests[2]?.before).toEqual(momentPosition(5));
    },
  );

  describe("the newest end of several reads", () => {
    it("shows no row past the oldest page until the feed has replayed the newest", async () => {
      const { result, tail } = await renderHeads(
        page([wide(99)], null, pairCursor(100)),
        page([narrow(102)], null, pairCursor(102)),
      );
      expect(rowIds(result.current.events)).toEqual([99]);
      expect(result.current.complete).toBe(false);
      expect(feed(tail, 0).readSinceCursor()).toEqual(pairCursor(100));

      act(() =>
        feed(tail, 0).handlers.onSnapshot([wide(101), narrow(102)], 102, null),
      );
      expect(rowIds(result.current.events)).toEqual([99]);
      act(() => feed(tail, 0).handlers.onCaughtUp(null, 101));
      expect(rowIds(result.current.events)).toEqual([99]);
      expect(result.current.complete).toBe(false);

      act(() => feed(tail, 0).handlers.onCaughtUp(null, 102));
      expect(rowIds(result.current.events)).toEqual([99, 101, 102]);
      expect(result.current.complete).toBe(true);
    });

    it("holds a row that arrived after the oldest page, however long ago it was sent", async () => {
      const { result, tail } = await renderHeads(
        page([wide(99)], null, pairCursor(100)),
        page([uploadedAs(102, narrow(50))], null, pairCursor(102)),
      );
      expect(rowIds(result.current.events)).toEqual([99]);

      act(() => feed(tail, 0).handlers.onCaughtUp(null, 102));
      expect(rowIds(result.current.events)).toEqual([50, 99]);
    });

    it("waits for the newest of three heads", async () => {
      // One chat more than two reads take, so three.
      const sides = { a: chats("bot", 65), b: new Set(["bot-b"]) };
      const heads = [100, 104, 102];
      let read = 0;
      const fake = createClient(() => {
        const head = heads[read];
        read += 1;
        return page([event(head, "bot-0", "bot-b")], null, pairCursor(head));
      });
      const tail = createOpener();
      const { result } = renderPair({
        ...relayed(fake.client, tail.opener, turn("host-a")),
        sides,
      });
      await answered(fake, 3);

      act(() => feed(tail, 0).handlers.onCaughtUp(null, 102));
      expect(rowIds(result.current.events)).toEqual([100]);
      act(() => feed(tail, 0).handlers.onCaughtUp(null, 104));
      expect(rowIds(result.current.events)).toEqual([100, 102, 104]);
    });

    it("holds every row when one read found the feed empty", async () => {
      const { result, tail } = await renderHeads(
        page([], null, null),
        page([narrow(102)], null, pairCursor(102)),
      );
      expect(result.current.events).toEqual([]);
      expect(result.current.complete).toBe(false);
      expect(feed(tail, 0).readSinceCursor()).toBeNull();

      act(() => feed(tail, 0).handlers.onCaughtUp(null, 102));
      expect(rowIds(result.current.events)).toEqual([102]);
      expect(result.current.complete).toBe(true);
    });

    it("holds nothing back when the heads are equal", async () => {
      const { result } = await renderHeads(
        page([wide(99)], null, pairCursor(100)),
        page([narrow(100)], null, pairCursor(100)),
      );

      expect(rowIds(result.current.events)).toEqual([99, 100]);
      expect(result.current.complete).toBe(true);
    });

    it.each([
      { name: "first", first: 5, second: 7 },
      { name: "second", first: 7, second: 5 },
    ])(
      "holds rows of one batch past the $name read's older head, by event id",
      async ({ first, second }) => {
        const rows = [inBatch(wide(4)), inBatch(wide(6))];
        const { result, tail } = await renderHeads(
          page(rows, null, batchCursor(first)),
          page([], null, batchCursor(second)),
        );
        expect(rowIds(result.current.events)).toEqual([4]);
        expect(feed(tail, 0).readSinceCursor()).toEqual(batchCursor(5));

        act(() => feed(tail, 0).handlers.onCaughtUp(null, 50));
        expect(rowIds(result.current.events)).toEqual([4, 6]);
      },
    );
  });

  describe("the replay of the held rows", () => {
    it("lasts until the feed has caught up, whatever it says of itself", async () => {
      const { result, tail } = await renderHeads(
        page([wide(99)], null, pairCursor(100)),
        page([narrow(102)], null, pairCursor(102)),
      );
      expect(result.current.replaying).toBe(true);

      report(tail, "reconnecting");
      expect(result.current.replaying).toBe(true);
      report(tail, "live");
      expect(result.current.replaying).toBe(true);
      act(() => feed(tail, 0).handlers.onCaughtUp(null, 102));

      expect(result.current.replaying).toBe(false);
    });

    it("is over at once with equal heads", async () => {
      const { result } = await renderHeads(
        page([wide(99)], null, pairCursor(100)),
        page([narrow(100)], null, pairCursor(100)),
      );

      expect(result.current.replaying).toBe(false);
    });
  });

  it("drops only the rows below a deletion frontier", async () => {
    const fake = createClient(() =>
      page(
        [6, 7, 8].map((id) => event(id, "bot-a", "bot-b")),
        null,
        INITIAL_CURSOR,
      ),
    );
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);

    act(() =>
      feed(tail, 0).handlers.onSnapshot([event(10, "bot-b", "bot-a")], 12, 7),
    );
    expect(rowIds(result.current.events)).toEqual([7, 8, 10]);
    expect(result.current.status).toBe("ready");

    // Neither the same frontier nor a lower one changes what is held.
    const held = result.current.events;
    act(() => feed(tail, 0).handlers.onSnapshot([], 13, 7));
    act(() => feed(tail, 0).handlers.onSnapshot([], 14, 5));
    act(() =>
      feed(tail, 0).handlers.onSnapshot([event(6, "bot-a", "bot-b")], 14, null),
    );
    expect(result.current.events).toBe(held);
  });

  it("does not bring back a deleted row with a page that was out", async () => {
    const fake = createHeldClient();
    const sent = vi.spyOn(fake.spine, "requestForWithOptions");
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);
    await answer(fake.answers[0], NEWEST);
    loadOlder(result);
    await answered(fake, 2);

    act(() => feed(tail, 0).handlers.onSnapshot([], 12, 7));
    expect(sent).toHaveBeenCalledTimes(2);
    await answer(
      fake.answers[1],
      page(
        [event(6, "bot-a", "bot-b"), event(7, "bot-a", "bot-b")],
        pairPosition(5),
        null,
      ),
    );

    expect(rowIds(result.current.events)).toEqual([7, 9]);
  });

  it("reads on past a deletion, to a message sent before the deleted ones that arrived after them", async () => {
    const late = uploadedAs(11, event(3, "bot-b", "bot-a"));
    const fake = createHeldClient();
    const tail = createOpener();
    const { result } = renderPair(
      relayed(fake.client, tail.opener, turn("host-a")),
    );
    await answered(fake, 1);
    await answer(fake.answers[0], NEWEST);

    act(() => feed(tail, 0).handlers.onSnapshot([], 12, 9));
    expect(result.current.complete).toBe(false);
    loadOlder(result);
    await answered(fake, 2);
    await answer(fake.answers[1], page([late], null, null));

    expect(rowIds(result.current.events)).toEqual([3, 9]);
    expect(result.current.complete).toBe(true);
  });

  describe("a message the live feed brings long after it was sent", () => {
    it("is drawn where it was sent, among those already read", async () => {
      const fake = createClient(() =>
        page(
          [event(6, "bot-a", "bot-b"), event(9, "bot-a", "bot-b")],
          pairPosition(5),
          INITIAL_CURSOR,
        ),
      );
      const tail = createOpener();
      const { result } = renderPair(
        relayed(fake.client, tail.opener, turn("host-a")),
      );
      await answered(fake, 1);

      act(() =>
        feed(tail, 0).handlers.onEvent(
          uploadedAs(20, event(7, "bot-b", "bot-a")),
        ),
      );

      expect(rowIds(result.current.events)).toEqual([6, 7, 9]);
      expect(feed(tail, 0).readSinceCursor()).toEqual({
        ...pairCursor(7),
        ingestVersion: 20,
      });
    });

    it("waits for the pages to come back to it when it was sent before them", async () => {
      const fake = createHeldClient();
      const tail = createOpener();
      const { result } = renderPair(
        relayed(fake.client, tail.opener, turn("host-a")),
      );
      await answered(fake, 1);
      await answer(fake.answers[0], NEWEST);
      const late = uploadedAs(20, event(3, "bot-b", "bot-a"));

      act(() => feed(tail, 0).handlers.onEvent(late));
      expect(rowIds(result.current.events)).toEqual([9]);

      loadOlder(result);
      await answered(fake, 2);
      await answer(
        fake.answers[1],
        page([event(5, "bot-a", "bot-b")], pairPosition(4), null),
      );
      expect(rowIds(result.current.events)).toEqual([5, 9]);

      loadOlder(result);
      await answered(fake, 3);
      await answer(fake.answers[2], page([late], null, null));
      expect(rowIds(result.current.events)).toEqual([3, 5, 9]);
    });
  });

  it("orders a same-time tie across two pages by event id", async () => {
    const higher = {
      ...event(2, "bot-a", "bot-b"),
      originHostId: "host-a",
      originSequence: 1,
      capturedAt: 5_000,
    };
    const lower = {
      ...event(1, "bot-b", "bot-a"),
      originHostId: "host-z",
      originSequence: 2,
      capturedAt: 5_000,
    };
    const fake = createClient((request) =>
      request.before === null
        ? page(
            [higher],
            { capturedAt: higher.capturedAt, eventId: higher.eventId },
            INITIAL_CURSOR,
          )
        : page([lower], null, null),
    );
    const { result } = renderPair(relayed(fake.client, noFeed, turn("host-a")));
    await answered(fake, 1);

    loadOlder(result);
    await answered(fake, 2);

    expect(result.current.events).toEqual([
      normalizeCloudEvent(lower),
      normalizeCloudEvent(higher),
    ]);
  });

  it("asks the next host after an answer of an earlier shape, with before and no next", async () => {
    // What a peer of that shape sends: the response type does not allow it.
    const earlier = page([event(9, "bot-a", "bot-b")], null, INITIAL_CURSOR);
    Reflect.deleteProperty(earlier, "next");
    Object.assign(earlier, { before: null });
    const fake = createClient(() => earlier);
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, noFeed, relay));
    await answered(fake, 1);

    expect(relay.report.mock.calls).toEqual([["unreachable"]]);
    expect(result.current.events).toEqual([]);
  });

  it("offers the page after an empty one that leads on", async () => {
    const fake = createClient((request) =>
      request.before === null ? NEWEST : page([], pairPosition(2), null),
    );
    const { result } = renderPair(relayed(fake.client, noFeed, turn("host-a")));
    await answered(fake, 1);
    loadOlder(result);
    await answered(fake, 2);
    expect(result.current.loadingOlder).toBe(false);

    loadOlder(result);
    await answered(fake, 3);

    expect(fake.requests[2]?.before).toEqual(pairPosition(2));
  });

  it.each([
    { first: pairCursor(40), second: pairCursor(35), opens: pairCursor(35) },
    { first: pairCursor(35), second: pairCursor(40), opens: pairCursor(35) },
    { first: null, second: pairCursor(40), opens: null },
    { first: pairCursor(40), second: null, opens: null },
  ])(
    "opens the feed at the oldest resume cursor of its reads ($first.ingestVersion, $second.ingestVersion)",
    async ({ first, second, opens }) => {
      const fake = createClient((request) =>
        page([], null, isFirstRead(request) ? first : second),
      );
      const tail = createOpener();
      renderPair({
        ...relayed(fake.client, tail.opener, turn("host-a")),
        sides: WIDE_SIDES,
      });
      await answered(fake, 2);

      expect(feed(tail, 0).readSinceCursor()).toEqual(opens);
    },
  );

  describe("the turn of another feed's host", () => {
    const FIRST = page(
      [event(9, "bot-a", "bot-b")],
      pairPosition(8),
      INITIAL_CURSOR,
    );
    const SECOND = page([event(7, "bot-b", "bot-a")], pairPosition(6), null);

    interface Moved {
      readonly fake: HeldClient;
      readonly tail: RecordedOpener;
      readonly result: { readonly current: Shown };
      readonly rerender: (next: Relayed) => void;
      readonly props: Relayed;
    }

    /** Host A's first page in, its feed open, and every read held. */
    async function onHostA(first: PairResponse): Promise<Moved> {
      const fake = createHeldClient();
      const tail = createOpener();
      const props = relayed(fake.client, tail.opener, turn("host-a"));
      const { result, rerender } = renderPair(props);
      await answered(fake, 1);
      await answer(fake.answers[0], first);
      return { fake, tail, result, rerender, props };
    }

    /** The turn of B, a team's computer, whose newest page brings `newest`. */
    async function moveToHostB(
      moved: Moved,
      newest: PairResponse,
    ): Promise<void> {
      const sent = moved.fake.requests.length;
      moved.rerender({ ...moved.props, turn: turn("host-b"), feed: TEAM });
      await answered(moved.fake, sent + 1);
      expect(moved.fake.requests[sent]?.before).toBeNull();
      await answer(moved.fake.answers[sent], newest);
    }

    async function askedOlder(
      moved: Moved,
    ): Promise<PairPosition | null | undefined> {
      const sent = moved.fake.requests.length;
      loadOlder(moved.result);
      await answered(moved.fake, sent + 1);
      return moved.fake.requests[sent]?.before;
    }

    it("asks for the newest page first, opens the feed where that page ended, and reads on from its own place", async () => {
      const moved = await onHostA(FIRST);
      expect(await askedOlder(moved)).toEqual(pairPosition(8));
      await answer(moved.fake.answers[1], SECOND);
      act(() =>
        feed(moved.tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")),
      );

      moved.rerender({ ...moved.props, turn: turn("host-b"), feed: TEAM });
      await answered(moved.fake, 3);
      expect(moved.fake.requests[2]?.before).toBeNull();
      expect(moved.tail.calls.map((call) => call.hostId)).toEqual(["host-a"]);
      expect(rowIds(moved.result.current.events)).toEqual([7, 9, 11]);
      await answer(
        moved.fake.answers[2],
        page([event(9, "bot-a", "bot-b")], pairPosition(8), pairCursor(20)),
      );

      expect(moved.tail.calls.map((call) => call.hostId)).toEqual([
        "host-a",
        "host-b",
      ]);
      expect(feed(moved.tail, 1).readSinceCursor()).toEqual(pairCursor(20));
      expect(rowIds(moved.result.current.events)).toEqual([7, 9, 11]);
      expect(await askedOlder(moved)).toEqual(pairPosition(8));
    });

    it("asks for no older page that was out until it is asked for again", async () => {
      const moved = await onHostA(FIRST);
      expect(await askedOlder(moved)).toEqual(pairPosition(8));

      await moveToHostB(moved, FIRST);
      expect(moved.fake.requests).toHaveLength(3);
      expect(moved.result.current.loadingOlder).toBe(false);
      expect(await askedOlder(moved)).toEqual(pairPosition(8));
      await answer(moved.fake.answers[3], SECOND);

      expect(rowIds(moved.result.current.events)).toEqual([7, 9]);
    });

    it.each([
      {
        name: "a message of its own",
        events: [event(30, "bot-a", "bot-b")],
        shown: [9, 30],
      },
      { name: "nothing", events: [], shown: [9] },
    ])(
      "keeps what was held beside a page that reaches its first message with $name",
      async ({ events, shown }) => {
        const moved = await onHostA(FIRST);

        await moveToHostB(moved, page(events, null, pairCursor(30)));

        expect(rowIds(moved.result.current.events)).toEqual(shown);
        expect(moved.result.current.complete).toBe(true);
      },
    );

    it("keeps each feed's deletion boundary to its own rows", async () => {
      const moved = await onHostA(FIRST);
      act(() => feed(moved.tail, 0).handlers.onSnapshot([], 12, 7));

      await moveToHostB(
        moved,
        page(
          [event(5, "bot-a", "bot-b"), event(9, "bot-a", "bot-b")],
          null,
          pairCursor(9),
        ),
      );
      expect(rowIds(moved.result.current.events)).toEqual([5, 9]);
      act(() => feed(moved.tail, 1).handlers.onSnapshot([], 12, 6));

      expect(rowIds(moved.result.current.events)).toEqual([9]);
    });

    it("asks the same host for no page when its turn comes again, and opens its feed where it left off", async () => {
      const moved = await onHostA(FIRST);
      act(() =>
        feed(moved.tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")),
      );
      moved.rerender({ ...moved.props, turn: null, visible: false });

      moved.rerender({ ...moved.props, turn: turn("host-a") });

      expect(feed(moved.tail, 1).readSinceCursor()).toEqual(pairCursor(11));
      expect(moved.fake.requests).toHaveLength(1);
    });

    it("asks a host that is first after the tab was hidden for its newest page", async () => {
      const moved = await onHostA(FIRST);
      moved.rerender({ ...moved.props, turn: null, visible: false });

      await moveToHostB(moved, page([], null, pairCursor(20)));

      expect(feed(moved.tail, 1).hostId).toBe("host-b");
      expect(feed(moved.tail, 1).readSinceCursor()).toEqual(pairCursor(20));
    });
  });

  describe("feeds", () => {
    const PERSON_PAGE = page(
      [event(9, "bot-a", "bot-b")],
      pairPosition(8),
      INITIAL_CURSOR,
    );
    const TEAM_PAGE = page(
      [event(20, "bot-b", "bot-a")],
      pairPosition(19),
      pairCursor(30),
    );

    interface Reading {
      readonly fake: HeldClient;
      readonly tail: RecordedOpener;
      readonly result: { readonly current: Shown };
      readonly props: Relayed;
      /** The turn of `hostId`, which reads the feed `next`. */
      readonly move: (hostId: string, next: string) => void;
    }

    /** The first newest page in from a computer of `first`, its feed open. */
    async function reading(
      first: string,
      answerWith: PairResponse,
    ): Promise<Reading> {
      const fake = createHeldClient();
      const tail = createOpener();
      const props = {
        ...relayed(fake.client, tail.opener, turn("host-a")),
        feed: first,
      };
      const { result, rerender } = renderPair(props);
      await answered(fake, 1);
      await answer(fake.answers[0], answerWith);
      return {
        fake,
        tail,
        result,
        props,
        move: (hostId, next) => {
          rerender({ ...props, turn: turn(hostId), feed: next });
        },
      };
    }

    async function answerNext(
      { fake }: Reading,
      count: number,
      response: PairResponse,
    ): Promise<void> {
      await answered(fake, count);
      await answer(fake.answers[count - 1], response);
    }

    it("goes on from the feed's cursor and older place with another computer of it", async () => {
      const tab = await reading(PERSON, PERSON_PAGE);
      act(() =>
        feed(tab.tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")),
      );

      tab.move("host-b", PERSON);

      expect(tab.fake.requests).toHaveLength(1);
      expect(feed(tab.tail, 1).hostId).toBe("host-b");
      expect(feed(tab.tail, 1).readSinceCursor()).toEqual(pairCursor(11));
      loadOlder(tab.result);
      await answered(tab.fake, 2);
      expect(tab.fake.requests[1]?.before).toEqual(pairPosition(8));
    });

    it("keeps a cursor and an older place for each feed, and draws both by time sent", async () => {
      const tab = await reading(PERSON, PERSON_PAGE);
      act(() =>
        feed(tab.tail, 0).handlers.onEvent(event(40, "bot-b", "bot-a")),
      );

      tab.move("host-b", TEAM);
      await answerNext(tab, 2, TEAM_PAGE);

      expect(tab.fake.requests[1]?.before).toBeNull();
      expect(feed(tab.tail, 1).readSinceCursor()).toEqual(pairCursor(30));
      expect(rowIds(tab.result.current.events)).toEqual([9, 20, 40]);

      tab.move("host-c", PERSON);

      expect(tab.fake.requests).toHaveLength(2);
      expect(feed(tab.tail, 2).readSinceCursor()).toEqual(pairCursor(40));
      loadOlder(tab.result);
      await answered(tab.fake, 3);
      expect(tab.fake.requests[2]?.before).toEqual(pairPosition(8));
    });

    it("draws a message of two feeds once, until both have deleted it", async () => {
      const shared = event(9, "bot-a", "bot-b");
      const tab = await reading(PERSON, PERSON_PAGE);
      tab.move("host-b", TEAM);
      await answerNext(
        tab,
        2,
        page([{ ...shared, ingestVersion: 25 }], null, pairCursor(30)),
      );
      expect(rowIds(tab.result.current.events)).toEqual([9]);

      act(() => feed(tab.tail, 1).handlers.onSnapshot([], 31, 26));
      expect(rowIds(tab.result.current.events)).toEqual([9]);
      tab.move("host-a", PERSON);
      act(() => feed(tab.tail, 2).handlers.onSnapshot([], 12, 10));

      expect(tab.result.current.events).toEqual([]);
    });

    it("keeps the person's rows under a deletion boundary of the team's feed", async () => {
      const tab = await reading(PERSON, PERSON_PAGE);
      tab.move("host-b", TEAM);
      await answerNext(tab, 2, TEAM_PAGE);

      act(() => feed(tab.tail, 1).handlers.onSnapshot([], 600, 500));

      expect(rowIds(tab.result.current.events)).toEqual([9]);
    });

    it("puts the pages of a computer's feed, once known, in place of what it had brought", async () => {
      const unknown = "computer:host-a";
      const tab = await reading(unknown, PERSON_PAGE);
      expect(rowIds(tab.result.current.events)).toEqual([9]);
      act(() =>
        feed(tab.tail, 0).handlers.onEvent(event(11, "bot-b", "bot-a")),
      );

      // The computer now has an owner.
      tab.move("host-a", TEAM);
      await answerNext(tab, 2, TEAM_PAGE);

      expect(tab.fake.requests[1]?.before).toBeNull();
      expect(rowIds(tab.result.current.events)).toEqual([20]);
    });
  });

  describe("a refusal", () => {
    const REFUSERS = [
      { of: "a team's computer", refuser: TEAM },
      { of: "a computer whose feed is not known", refuser: "computer:host-a" },
    ];

    it.each(REFUSERS)(
      "from $of fails its turn on a page read, hiding nothing",
      async ({ refuser }) => {
        const fake = createClient(() => Promise.reject(forbidden(false)));
        const relay = turn("host-a");
        const { result } = renderPair({
          ...relayed(fake.client, noFeed, relay),
          feed: refuser,
        });
        await answered(fake, 1);

        expect(relay.report.mock.calls).toEqual([["unreachable"]]);
        expect(result.current.status).toBe("loading");
      },
    );

    it.each(REFUSERS)(
      "from $of fails its turn on its live feed, keeping the rows",
      async ({ refuser }) => {
        const fake = createClient(() => NEWEST);
        const tail = createOpener();
        const relay = turn("host-a");
        const { result } = renderPair({
          ...relayed(fake.client, tail.opener, relay),
          feed: refuser,
        });
        await answered(fake, 1);

        act(() => feed(tail, 0).handlers.onStatus("denied"));

        expect(relay.report.mock.calls).toEqual([["unreachable"]]);
        expect(result.current.status).toBe("ready");
        expect(rowIds(result.current.events)).toEqual([9]);
      },
    );
  });

  it("stays denied by a denial met in its turn, whatever comes after", async () => {
    const fake = createHeldClient();
    const tail = createOpener();
    const relay = turn("host-a");
    const { result } = renderPair(relayed(fake.client, tail.opener, relay));
    await answered(fake, 1);
    await answer(fake.answers[0], NEWEST);
    loadOlder(result);
    await answered(fake, 2);

    await act(async () => {
      feed(tail, 0).handlers.onStatus("denied");
      relay.end();
      fake.answers[1].resolve(page([event(4, "bot-b", "bot-a")], null, null));
      await fake.answers[1].promise;
    });

    expect(result.current.status).toBe("denied");
    expect(result.current.events).toEqual([]);
  });

  it("asks nothing and opens nothing in a turn that is over before it is drawn", async () => {
    const fake = createClient(() => NEWEST);
    const tail = createOpener();
    const props = relayed(fake.client, tail.opener, turn("host-a"));
    const { result, rerender } = renderPair(props);
    await answered(fake, 1);
    const over = turn("host-b");
    over.end();
    const next = createClient(() => NEWEST);
    const sent = vi.spyOn(next.spine, "requestForWithOptions");

    // A feed not read yet would be asked for its newest page.
    rerender({ ...props, client: next.client, turn: over, feed: TEAM });
    expect(sent).not.toHaveBeenCalled();
    // One that has been read would be followed.
    rerender({ ...props, client: next.client, turn: over });

    expect(tail.calls).toHaveLength(1);
    expect(rowIds(result.current.events)).toEqual([9]);
  });
});
