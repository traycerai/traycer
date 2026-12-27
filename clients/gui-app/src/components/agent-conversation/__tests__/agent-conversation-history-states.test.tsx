import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import {
  __resetCommGraphCloudRegistryForTests,
  acquireCommGraphCloudSubscription,
  getCommGraphCloudSubscriptionManager,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  releaseCommGraphCloudSubscription,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictChatTabState,
  evictChatTabStateForChat,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openFixtureSession } from "@/__tests__/browser/chat-tree-fixture-session";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  deferred,
  pairCursor,
  pairEvent,
  type Deferred,
} from "./pair-read-fixtures";

const PROFILE = {
  userId: "viewer",
  userName: "Viewer",
  email: "v@example.com",
};
const AUTH_CONTEXT = { userId: "viewer", username: "Viewer" };
const EPIC_ID = "conversation-history-states";
const CHAT_A = "launch";
const CHAT_B = "changelog";
const NODE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: CHAT_A,
  toChatId: CHAT_B,
  name: "Launch ⇄ Changelog",
});
const SAVED_POSITION_IDENTITY = {
  tileInstanceId: `courier:${NODE.instanceId}`,
  epicId: EPIC_ID,
  chatId: `courier:${NODE.id}`,
  hostId: null,
} as const;
/** What the task's team environments serve. */
const armFixture = vi.hoisted(
  (): { events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent> } => ({
    events: [],
  }),
);
const feedConfiguration = vi.hoisted(
  (): {
    hostIds: ReadonlyArray<string>;
    directoryHosts: ReadonlyArray<string> | undefined;
    tabHostId: string | null;
    openerThrows: boolean;
    teamHostIds: ReadonlyArray<string>;
    /** Computers the directory names no owner for. */
    unownedHostIds: ReadonlyArray<string>;
    /** A computer whose feed ends while it is still being opened. */
    endsAsOpened: string | null;
    /** A computer's version, which its readiness key is made of. */
    versions: Readonly<Record<string, string>>;
  } => ({
    hostIds: ["host-a"],
    directoryHosts: ["host-a"],
    tabHostId: "host-a",
    openerThrows: false,
    teamHostIds: [],
    unownedHostIds: [],
    endsAsOpened: null,
    versions: {},
  }),
);
/** Resolves waiters as the things a test owns are asked for. */
const arrivals = vi.hoisted(() => {
  return () => {
    let waiting: Array<{ count: number; resolve: () => void }> = [];
    return {
      reached: (count: number): void => {
        for (const waiter of waiting) {
          if (waiter.count <= count) waiter.resolve();
        }
        waiting = waiting.filter((waiter) => waiter.count > count);
      },
      until: (count: number, have: number): Promise<void> =>
        have >= count
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              waiting.push({ count, resolve });
            }),
    };
  };
});
const openerCalls = vi.hoisted(
  (): {
    calls: CommGraphCloudSubscriptionRequest[];
    /** Each call's `close`, in the same order. */
    closes: Array<() => void>;
  } => ({ calls: [], closes: [] }),
);
const chatMessagesFixture = vi.hoisted(
  (): {
    captureCallbacks: boolean;
    drawnRows: number;
    readerMoved: (() => void) | null;
    onListStartVisibleChange: ((startVisible: boolean) => void) | null;
  } => ({
    captureCallbacks: false,
    drawnRows: 0,
    readerMoved: null,
    onListStartVisibleChange: null,
  }),
);
interface PairReadPageFixture {
  readonly result: "page";
  readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly before: HostCommunicationGraphCloudFeedCursor | null;
  readonly resumeCursor: HostCommunicationGraphCloudFeedCursor | null;
}
interface PairReadUnavailableFixture {
  readonly result: "unavailable";
  readonly reason: "server-unsupported" | "too-many-pairs";
}
type PairReadAnswerFixture = PairReadPageFixture | PairReadUnavailableFixture;
/** `fail` is a read that throws, `denied` one the cloud forbids. */
type PairReadQueued =
  | PairReadAnswerFixture
  | Promise<PairReadAnswerFixture>
  | "fail"
  | "denied";
interface PairReadRequestFixture {
  readonly before: HostCommunicationGraphCloudFeedCursor | null;
}
interface PairReadClientFixture {
  readonly requestWithSignal: (
    method: string,
    params: PairReadRequestFixture,
    signal: AbortSignal,
  ) => Promise<PairReadAnswerFixture>;
}
/** With nothing queued every read fails. */
const pairReadFixture = vi.hoisted(() => {
  const fixture: {
    pages: PairReadQueued[];
    requests: PairReadRequestFixture[];
    askedHosts: string[];
    /** Each request's signal, in the same order. */
    signals: AbortSignal[];
    clientAvailable: boolean;
    clientFor: (hostId: string) => PairReadClientFixture;
    /** Resolves once the `count`th read of this test has been sent. */
    asked: (count: number) => Promise<void>;
  } = {
    pages: [],
    requests: [],
    askedHosts: [],
    signals: [],
    clientAvailable: true,
    clientFor: (hostId) => {
      // One object per host: a new one on each render would restart the read.
      const held = clients.get(hostId);
      if (held !== undefined) return held;
      const client: PairReadClientFixture = {
        requestWithSignal: (_method, params, signal) => {
          fixture.requests.push(params);
          fixture.signals.push(signal);
          fixture.askedHosts.push(hostId);
          reads.reached(fixture.requests.length);
          const response = fixture.pages.shift();
          if (response === "denied") return Promise.reject(forbidden());
          return response === undefined || response === "fail"
            ? Promise.reject(new Error("pair read unavailable"))
            : Promise.resolve(response);
        },
      };
      clients.set(hostId, client);
      return client;
    },
    asked: (count) => reads.until(count, fixture.requests.length),
  };
  const reads = arrivals();
  const clients = new Map<string, PairReadClientFixture>();
  return fixture;
});
const feedArrivals = vi.hoisted(() => arrivals());

function forbidden(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "not allowed",
    requestId: "pair-read-forbidden",
    method: "host.communicationGraph.readPairPage",
    fatalDetails: null,
  });
}

/** The person's own computer, unless a case says otherwise. */
function ownerOf(hostId: string) {
  if (feedConfiguration.unownedHostIds.includes(hostId)) return null;
  return feedConfiguration.teamHostIds.includes(hostId)
    ? { kind: "team", id: "launch", name: "Launch" }
    : { kind: "user", id: "viewer" };
}

vi.mock("@/lib/sandbox/sandbox-document", () => ({
  buildDocument: () => "",
}));

vi.mock("@/components/chat/chat-messages", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/chat/chat-messages")>();
  return {
    ...actual,
    ChatMessages: (props: Parameters<typeof actual.ChatMessages>[0]) => {
      chatMessagesFixture.drawnRows = props.messages.length;
      chatMessagesFixture.readerMoved = props.onReaderMoved;
      chatMessagesFixture.onListStartVisibleChange =
        props.onListStartVisibleChange ?? null;
      if (chatMessagesFixture.captureCallbacks) {
        return createElement("div", { "data-testid": "captured-chat-list" });
      }
      return createElement(actual.ChatMessages, props);
    },
  };
});

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data:
      feedConfiguration.directoryHosts === undefined
        ? undefined
        : feedConfiguration.directoryHosts.map((hostId) => ({
            hostId,
            owner: ownerOf(hostId),
            version: feedConfiguration.versions[hostId],
          })),
  }),
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphEvents: () => ({
    events: armFixture.events,
    historySettled: true,
  }),
  useEnvironmentArmChats: () => [],
}));
vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-agents", () => ({
  useCommGraphAgents: () => ({
    nodes: [],
    hostIds: feedConfiguration.hostIds,
    agentIds: new Set(),
  }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => feedConfiguration.tabHostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    pairReadFixture.clientAvailable && hostId !== null
      ? pairReadFixture.clientFor(hostId)
      : null,
}));

function meta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "viewer",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}
function configureFeed(
  hostIds: ReadonlyArray<string>,
  directoryHosts: ReadonlyArray<string> | undefined,
  tabHostId: string | null,
  openerThrows: boolean,
): void {
  feedConfiguration.hostIds = hostIds;
  feedConfiguration.directoryHosts = directoryHosts;
  feedConfiguration.tabHostId = tabHostId;
  feedConfiguration.openerThrows = openerThrows;
  feedConfiguration.teamHostIds = [];
  feedConfiguration.unownedHostIds = [];
  feedConfiguration.endsAsOpened = null;
  feedConfiguration.versions = {};
}
/** The tile as the selected tab of its pane, or behind another. */
function tabTile(handle: OpenEpicStoreHandle, selected: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <EpicSessionContext value={handle}>
        <TabBodySelectedContext value={selected}>
          <AgentConversationTile
            node={NODE}
            viewTabId="conversation-tab"
            paneId="conversation-pane"
            isActive
          />
        </TabBodySelectedContext>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}
function tile(handle: OpenEpicStoreHandle) {
  return tabTile(handle, true);
}
/** The task with the two bots, `secondChat` left out when it is not listed. */
function openTask(secondChat: boolean): OpenEpicStoreHandle {
  const handle = openFixtureSession({
    epicId: EPIC_ID,
    userId: "viewer",
    context: meta(),
  });
  handleHostIds.set(handle, "host-a");
  const first = chatProjection(CHAT_A, {
    title: "Launch",
    chatKind: "bot",
    hostId: "host-a",
  });
  const second = chatProjection(CHAT_B, {
    title: "Changelog",
    chatKind: "bot",
    hostId: "host-a",
  });
  handle.store.setState({
    chats: {
      allIds: secondChat ? [CHAT_A, CHAT_B] : [CHAT_A],
      byId: {
        [CHAT_A]: first,
        ...(secondChat ? { [CHAT_B]: second } : {}),
      },
    },
  });
  return handle;
}
/** `count` more threads under each of the two bots. */
function addThreads(handle: OpenEpicStoreHandle, count: number): void {
  const threads = [CHAT_A, CHAT_B].flatMap((bot) =>
    Array.from({ length: count }, (_, index) =>
      chatProjection(`${bot}-thread-${String(index)}`, {
        title: `Thread ${String(index)}`,
        chatKind: "thread",
        threadOf: bot,
        hostId: "host-a",
      }),
    ),
  );
  handle.store.setState(({ chats }) => ({
    chats: {
      allIds: [...chats.allIds, ...threads.map((thread) => thread.id)],
      byId: {
        ...chats.byId,
        ...Object.fromEntries(threads.map((thread) => [thread.id, thread])),
      },
    },
  }));
}
function setup(secondChat: boolean, signedIn: boolean) {
  if (signedIn) useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  else useAuthStore.getState().setSignedOut();
  const handle = openTask(secondChat);
  return { handle, view: render(tile(handle)) };
}
/** The tile over two bots that each have `count` threads. */
function setupWithThreads(count: number): void {
  const handle = openTask(true);
  addThreads(handle, count);
  render(tile(handle));
}
/** A message from `CHAT_A` numbered `id`, drawn as `messageText`. */
function sent(
  id: number,
  messageText: string,
): HostCommunicationGraphCloudFeedEvent {
  return pairEvent({
    id,
    from: CHAT_A,
    to: CHAT_B,
    messageText,
    originRefId: `receipt-${String(id)}`,
  });
}
/** A newest page holding `events`, read when the feed stood at `head`. */
function pageAt(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  head: number,
): PairReadPageFixture {
  return {
    result: "page",
    events,
    before: null,
    resumeCursor: pairCursor(head),
  };
}
/**
 * The four reads of ten chats a side, made at heads 100 and 102: row 99 can be
 * placed at once, and row 102 waits for the feed to replay. `before` is where
 * the first read's older messages end.
 */
function unevenReads(
  placed: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  before: HostCommunicationGraphCloudFeedCursor | null,
): PairReadPageFixture[] {
  return [
    { ...pageAt(placed, 100), before },
    pageAt([sent(102, "Held row")], 102),
    pageAt([], 100),
    pageAt([], 100),
  ];
}
/**
 * Fills the feed the task shares with `events`, as the graph would, and leaves
 * it closed with them held.
 */
async function holdInSharedFeed(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<void> {
  const feed = await claimSharedFeed(events);
  feed.release();
}
interface SharedFeed {
  readonly request: CommGraphCloudSubscriptionRequest;
  readonly release: () => void;
}
/** The task's shared feed, holding `events`, until it is released. */
async function claimSharedFeed(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<SharedFeed> {
  const opened = deferred<CommGraphCloudSubscriptionRequest>();
  const claim = {};
  // As a surface does: made as it renders, observed once it is on screen.
  getCommGraphCloudSubscriptionManager(EPIC_ID);
  observeCommGraphCloudSubscription(EPIC_ID, claim);
  acquireCommGraphCloudSubscription(
    EPIC_ID,
    claim,
    (request) => {
      opened.resolve(request);
      return { close: () => undefined };
    },
    ["host-a"],
  );
  const request = await opened.promise;
  // The feed stands at its newest row: nothing later has passed it by.
  const head = Math.max(...events.map((event) => event.ingestVersion));
  act(() => {
    request.handlers.onAvailability("available");
    request.handlers.onSnapshot(events, head, null);
    request.handlers.onCaughtUp(null, head);
  });
  await publish();
  return {
    request,
    release: () => {
      releaseCommGraphCloudObserver(EPIC_ID, claim);
      releaseCommGraphCloudSubscription(EPIC_ID, claim);
    },
  };
}
/**
 * Waits for the tile's first `count` reads and applies their answers. One at a
 * time: a read that follows an answer is sent only once that answer has applied.
 */
async function reads(count: number): Promise<void> {
  for (let next = 1; next <= count; next += 1) {
    await act(() => pairReadFixture.asked(next));
  }
  await settleLegendList();
}
/** The `index`th feed the tile opened, once it has. */
async function openedFeed(
  index: number,
): Promise<CommGraphCloudSubscriptionRequest> {
  await act(() => feedArrivals.until(index + 1, openerCalls.calls.length));
  const request = openerCalls.calls.at(index);
  if (request === undefined) throw new Error("cloud feed was not opened");
  return request;
}
/** The `index`th feed, once the cloud can serve it. */
async function wholeFeed(
  index: number,
): Promise<CommGraphCloudSubscriptionRequest> {
  const request = await openedFeed(index);
  act(() => request.handlers.onAvailability("available"));
  return request;
}
/** The whole feed of a tile whose pair read the cloud answered `unavailable`. */
async function refusedToFeed(): Promise<CommGraphCloudSubscriptionRequest> {
  pairReadFixture.pages = [REFUSED_PAIRS];
  setup(true, true);
  await reads(1);
  return wholeFeed(0);
}
/** Lets the feed's rows reach the list. */
async function publish(): Promise<void> {
  await advanceLegendListTime(commGraphDataCommitWindowMs());
  await settleLegendList();
}
/** `events` and a catch-up to `head`, published to the tile. */
async function catchUpWith(
  request: CommGraphCloudSubscriptionRequest,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  head: number,
): Promise<void> {
  act(() => {
    request.handlers.onSnapshot(events, head, null);
    request.handlers.onCaughtUp(null, head);
  });
  await publish();
}
/** A complete history holding `events`, published to the tile. */
async function deliver(
  request: CommGraphCloudSubscriptionRequest,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<void> {
  const head = Math.max(0, ...events.map((event) => event.ingestVersion));
  await catchUpWith(request, events, head);
}
function expectNotice(text: string): void {
  const tileElement = screen.getByTestId("agent-conversation-tile");
  const region = within(tileElement).getAllByRole("status").at(0);
  if (region === undefined) throw new Error("expected the status region");
  expect(region.textContent).toBe(text);
}
/** The computer `hostId` comes back with another readiness key. */
function moveReadiness(
  handle: OpenEpicStoreHandle,
  view: RenderResult,
  hostId: string,
): void {
  feedConfiguration.versions = { ...feedConfiguration.versions, [hostId]: "2" };
  view.rerender(tile(handle));
}
/** The newest page holding one message and nothing older. */
function onlyPage(messageText: string): PairReadPageFixture {
  return {
    result: "page",
    events: [
      pairEvent({
        id: 101,
        from: CHAT_A,
        to: CHAT_B,
        messageText,
        originRefId: "receipt-only",
      }),
    ],
    before: null,
    resumeCursor: pairCursor(101),
  };
}
const EMPTY_PAGE: PairReadPageFixture = {
  result: "page",
  events: [],
  before: null,
  resumeCursor: null,
};
/** A page holding no message, with older ones still to read. */
function emptyPageBefore(id: number): PairReadPageFixture {
  return {
    result: "page",
    events: [],
    before: pairCursor(id),
    resumeCursor: null,
  };
}
function liveMessage(
  messageText: string,
): HostCommunicationGraphCloudFeedEvent {
  return pairEvent({
    id: 110,
    from: CHAT_B,
    to: CHAT_A,
    messageText,
    originRefId: "receipt-live",
  });
}
const REFUSED_PAIRS: PairReadUnavailableFixture = {
  result: "unavailable",
  reason: "too-many-pairs",
};
const UNAVAILABLE_NOTICE = "Messages can't be loaded right now.";
/** How far down the page the row reading `text` stands. */
function rowTop(text: string): number {
  return screen.getByText(text).getBoundingClientRect().top;
}
/** The reader scrolls `by` up from where the list holds the row `text`. */
function readUpFrom(text: string, by: number): void {
  const scroller = screen
    .getByText(text)
    .closest<HTMLElement>('[style*="overflow: auto"]');
  if (scroller === null) throw new Error("expected the list's scroller");
  act(() => {
    fireEvent.wheel(scroller, { deltaY: -by });
    scroller.scrollTop -= by;
    fireEvent.scroll(scroller);
  });
}
function expectUnavailable(): void {
  const region = within(
    screen.getByTestId("agent-conversation-tile"),
  ).getByTestId("agent-conversation-notice");
  expect(region.textContent).toBe(UNAVAILABLE_NOTICE);
}
function expectBubble(text: string): void {
  const bubble = document.querySelector("[data-courier-bubble]");
  if (bubble === null) throw new Error("expected a conversation bubble");
  expect(bubble.textContent).toContain(text);
}

beforeEach(() => {
  evictChatTabState([SAVED_POSITION_IDENTITY.tileInstanceId]);
  // A saved place also outlives its view, under the conversation itself.
  evictChatTabStateForChat(SAVED_POSITION_IDENTITY);
  openerCalls.calls = [];
  openerCalls.closes = [];
  pairReadFixture.signals = [];
  pairReadFixture.pages = [];
  pairReadFixture.requests = [];
  pairReadFixture.askedHosts = [];
  pairReadFixture.clientAvailable = true;
  armFixture.events = [];
  chatMessagesFixture.captureCallbacks = false;
  chatMessagesFixture.drawnRows = 0;
  chatMessagesFixture.readerMoved = null;
  chatMessagesFixture.onListStartVisibleChange = null;
  useAgentConversationFocus.getState().focus(NODE.id, null);
  configureFeed(["host-a"], ["host-a"], "host-a", false);
  useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  __resetCommGraphCloudRegistryForTests();
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    if (feedConfiguration.openerThrows) throw new Error("relay unavailable");
    openerCalls.calls.push(request);
    const close = vi.fn();
    openerCalls.closes.push(close);
    feedArrivals.reached(openerCalls.calls.length);
    if (feedConfiguration.endsAsOpened === request.hostId) {
      request.handlers.onStatus("unreachable");
    }
    return { close };
  });
  installLegendListViewportMetrics();
  installLegendListTestClock();
});
afterEach(() => {
  cleanup();
  restoreLegendListTestClock();
  __setCommGraphCloudSubscriptionOpenerForTests(null);
  __resetCommGraphCloudRegistryForTests();
  useAuthStore.getState().setSignedOut();
  __getOpenEpicRegistryForTests().disposeAll();
  useAgentConversationFocus.getState().focus(NODE.id, null);
  evictChatTabState([SAVED_POSITION_IDENTITY.tileInstanceId]);
  chatMessagesFixture.captureCallbacks = false;
  chatMessagesFixture.drawnRows = 0;
  chatMessagesFixture.readerMoved = null;
  chatMessagesFixture.onListStartVisibleChange = null;
});

describe("agent conversation history states", () => {
  it("draws the pair page without leaving the whole-task loading notice", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 101,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Pair page row",
            originRefId: "receipt-pair",
          }),
        ],
        before: null,
        resumeCursor: pairCursor(101),
      },
    ];
    setup(true, true);
    await reads(1);

    expectBubble("Pair page row");
    expectNotice("");
    expect(screen.queryByText("Loading this task's messages…")).toBeNull();
  });

  it("stays loading until the newest page says there is nothing between them", async () => {
    const newest = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [newest.promise];
    setup(true, true);
    expectNotice("Loading this task's messages…");
    expect(screen.queryByText("Start the conversation")).toBeNull();
    expect(screen.queryByText("Send a message to get started.")).toBeNull();

    await act(async () => {
      newest.resolve(EMPTY_PAGE);
      await newest.promise;
    });

    expectNotice("No messages between them yet.");
  });

  it("reads older pages until a pending landing target arrives", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, "receipt-target");
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest pair row",
            originRefId: "receipt-newest",
          }),
        ],
        before: pairCursor(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: [
          pairEvent({
            id: 99,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Older landing target",
            originRefId: "receipt-target",
          }),
        ],
        before: null,
        resumeCursor: null,
      },
    ];
    setup(true, true);
    await reads(2);

    expect(screen.getByText("Older landing target")).toBeTruthy();
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairCursor(100),
    ]);
  });

  it("reads older pages until a saved free-scrolling anchor arrives", async () => {
    const rowKey = "agent-conversation:host-a:99";
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "free-scrolling",
      anchorMessageId: rowKey,
      anchorRowKey: rowKey,
      anchorIndex: 49,
      offset: -12,
    });
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest saved-position row",
            originRefId: "receipt-newest-saved",
          }),
        ],
        before: pairCursor(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: id === 99 ? CHAT_B : CHAT_A,
            to: id === 99 ? CHAT_A : CHAT_B,
            messageText:
              id === 99 ? "Saved position row" : `Older row ${String(id)}`,
            originRefId:
              id === 99 ? "receipt-saved-target" : `receipt-${String(id)}`,
          });
        }),
        before: pairCursor(50),
        resumeCursor: null,
      },
    ];
    setup(true, true);
    await reads(2);

    expect(screen.getByText("Saved position row")).toBeTruthy();
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairCursor(100),
    ]);
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("does not page backward for a saved following-end position", async () => {
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "following-end",
      anchorMessageId: null,
      anchorRowKey: null,
      anchorIndex: null,
      offset: 0,
    });
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Following-end newest row",
            originRefId: "receipt-following-newest",
          }),
        ],
        before: pairCursor(100),
        resumeCursor: pairCursor(104),
      },
    ];
    // No list to report its start in view: only the saved position could ask.
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await reads(1);

    expect(chatMessagesFixture.drawnRows).toBe(1);
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(pairReadFixture.requests[0]?.before).toBeNull();
    // Older messages left to read are no reason to call the tab loading.
    expectNotice("");
  });

  it("reads only while the cloud vouches for the session, keeping drawn rows", async () => {
    pairReadFixture.pages = [onlyPage("Authorized pair page")];
    setup(true, false);
    expectUnavailable();
    expect(pairReadFixture.requests).toHaveLength(0);

    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await reads(1);
    expectBubble("Authorized pair page");
    expectNotice("");

    act(() => useAuthStore.getState().setSignedOut());
    expectUnavailable();
    expectBubble("Authorized pair page");
  });

  it("keeps loading while the directory is pending, and reads once a host appears", async () => {
    pairReadFixture.pages = [onlyPage("Directory-resolved pair row")];
    configureFeed([], undefined, "host-a", false);
    const { handle, view } = setup(true, true);
    expectNotice("Loading this task's messages…");

    configureFeed([], [], "host-a", false);
    view.rerender(tile(handle));
    expectUnavailable();
    expect(pairReadFixture.requests).toHaveLength(0);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    await reads(1);
    expectBubble("Directory-resolved pair row");
  });

  it("stops saved-anchor paging after the reader moves during an older read", async () => {
    const savedRowKey = "agent-conversation:host-a:49";
    saveChatTabState({
      identity: SAVED_POSITION_IDENTITY,
      mode: "free-scrolling",
      anchorMessageId: savedRowKey,
      anchorRowKey: savedRowKey,
      anchorIndex: 49,
      offset: -12,
    });
    const olderPage = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Newest before saved anchor",
            originRefId: "receipt-saved-move-newest",
          }),
        ],
        before: pairCursor(100),
        resumeCursor: pairCursor(104),
      },
      olderPage.promise,
      {
        result: "page",
        events: [
          pairEvent({
            id: 49,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Page three saved anchor",
            originRefId: "receipt-saved-page-three",
          }),
        ],
        before: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await reads(2);
    const readerMoved = chatMessagesFixture.readerMoved;
    if (readerMoved === null)
      throw new Error("reader movement callback missing");

    act(() => readerMoved());
    await act(async () => {
      olderPage.resolve({
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: CHAT_A,
            to: CHAT_B,
            messageText: `Page two row ${String(id)}`,
            originRefId: `receipt-page-two-${String(id)}`,
          });
        }),
        before: pairCursor(50),
        resumeCursor: null,
      });
      await olderPage.promise;
    });

    expect(pairReadFixture.requests).toHaveLength(2);
    expect(pairReadFixture.requests[1]?.before).toEqual(pairCursor(100));
  });

  it("requests older history when the top stays visible until the relay client returns", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 104,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Top-visible newest row",
            originRefId: "receipt-top-visible-newest",
          }),
        ],
        before: pairCursor(100),
        resumeCursor: pairCursor(104),
      },
      {
        result: "page",
        events: [
          pairEvent({
            id: 99,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Top-visible older row",
            originRefId: "receipt-top-visible-older",
          }),
        ],
        before: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await reads(1);
    expect(chatMessagesFixture.drawnRows).toBe(1);
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));
    const onStartVisibleChange = chatMessagesFixture.onListStartVisibleChange;
    if (onStartVisibleChange === null)
      throw new Error("list-start callback missing");

    act(() => onStartVisibleChange(true));
    expect(pairReadFixture.requests).toHaveLength(1);

    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));
    await reads(2);
    expect(pairReadFixture.requests[1]?.before).toEqual(pairCursor(100));
  });

  it("asks for a pending landing's page again once its relay returns, dropping the late one", async () => {
    useAgentConversationFocus
      .getState()
      .focus(NODE.id, "receipt-pending-target");
    const intermediatePage = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      {
        result: "page",
        events: Array.from({ length: 50 }, (_, index) => {
          const id = 51 + index;
          return pairEvent({
            id,
            from: CHAT_A,
            to: CHAT_B,
            messageText: `Recent row ${String(id)}`,
            originRefId: `receipt-${String(id)}`,
          });
        }),
        before: pairCursor(50),
        resumeCursor: pairCursor(100),
      },
      intermediatePage.promise,
      {
        result: "page",
        events: [
          pairEvent({
            id: 49,
            from: CHAT_B,
            to: CHAT_A,
            messageText: "Older pending landing",
            originRefId: "receipt-pending-target",
          }),
        ],
        before: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await reads(2);

    configureFeed([], undefined, "host-a", false);
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));
    await act(async () => {
      intermediatePage.resolve({
        result: "page",
        events: [
          pairEvent({
            id: 30,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Intermediate pending row",
            originRefId: "receipt-intermediate-pending",
          }),
        ],
        before: pairCursor(25),
        resumeCursor: null,
      });
      await intermediatePage.promise;
    });
    expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
    expect(pairReadFixture.requests).toHaveLength(2);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));

    await reads(3);
    expect(pairReadFixture.requests[2]?.before).toEqual(pairCursor(50));
    expect(screen.queryByTestId("agent-conversation-older")).toBeNull();
  });

  it("shows the first live message after an empty page without reopening", async () => {
    pairReadFixture.pages = [EMPTY_PAGE];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onEvent(liveMessage("First live row")));
    await settleLegendList();

    expectBubble("First live row");
    expectNotice("");
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("draws the messages through the next host when one host's read fails", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["fail", onlyPage("Failover row")];
    setup(true, true);
    await reads(2);

    expectBubble("Failover row");
    expectNotice("");
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
  });

  it("draws the whole feed's messages once every host has failed the pair read", async () => {
    pairReadFixture.pages = ["fail"];
    setup(true, true);
    await reads(1);

    await deliver(await wholeFeed(0), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expectNotice("");
  });

  it("keeps the drawn rows while the whole feed loads after every host's feed has failed", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [onlyPage("Drawn row")];
    setup(true, true);
    await reads(1);
    const first = await openedFeed(0);
    act(() => first.handlers.onStatus("unreachable"));
    const second = await openedFeed(1);
    expect(second.hostId).toBe("host-b");

    act(() => second.handlers.onStatus("unreachable"));
    const whole = await wholeFeed(2);
    await publish();
    expectNotice("Loading this task's messages…");
    expectBubble("Drawn row");

    act(() => {
      whole.handlers.onSnapshot([liveMessage("Whole feed row")], 110, null);
      whole.handlers.onCaughtUp(null, 110);
    });
    await publish();

    expectNotice("");
    expect(screen.getByText("Whole feed row")).toBeTruthy();
    expect(screen.queryByText("Drawn row")).toBeNull();
  });

  it("asks no other host and opens no feed once the cloud forbids the read", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["denied"];
    setup(true, true);
    await reads(1);

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    expect(openerCalls.calls).toHaveLength(0);
  });

  it("stays off the whole feed when the forbidding host leaves after one failed", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = ["fail", "denied"];
    const { handle, view } = setup(true, true);
    await reads(2);
    expectUnavailable();

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));

    expectUnavailable();
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    expect(openerCalls.calls).toHaveLength(0);
  });

  it("follows empty pages without a scroll to the first message", async () => {
    pairReadFixture.pages = [
      emptyPageBefore(300),
      emptyPageBefore(200),
      onlyPage("First message"),
    ];
    setup(true, true);
    await reads(3);

    expectBubble("First message");
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairCursor(300),
      pairCursor(200),
    ]);
  });

  it("follows empty pages without a scroll to the end", async () => {
    const last = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [emptyPageBefore(300), last.promise];
    setup(true, true);
    await reads(2);
    expectNotice("Loading this task's messages…");

    await act(async () => {
      last.resolve(EMPTY_PAGE);
      await last.promise;
    });

    expectNotice("No messages between them yet.");
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("asks no other host after an unavailable answer", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    pairReadFixture.pages = [REFUSED_PAIRS];
    setup(true, true);

    await reads(1);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
  });

  it("shows the whole feed's messages when the cloud refuses the pairs", async () => {
    await deliver(await refusedToFeed(), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expectNotice("");
  });

  it("reads ten chats a side by pages, never opening the whole feed", async () => {
    pairReadFixture.pages = Array.from({ length: 4 }, () =>
      onlyPage("Pair page row"),
    );
    setupWithThreads(9);
    await reads(4);

    const feed = await openedFeed(0);

    expectBubble("Pair page row");
    expect(pairReadFixture.requests).toHaveLength(4);
    // The pair's own tail, from where its pages left it.
    expect(feed.readSinceCursor()).toEqual(pairCursor(101));
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("shows the whole feed's messages for eleven chats a side, sending no pair read", async () => {
    setupWithThreads(10);

    await deliver(await wholeFeed(0), [liveMessage("Whole feed row")]);

    expectBubble("Whole feed row");
    expect(pairReadFixture.requests).toHaveLength(0);
  });

  it("stays on the whole feed when a thread is found later", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    const { handle } = setup(true, true);
    await reads(1);
    const feed = await wholeFeed(0);

    act(() => addThreads(handle, 1));
    await deliver(feed, [
      pairEvent({
        id: 120,
        from: `${CHAT_B}-thread-0`,
        to: CHAT_A,
        messageText: "From the later thread",
        originRefId: "receipt-later-thread",
      }),
    ]);

    expectBubble("From the later thread");
    expect(pairReadFixture.requests).toHaveLength(1);
  });

  it("returns to the empty notice when a reconnecting empty feed goes live", async () => {
    const feed = await refusedToFeed();
    expectNotice("Loading this task's messages…");

    await deliver(feed, []);
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    act(() => feed.handlers.onStatus("live"));
    expectNotice("No messages between them yet.");
  });

  it("keeps caught-up rows visible through relay loss and recovery", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, [liveMessage("Existing row")]);
    expectNotice("");
    expectBubble("Existing row");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expectBubble("Existing row");
    act(() => feed.handlers.onStatus("live"));
    expectNotice("");
    expectBubble("Existing row");
  });

  it("moves from loading through reconnecting and live to caught-up rows", async () => {
    const feed = await refusedToFeed();
    act(() => feed.handlers.onSnapshot([liveMessage("Arriving row")], 1, 1));
    await publish();
    expectNotice("Loading this task's messages…");
    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    act(() => feed.handlers.onStatus("live"));
    expectNotice("Loading this task's messages…");
    act(() => feed.handlers.onCaughtUp(null, 1));
    await publish();
    expectNotice("");
    expectBubble("Arriving row");
  });

  it("shows caught-up rows after an unreachable relay fails over", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    const first = await refusedToFeed();
    act(() => first.handlers.onStatus("unreachable"));
    const failover = await wholeFeed(1);
    expect(failover.hostId).toBe("host-b");
    act(() => failover.handlers.onStatus("live"));
    await deliver(failover, [liveMessage("Failover row")]);

    expectNotice("");
    expectBubble("Failover row");
  });

  it("shows the first live message after an empty catch-up without reopening", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, []);
    expectNotice("No messages between them yet.");

    act(() => feed.handlers.onEvent(liveMessage("First live row")));
    await publish();

    expectNotice("");
    expectBubble("First live row");
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("keeps the generic chat empty state absent while an empty snapshot loads", async () => {
    const feed = await refusedToFeed();
    act(() => feed.handlers.onSnapshot([], 0, 0));
    await publish();

    expectNotice("Loading this task's messages…");
    expect(screen.queryByText("Start the conversation")).toBeNull();
    expect(screen.queryByText("Send a message to get started.")).toBeNull();
  });

  it("moves the whole feed off a pool that cannot relay once a computer can", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    configureFeed([], [], POOL_HOST_ID, false);
    const { handle, view } = setup(true, true);
    await reads(1);
    const pool = await wholeFeed(0);
    expect(pool.hostId).toBe(POOL_HOST_ID);
    act(() => pool.handlers.onStatus("unsupported"));
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    const computer = await wholeFeed(1);
    act(() => computer.handlers.onStatus("live"));
    await deliver(computer, [liveMessage("Recovered row")]);

    expectNotice("");
    expectBubble("Recovered row");
  });

  it("shows unavailable once the whole feed's only computer cannot be reached", async () => {
    const feed = await refusedToFeed();
    await deliver(feed, [liveMessage("Existing row")]);

    act(() => feed.handlers.onStatus("unreachable"));

    expectUnavailable();
    expectBubble("Existing row");
  });

  it("shows unavailable when the whole feed cannot be opened", async () => {
    pairReadFixture.pages = [REFUSED_PAIRS];
    configureFeed([], [], POOL_HOST_ID, true);
    setup(true, true);
    await reads(1);

    expectUnavailable();
  });

  it("moves to another computer's feed when one never comes through, and draws the held row", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    feedConfiguration.teamHostIds = ["host-b"];
    pairReadFixture.pages = [
      ...unevenReads([sent(99, "Placed row")], null),
      ...unevenReads([sent(99, "Placed row")], null),
    ];
    setupWithThreads(9);
    await reads(4);
    const first = await openedFeed(0);
    act(() => first.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expect(screen.queryByText("Held row")).toBeNull();

    await advanceLegendListTime(15_000);
    await reads(8);
    const second = await openedFeed(1);
    expect(second.hostId).toBe("host-b");
    act(() => {
      second.handlers.onStatus("live");
      second.handlers.onCaughtUp(null, 102);
    });
    await settleLegendList();

    expect(screen.getByText("Held row")).toBeTruthy();
    expectNotice("");
  });

  it("says the messages can't be loaded while the only computer's feed reconnects with a row held back", async () => {
    pairReadFixture.pages = unevenReads([sent(99, "Placed row")], null);
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expectNotice("");

    act(() => feed.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(15_000);
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(1);
    act(() => {
      feed.handlers.onStatus("live");
      feed.handlers.onCaughtUp(null, 102);
    });
    await settleLegendList();

    expectNotice("");
    expect(screen.getByText("Held row")).toBeTruthy();
  });

  describe.each([
    {
      loss: "the session loses its verdict",
      lose: () =>
        act(() =>
          useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
        ),
      restore: () =>
        act(() =>
          useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
        ),
    },
    {
      loss: "the last computer is offline, still listed",
      lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed([], ["host-a"], "host-a", false);
        view.rerender(tile(handle));
      },
      restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed(["host-a"], ["host-a"], "host-a", false);
        view.rerender(tile(handle));
      },
    },
    {
      loss: "the last computer is removed",
      lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed([], [], "host-a", false);
        view.rerender(tile(handle));
      },
      restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed(["host-a"], ["host-a"], "host-a", false);
        view.rerender(tile(handle));
      },
    },
  ])("once $loss", ({ lose, restore }) => {
    it("draws what the task's shared feed holds in a tab opened then", async () => {
      await holdInSharedFeed([sent(50, "Shared row")]);
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);

      view.rerender(tile(handle));
      await settleLegendList();

      expect(screen.getByText("Shared row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(0);
    });

    it("draws the shared feed's older message beside the newest page", async () => {
      await holdInSharedFeed([sent(50, "Shared row")]);
      pairReadFixture.pages = [onlyPage("Page row")];
      const { handle, view } = setup(true, true);
      await reads(1);
      expect(screen.queryByText("Shared row")).toBeNull();

      lose(handle, view);
      await settleLegendList();

      expect(screen.getByText("Shared row")).toBeTruthy();
      expect(screen.getByText("Page row")).toBeTruthy();
    });

    it("keeps a page row the shared feed has stood past while nobody can be asked", async () => {
      await holdInSharedFeed([sent(101, "Page row")]);
      pairReadFixture.pages = [
        pageAt([sent(60, "Older page row"), sent(101, "Page row")], 101),
      ];
      const { handle, view } = setup(true, true);
      await reads(1);
      expect(screen.getByText("Older page row")).toBeTruthy();

      lose(handle, view);
      await settleLegendList();

      expect(screen.getByText("Older page row")).toBeTruthy();
      expect(screen.getByText("Page row")).toBeTruthy();
    });

    it("reads the pages once it returns, over a shared feed that is reconnecting", async () => {
      const shared = await claimSharedFeed([sent(50, "Shared row")]);
      act(() => shared.request.handlers.onStatus("reconnecting"));
      await publish();
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);
      view.rerender(tile(handle));
      await settleLegendList();
      expectUnavailable();
      expect(screen.getByText("Shared row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(0);
      expect(openerCalls.calls).toHaveLength(0);

      pairReadFixture.pages = [onlyPage("Newer row")];
      restore(handle, view);
      await reads(1);
      const feed = await openedFeed(0);

      expect(screen.getByText("Newer row")).toBeTruthy();
      expect(feed.readSinceCursor()).toEqual(pairCursor(101));
      expect(openerCalls.calls).toHaveLength(1);
    });

    it("draws the messages of a shared feed made after the tab was drawn", async () => {
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);
      view.rerender(tile(handle));
      await settleLegendList();
      expect(screen.queryByText("Shared row")).toBeNull();

      await holdInSharedFeed([sent(50, "Shared row")]);
      await settleLegendList();

      expect(screen.getByText("Shared row")).toBeTruthy();
    });

    it("keeps the reader's row in place while nobody can be asked and once one can", async () => {
      const rows = Array.from({ length: 40 }, (_, index) =>
        sent(60 + index, `Row ${String(60 + index)}`),
      );
      pairReadFixture.pages = [pageAt(rows, 99)];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      readUpFrom("Row 99", 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      lose(handle, view);
      await settleLegendList();
      expect(rowTop("Row 89")).toBe(top);

      restore(handle, view);
      const back = await openedFeed(1);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
      expect(back.readSinceCursor()).toEqual(pairCursor(99));
      expect(pairReadFixture.requests).toHaveLength(1);
    });
  });

  it("draws a message the shared feed brings after the session is lost", async () => {
    await holdInSharedFeed([sent(101, "Page row")]);
    pairReadFixture.pages = [onlyPage("Page row")];
    setup(true, true);
    await reads(1);
    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    await settleLegendList();
    expect(screen.queryByText("Later row")).toBeNull();

    await holdInSharedFeed([sent(150, "Later row")]);
    await settleLegendList();

    expect(screen.getByText("Later row")).toBeTruthy();
  });

  it("hides the drawn rows once the cloud forbids the feed, keeping a team environment's", async () => {
    armFixture.events = [sent(60, "Environment row")];
    pairReadFixture.pages = [onlyPage("Page row")];
    const { handle } = setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    expect(screen.getByText("Page row")).toBeTruthy();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();
    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.getByText("Environment row")).toBeTruthy();
    expectNotice(UNAVAILABLE_NOTICE);

    act(() => addThreads(handle, 1));
    await settleLegendList();

    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.getByText("Environment row")).toBeTruthy();
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("draws nothing the shared feed holds after a denial, also once the verdict is lost", async () => {
    await holdInSharedFeed([sent(50, "Shared row")]);
    pairReadFixture.pages = ["denied"];
    setup(true, true);
    await reads(1);

    act(() => useAuthStore.getState().setSignedOut());
    await settleLegendList();

    expect(screen.queryByText("Shared row")).toBeNull();
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(0);
  });

  /**
   * The tab's pages drew row `id` and `others`, and an older read handed them
   * over.
   */
  async function handedOver(
    id: number,
    others: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  ): Promise<{
    readonly whole: CommGraphCloudSubscriptionRequest;
    readonly handle: OpenEpicStoreHandle;
    readonly view: RenderResult;
  }> {
    pairReadFixture.pages = [
      {
        ...pageAt([sent(id, "Handed row"), ...others], id),
        before: pairCursor(2),
      },
      REFUSED_PAIRS,
    ];
    const { handle, view } = setup(true, true);
    // The list reports its start in view once it has settled.
    await reads(1);
    await reads(2);
    const whole = await wholeFeed(1);
    await publish();
    expect(screen.getByText("Handed row")).toBeTruthy();
    return { whole, handle, view };
  }
  async function catchUp(
    feed: CommGraphCloudSubscriptionRequest,
    head: number,
  ): Promise<void> {
    act(() => feed.handlers.onCaughtUp(null, head));
    await publish();
  }

  it("drops a handed-over row below a deletion boundary before any catch-up", async () => {
    const { whole } = await handedOver(6, [sent(12, "Later row")]);

    act(() => whole.handlers.onSnapshot([], 9, 7));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
    expect(screen.getByText("Later row")).toBeTruthy();
  });

  it("drops a handed-over row the feed has come past without, for good", async () => {
    const { whole } = await handedOver(8, []);

    await catchUp(whole, 9);
    expect(screen.queryByText("Handed row")).toBeNull();
    act(() => whole.handlers.onStatus("reconnecting"));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  it("keeps a handed-over row until the feed has come past it", async () => {
    const { whole } = await handedOver(12, []);

    await catchUp(whole, 9);
    expect(screen.getByText("Handed row")).toBeTruthy();
    await catchUp(whole, 12);

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  it("follows empty pages only once the tab is shown", async () => {
    pairReadFixture.pages = [emptyPageBefore(300), onlyPage("First message")];
    const handle = openTask(true);
    const view = render(tabTile(handle, false));
    await reads(1);
    expect(pairReadFixture.requests).toHaveLength(1);

    view.rerender(tabTile(handle, true));
    await reads(2);

    expectBubble("First message");
  });

  it("asks for no older page while the replay can still bring the first row", async () => {
    pairReadFixture.pages = unevenReads([], pairCursor(50));
    // No list to report its start in view: only a missing message could ask.
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expect(pairReadFixture.requests).toHaveLength(4);
    expectNotice("Loading this task's messages…");

    await catchUp(feed, 102);

    expect(chatMessagesFixture.drawnRows).toBe(1);
    expect(pairReadFixture.requests).toHaveLength(4);
  });

  it("asks for an older page for a reader at the top while the replay runs", async () => {
    pairReadFixture.pages = unevenReads(
      [sent(99, "Placed row")],
      pairCursor(50),
    );
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    await openedFeed(0);
    const onStartVisibleChange = chatMessagesFixture.onListStartVisibleChange;
    if (onStartVisibleChange === null)
      throw new Error("list-start callback missing");

    act(() => onStartVisibleChange(true));
    await reads(5);

    expect(pairReadFixture.requests[4]?.before).toEqual(pairCursor(50));
  });

  it("asks for no older page for a landing the replay holds back, until it stalls", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, "receipt-102");
    pairReadFixture.pages = unevenReads(
      [sent(99, "Placed row")],
      pairCursor(50),
    );
    chatMessagesFixture.captureCallbacks = true;
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    expect(pairReadFixture.requests).toHaveLength(4);

    act(() => feed.handlers.onStatus("reconnecting"));
    await reads(5);

    expect(pairReadFixture.requests[4]?.before).toEqual(pairCursor(50));
  });

  /** A pair tab with its feed open and an older page still out. */
  async function olderPageOut() {
    await holdInSharedFeed([sent(50, "Shared row")]);
    const older = deferred<PairReadAnswerFixture>();
    pairReadFixture.pages = [
      { ...pageAt([sent(101, "Page row")], 101), before: pairCursor(100) },
      older.promise,
    ];
    setup(true, true);
    // The list reports its start in view once it has settled.
    await reads(1);
    await reads(2);
    const feed = await openedFeed(0);
    return { older, feed };
  }
  function expectNoViewerMessages(): void {
    expect(screen.queryByText("Page row")).toBeNull();
    expect(screen.queryByText("Shared row")).toBeNull();
    expectUnavailable();
  }

  it.each(["the page's answer", "the feed's denial"] as const)(
    "is denied when a page answers unavailable and the feed reports a denial together, %s first",
    async (first) => {
      const { older, feed } = await olderPageOut();

      await act(async () => {
        if (first === "the feed's denial") feed.handlers.onStatus("denied");
        older.resolve(REFUSED_PAIRS);
        // The answer is acted on here, before React draws what it says.
        await vi.advanceTimersByTimeAsync(0);
        if (first === "the page's answer") feed.handlers.onStatus("denied");
      });
      await settleLegendList();

      expectNoViewerMessages();
    },
  );

  it("does not hear a denial from a feed whose turn is over", async () => {
    const { older, feed } = await olderPageOut();
    await act(async () => {
      older.resolve(REFUSED_PAIRS);
      await older.promise;
    });
    await openedFeed(1);
    expect(screen.getByText("Page row")).toBeTruthy();

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("says the messages can't be loaded while the only computer's feed reconnects, however long, and keeps its relay", async () => {
    pairReadFixture.pages = [
      pageAt([sent(99, "Placed row")], 100),
      pageAt([], 100),
      pageAt([], 100),
      pageAt([], 100),
    ];
    setupWithThreads(9);
    await reads(4);
    const feed = await openedFeed(0);
    await catchUp(feed, 100);
    expectNotice("");

    act(() => feed.handlers.onStatus("reconnecting"));
    expectUnavailable();
    expect(screen.getByText("Placed row")).toBeTruthy();
    await advanceLegendListTime(60_000);

    expect(openerCalls.calls).toHaveLength(1);
    expect(pairReadFixture.requests).toHaveLength(4);
    act(() => feed.handlers.onStatus("live"));
    expectNotice("");
  });

  function twoComputers(): void {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
  }

  it("gives each of two computers 15 seconds while its feed reconnects, pages and all", async () => {
    twoComputers();
    pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
    setup(true, true);
    await reads(1);
    const first = await openedFeed(0);

    act(() => first.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(14_999);
    expect(openerCalls.calls).toHaveLength(1);
    await advanceLegendListTime(1);
    const second = await openedFeed(1);
    expect(second.readSinceCursor()).toEqual(pairCursor(101));
    act(() => second.handlers.onStatus("reconnecting"));
    await advanceLegendListTime(15_000);
    const third = await openedFeed(2);

    expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
      "host-a",
      "host-b",
      "host-a",
    ]);
    expect(third.readSinceCursor()).toEqual(pairCursor(101));
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
    expect(screen.getByText("Page row")).toBeTruthy();
  });

  it("keeps its computer once the tab is hidden while the feed reconnects", async () => {
    twoComputers();
    pairReadFixture.pages = [onlyPage("Page row")];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    const feed = await openedFeed(0);
    act(() => feed.handlers.onStatus("reconnecting"));

    view.rerender(tabTile(handle, false));
    await advanceLegendListTime(60_000);

    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);
  });

  /** The tile's list of computers is now `hostIds`. */
  function relist(
    handle: OpenEpicStoreHandle,
    view: RenderResult,
    hostIds: ReadonlyArray<string>,
  ): void {
    configureFeed(hostIds, hostIds, "host-a", false);
    view.rerender(tile(handle));
  }
  async function failRead(read: Deferred<PairReadPageFixture>): Promise<void> {
    await act(async () => {
      read.reject(new Error("pair read unavailable"));
      await expect(read.promise).rejects.toThrow();
    });
  }

  it("asks a computer that left and came back again, once, after the other fails", async () => {
    twoComputers();
    const fromB = deferred<PairReadPageFixture>();
    const fromA = deferred<PairReadPageFixture>();
    pairReadFixture.pages = ["fail", fromB.promise, fromA.promise];
    const { handle, view } = setup(true, true);
    await reads(2);

    relist(handle, view, ["host-b"]);
    relist(handle, view, ["host-a", "host-b"]);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    await failRead(fromB);
    await reads(3);
    expectNotice("Loading this task's messages…");
    expect(openerCalls.calls).toHaveLength(0);
    await failRead(fromA);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b", "host-a"]);
  });

  it("asks both computers once more when each has left and come back, and then stops", async () => {
    twoComputers();
    const firstFromB = deferred<PairReadPageFixture>();
    const fromA = deferred<PairReadPageFixture>();
    const secondFromB = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      "fail",
      firstFromB.promise,
      fromA.promise,
      secondFromB.promise,
    ];
    const { handle, view } = setup(true, true);
    await reads(2);

    relist(handle, view, ["host-b"]);
    relist(handle, view, ["host-a", "host-b"]);
    relist(handle, view, ["host-a"]);
    await reads(3);
    relist(handle, view, ["host-a", "host-b"]);
    // What the turn that is over still says is not heard.
    await failRead(firstFromB);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b", "host-a"]);
    expect(openerCalls.calls).toHaveLength(0);
    await failRead(fromA);
    await reads(4);
    await failRead(secondFromB);
    await openedFeed(0);

    expect(pairReadFixture.askedHosts).toEqual([
      "host-a",
      "host-b",
      "host-a",
      "host-b",
    ]);
    expect(openerCalls.calls).toHaveLength(1);
  });

  describe.each([
    {
      opened: "at an older message",
      prepare: () => {
        useAgentConversationFocus.getState().focus(NODE.id, "receipt-7");
      },
      reach: () => undefined,
    },
    {
      opened: "at a saved place",
      prepare: () => {
        const rowKey = "agent-conversation:host-a:7";
        saveChatTabState({
          identity: SAVED_POSITION_IDENTITY,
          mode: "free-scrolling",
          anchorMessageId: rowKey,
          anchorRowKey: rowKey,
          anchorIndex: 0,
          offset: 0,
        });
      },
      reach: () => undefined,
    },
    {
      opened: "with the reader at the top",
      prepare: () => undefined,
      reach: () => {
        act(() => chatMessagesFixture.onListStartVisibleChange?.(true));
      },
    },
  ])("a tab $opened, hidden while a page is out", ({ prepare, reach }) => {
    it("asks for nothing more while hidden, and then reads on from that page", async () => {
      prepare();
      const older = deferred<PairReadPageFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(104, "Newest row")], 104), before: pairCursor(100) },
        older.promise,
        onlyPage("Newest row"),
      ];
      chatMessagesFixture.captureCallbacks = true;
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      reach();
      await reads(2);

      view.rerender(tabTile(handle, false));
      await act(async () => {
        older.resolve(emptyPageBefore(80));
        await older.promise;
      });
      await settleLegendList();
      expect(pairReadFixture.requests).toHaveLength(2);

      view.rerender(tabTile(handle, true));
      await reads(3);

      expect(pairReadFixture.requests[2]?.before).toEqual(pairCursor(80));
    });
  });

  it("has no relay while hidden with nothing out", async () => {
    pairReadFixture.pages = [onlyPage("Page row"), onlyPage("Page row")];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    view.rerender(tabTile(handle, false));

    configureFeed(["host-b"], ["host-b"], "host-a", false);
    // Another feed, so its turn shows as a read.
    feedConfiguration.teamHostIds = ["host-b"];
    view.rerender(tabTile(handle, false));
    await settleLegendList();
    expect(pairReadFixture.askedHosts).toEqual(["host-a"]);

    view.rerender(tabTile(handle, true));
    await reads(2);
    expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
  });

  it("drops a handed-over row once a newer version has come without it", async () => {
    const { whole } = await handedOver(8, []);

    act(() => whole.handlers.onSnapshot([sent(9, "Newer row")], 9, null));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
    expect(screen.getByText("Newer row")).toBeTruthy();
  });

  it("keeps a handed-over row while its own version is still coming", async () => {
    const { whole } = await handedOver(9, []);

    act(() =>
      whole.handlers.onEvent({
        ...sent(11, "Same version row"),
        ingestVersion: 9,
      }),
    );
    await publish();
    expect(screen.getByText("Handed row")).toBeTruthy();
    act(() => whole.handlers.onEvent(sent(12, "Next version row")));
    await publish();

    expect(screen.queryByText("Handed row")).toBeNull();
  });

  /** Forty messages, `Row 60` to `Row 99`: more than the list shows. */
  const MANY_ROWS = Array.from({ length: 40 }, (_, index) =>
    sent(60 + index, `Row ${String(60 + index)}`),
  );

  it("keeps a reader's row in a team environment's messages when the cloud forbids the feed", async () => {
    armFixture.events = MANY_ROWS;
    pairReadFixture.pages = [onlyPage("Page row")];
    setup(true, true);
    await reads(1);
    const feed = await openedFeed(0);
    readUpFrom("Page row", 900);
    await settleLegendList();
    const top = rowTop("Row 89");

    act(() => feed.handlers.onStatus("denied"));
    await settleLegendList();

    expect(screen.queryByText("Page row")).toBeNull();
    expect(rowTop("Row 89")).toBe(top);
  });

  it.each([
    {
      from: "the pair's pages",
      arm: [],
      page: () => pageAt(MANY_ROWS, 99),
      last: "Row 99",
    },
    {
      from: "a team environment",
      arm: MANY_ROWS,
      page: () => onlyPage("Page row"),
      last: "Page row",
    },
  ])(
    "keeps the reader's row among messages from $from when a thread is found later, with one feed for each read",
    async ({ arm, page, last }) => {
      armFixture.events = arm;
      pairReadFixture.pages = [page(), page()];
      const { handle } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      readUpFrom(last, 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      act(() => addThreads(handle, 1));
      await reads(2);
      await openedFeed(1);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
      expect(openerCalls.calls).toHaveLength(2);
    },
  );

  it("reads back to the reader's row on an older page when a thread is found later", async () => {
    const newest: PairReadPageFixture = {
      ...pageAt(MANY_ROWS, 99),
      before: pairCursor(60),
    };
    const older = pageAt(
      Array.from({ length: 40 }, (_, index) =>
        sent(20 + index, `Row ${String(20 + index)}`),
      ),
      99,
    );
    pairReadFixture.pages = [newest, older, newest, older];
    const { handle } = setup(true, true);
    await reads(1);
    await openedFeed(0);
    // To the top, which asks for the older page, then on into its rows.
    readUpFrom("Row 99", 3000);
    await settleLegendList();
    await reads(2);
    readUpFrom("Row 60", 900);
    await settleLegendList();
    const top = rowTop("Row 50");

    act(() => addThreads(handle, 1));
    await reads(4);
    await settleLegendList();

    expect(rowTop("Row 50")).toBe(top);
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairCursor(60),
      null,
      pairCursor(60),
    ]);
  });

  it.each([
    { beside: "nothing else", arm: [] },
    {
      beside: "a team environment's message",
      arm: [sent(10, "Environment row")],
    },
  ])(
    "keeps the reader's row from before the first page, with $beside in the tab",
    async ({ arm }) => {
      armFixture.events = arm;
      await holdInSharedFeed(MANY_ROWS);
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT);
      const handle = openTask(true);
      render(tile(handle));
      await settleLegendList();
      readUpFrom("Row 99", 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      pairReadFixture.pages = [pageAt(MANY_ROWS, 99)];
      act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
      await reads(1);
      await openedFeed(0);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
    },
  );

  it("stays loading over a team environment's message until the first page is in", async () => {
    armFixture.events = [sent(10, "Environment row")];
    pairReadFixture.pages = [deferred<PairReadPageFixture>().promise];
    setup(true, true);
    await reads(1);

    expect(screen.getByText("Environment row")).toBeTruthy();
    expectNotice("Loading this task's messages…");
  });

  it("drops a first page still out when the session is lost, and asks again once it is back", async () => {
    const first = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [first.promise, onlyPage("Page row")];
    setup(true, true);
    await reads(1);

    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    await act(async () => {
      first.resolve(pageAt([sent(60, "Late row")], 60));
      await first.promise;
    });
    await settleLegendList();
    expect(screen.queryByText("Late row")).toBeNull();
    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await reads(2);

    expect(screen.getByText("Page row")).toBeTruthy();
    expect(screen.queryByText("Late row")).toBeNull();
  });

  describe("a turn that is over, before the tab is drawn again", () => {
    /** Two computers, an older page out with A, whose feed is open. */
    async function olderPageOutWithA() {
      twoComputers();
      const older = deferred<PairReadAnswerFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(101, "Page row")], 101), before: pairCursor(100) },
        older.promise,
        deferred<PairReadAnswerFixture>().promise,
      ];
      setup(true, true);
      await reads(1);
      await reads(2);
      const first = await openedFeed(0);
      return { older, first };
    }

    it.each([
      {
        name: "rows",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.resolve({ ...pageAt([sent(60, "Late row")], 101) });
        },
      },
      {
        name: "a rejection",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.reject(new Error("pair read unavailable"));
        },
      },
      {
        name: "unavailable",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.resolve(REFUSED_PAIRS);
        },
      },
      {
        name: "a denial",
        arrive: (held: Deferred<PairReadAnswerFixture>) => {
          held.reject(forbidden());
        },
      },
    ])(
      "stays on its pages when A then answers its older page with $name",
      async ({ arrive }) => {
        const { older, first } = await olderPageOutWithA();

        await act(async () => {
          first.handlers.onStatus("unreachable");
          arrive(older);
          await vi.advanceTimersByTimeAsync(0);
        });
        await reads(3);
        await openedFeed(1);

        expect(screen.getByText("Page row")).toBeTruthy();
        expect(screen.queryByText("Late row")).toBeNull();
        expectNotice("");
        expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
          "host-a",
          "host-b",
        ]);
        expect(pairReadFixture.askedHosts).toEqual([
          "host-a",
          "host-a",
          "host-b",
        ]);
      },
    );

    it("stops A's request and closes A's feed in the call that ends the turn, once", async () => {
      const { first } = await olderPageOutWithA();

      act(() => {
        first.handlers.onStatus("unreachable");
        expect(pairReadFixture.signals[1]?.aborted).toBe(true);
        expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
      });
      await reads(3);

      expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
    });

    it("closes a feed that ends its turn while it is being opened, once", async () => {
      twoComputers();
      feedConfiguration.endsAsOpened = "host-a";
      pairReadFixture.pages = [onlyPage("Page row")];
      setup(true, true);
      await reads(1);
      await openedFeed(1);
      await settleLegendList();

      expect(openerCalls.calls.map((call) => call.hostId)).toEqual([
        "host-a",
        "host-b",
      ]);
      expect(openerCalls.closes[0]).toHaveBeenCalledTimes(1);
      expect(openerCalls.closes[1]).not.toHaveBeenCalled();
    });

    /** What A's feed still says, from the call that ended its turn on. */
    function lastWords(first: CommGraphCloudSubscriptionRequest): void {
      act(() => {
        first.handlers.onStatus("unreachable");
        first.handlers.onEvent(sent(120, "Late row"));
        first.handlers.onSnapshot([sent(121, "Later row")], 130, 110);
        first.handlers.onCaughtUp(pairCursor(130), 130);
        first.handlers.onStatus("denied");
      });
    }

    function expectNothingOfThem(): void {
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Late row")).toBeNull();
      expect(screen.queryByText("Later row")).toBeNull();
      expectNotice("");
    }

    it("applies nothing A's feed still says, and leaves the cursor of the feed B shares", async () => {
      twoComputers();
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
      setup(true, true);
      await reads(1);

      lastWords(await openedFeed(0));
      const second = await openedFeed(1);
      await publish();

      expectNothingOfThem();
      expect(second.readSinceCursor()).toEqual(pairCursor(101));
    });

    it("applies nothing A's feed still says to the feed of B, a team's", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      pairReadFixture.pages = [
        pageAt([sent(101, "Page row")], 101),
        pageAt([sent(102, "Team row")], 102),
      ];
      setup(true, true);
      await reads(1);

      lastWords(await openedFeed(0));
      await reads(2);
      const second = await openedFeed(1);
      await publish();

      expectNothingOfThem();
      expect(screen.getByText("Team row")).toBeTruthy();
      expect(second.readSinceCursor()).toEqual(pairCursor(102));
    });
  });

  describe("a refusal by a computer that is not the person's own", () => {
    /** The computers are now `hostIds`, A the person's and the rest a team's. */
    function list(
      handle: OpenEpicStoreHandle,
      view: RenderResult,
      hostIds: ReadonlyArray<string>,
    ): void {
      configureFeed(hostIds, hostIds, "host-a", false);
      feedConfiguration.teamHostIds = ["host-b", "host-c"];
      view.rerender(tile(handle));
    }

    /** The pair's first page in from A, the person's, its feed open. */
    async function readFromA(queued: ReadonlyArray<PairReadQueued>) {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b", "host-c"];
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101), ...queued];
      const rendered = setup(true, true);
      await reads(1);
      await openedFeed(0);
      return rendered;
    }

    it("on a page read, passes over the team's computer and goes on from the person's own place", async () => {
      const fromC = deferred<PairReadPageFixture>();
      const { handle, view } = await readFromA(["denied", fromC.promise]);

      list(handle, view, ["host-b", "host-c"]);
      await reads(3);
      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("");
      list(handle, view, ["host-a", "host-b", "host-c"]);
      await failRead(fromC);
      const back = await openedFeed(1);

      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-b",
        "host-c",
      ]);
      expect(screen.getByText("Page row")).toBeTruthy();
    });

    it("on a live feed, passes over the team's computer and goes on from the person's own place", async () => {
      const { handle, view } = await readFromA([
        pageAt([sent(102, "Team row")], 102),
      ]);

      list(handle, view, ["host-b", "host-c"]);
      await reads(2);
      const refusing = await openedFeed(1);
      expect(refusing.hostId).toBe("host-b");
      act(() => refusing.handlers.onStatus("denied"));
      const next = await openedFeed(2);
      expect(next.hostId).toBe("host-c");
      await publish();
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.getByText("Team row")).toBeTruthy();
      expectNotice("");
      list(handle, view, ["host-a", "host-b", "host-c"]);
      act(() => next.handlers.onStatus("unreachable"));
      const back = await openedFeed(3);

      expect(back.hostId).toBe("host-a");
      expect(back.readSinceCursor()).toEqual(pairCursor(101));
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    });

    it("on a page read, with no other computer left, goes to the whole feed with its rows", async () => {
      const { handle, view } = await readFromA(["denied"]);

      list(handle, view, ["host-b"]);
      await reads(2);
      const whole = await wholeFeed(1);
      await publish();

      expect(whole.hostId).toBe("host-b");
      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("Loading this task's messages…");
    });

    it("on a live feed, with no other computer left, goes to the whole feed with its rows", async () => {
      const { handle, view } = await readFromA([
        pageAt([sent(102, "Team row")], 102),
      ]);

      list(handle, view, ["host-b"]);
      await reads(2);
      const refusing = await openedFeed(1);
      act(() => refusing.handlers.onStatus("denied"));
      await wholeFeed(2);
      await publish();

      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.getByText("Team row")).toBeTruthy();
      expectNotice("Loading this task's messages…");
    });

    it("passes over a computer whose owner is not known", async () => {
      twoComputers();
      feedConfiguration.unownedHostIds = ["host-a"];
      pairReadFixture.pages = ["denied", onlyPage("Page row")];
      setup(true, true);
      await reads(2);

      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("");
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-b"]);
    });
  });

  describe("an older page on its way when its computer fails", () => {
    /** The reader is at the top of a one-row list, its older page out with A. */
    async function outWithA() {
      twoComputers();
      const older = deferred<PairReadPageFixture>();
      pairReadFixture.pages = [
        { ...pageAt([sent(101, "Page row")], 101), before: pairCursor(100) },
        older.promise,
        deferred<PairReadPageFixture>().promise,
      ];
      const handle = openTask(true);
      const view = render(tabTile(handle, true));
      await reads(1);
      await reads(2);
      return { older, handle, view };
    }

    function expectAskedOfBOnce(): void {
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-b",
      ]);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    }

    it("is asked of the next computer by the list, once, with no scroll", async () => {
      const { older } = await outWithA();

      await failRead(older);
      await reads(3);
      await advanceLegendListTime(60_000);

      expectAskedOfBOnce();
    });

    it("is asked of no computer while the tab is hidden, and once when it is shown", async () => {
      const { older, handle, view } = await outWithA();
      view.rerender(tabTile(handle, false));

      await failRead(older);
      await advanceLegendListTime(60_000);
      expect(pairReadFixture.askedHosts).toEqual(["host-a", "host-a"]);
      view.rerender(tabTile(handle, true));
      await reads(3);
      await advanceLegendListTime(60_000);

      // B was asked nothing: a relay taken up again starts from the tab's
      // own computer.
      expect(pairReadFixture.askedHosts).toEqual([
        "host-a",
        "host-a",
        "host-a",
      ]);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    });

    it("is not asked again while hidden when the client goes and comes back, and once when shown", async () => {
      const { handle, view } = await outWithA();
      view.rerender(tabTile(handle, false));

      pairReadFixture.clientAvailable = false;
      view.rerender(tabTile(handle, false));
      await settleLegendList();
      pairReadFixture.clientAvailable = true;
      view.rerender(tabTile(handle, false));
      await advanceLegendListTime(60_000);
      expect(pairReadFixture.requests).toHaveLength(2);
      view.rerender(tabTile(handle, true));
      await reads(3);
      await advanceLegendListTime(60_000);

      expect(pairReadFixture.requests).toHaveLength(3);
      expect(pairReadFixture.requests[2]).toEqual(pairReadFixture.requests[1]);
    });
  });

  it("draws no frame of the notice when a hidden tab is shown again", async () => {
    pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
    const handle = openTask(true);
    const view = render(tabTile(handle, true));
    await reads(1);
    await openedFeed(0);
    view.rerender(tabTile(handle, false));
    // A computer joins meanwhile, and the relay, which has none while the tab
    // is hidden, says how it stands.
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    view.rerender(tabTile(handle, false));
    await settleLegendList();
    // What it holds now is what its first frame shows.
    expect(view.container.textContent).not.toContain(UNAVAILABLE_NOTICE);
    const records: MutationRecord[] = [];
    const changes = new MutationObserver((delivered) => {
      records.push(...delivered);
    });
    changes.observe(view.container, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
    });

    view.rerender(tabTile(handle, true));
    await openedFeed(1);
    await settleLegendList();

    // Every text the tab has drawn since, also one it has replaced.
    records.push(...changes.takeRecords());
    const drawn = records.flatMap((record) => [
      record.oldValue,
      ...[...record.addedNodes].map((node) => node.textContent),
    ]);
    changes.disconnect();
    expect(drawn.filter((text) => text?.includes(UNAVAILABLE_NOTICE))).toEqual(
      [],
    );
    expectNotice("");
  });

  describe("sides that change after the tab has read", () => {
    /** A page shown, a thread found, and the read for the new sides out. */
    async function replacementOut() {
      const replacement = deferred<PairReadAnswerFixture>();
      pairReadFixture.pages = [
        pageAt([sent(101, "Page row")], 101),
        replacement.promise,
      ];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      act(() => addThreads(handle, 1));
      await reads(2);
      return { replacement, handle, view };
    }

    interface Loss {
      readonly replacement: Deferred<PairReadAnswerFixture>;
      readonly handle: OpenEpicStoreHandle;
      readonly view: RenderResult;
    }

    it.each([
      {
        how: "the session is lost",
        fail: () => {
          act(() =>
            useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
          );
          act(() =>
            useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
          );
          return Promise.resolve();
        },
      },
      {
        how: "the last computer goes",
        fail: ({ handle, view }: Loss) => {
          relist(handle, view, []);
          relist(handle, view, ["host-a"]);
          return Promise.resolve();
        },
      },
    ])(
      "asks for the new sides' page again when $how and comes back",
      async ({ fail }) => {
        const loss = await replacementOut();
        pairReadFixture.pages = [onlyPage("Page row")];

        await fail(loss);
        await reads(3);

        expect(screen.getByText("Page row")).toBeTruthy();
        expectNotice("");
        expect(pairReadFixture.requests[2]?.before).toBeNull();
        // The page's own feed, and never the whole one.
        const tail = await openedFeed(1);
        expect(tail.readSinceCursor()).toEqual(pairCursor(101));
        expect(openerCalls.calls).toHaveLength(2);
      },
    );

    it.each([
      {
        how: "every computer fails",
        fail: async ({ replacement }: Loss) => {
          await act(async () => {
            replacement.reject(new Error("pair read unavailable"));
            await expect(replacement.promise).rejects.toThrow();
          });
        },
      },
      {
        how: "the cloud answers unavailable",
        fail: async ({ replacement }: Loss) => {
          await act(async () => {
            replacement.resolve(REFUSED_PAIRS);
            await replacement.promise;
          });
        },
      },
    ])(
      "goes to the whole feed with what it showed when $how",
      async ({ fail }) => {
        const loss = await replacementOut();

        await fail(loss);
        await wholeFeed(1);
        await publish();

        expect(screen.getByText("Page row")).toBeTruthy();
        expectNotice("Loading this task's messages…");
        expect(pairReadFixture.requests).toHaveLength(2);
      },
    );

    it("goes to the whole feed with what it showed when the new sides are too many chats", async () => {
      pairReadFixture.pages = [pageAt([sent(101, "Page row")], 101)];
      const { handle } = setup(true, true);
      await reads(1);
      await openedFeed(0);

      act(() => addThreads(handle, 10));
      await wholeFeed(1);
      await publish();

      expect(screen.getByText("Page row")).toBeTruthy();
      expectNotice("Loading this task's messages…");
      expect(pairReadFixture.requests).toHaveLength(1);
    });

    it("waits still, in a tab that never read a page, when the session is lost", async () => {
      pairReadFixture.pages = [
        deferred<PairReadPageFixture>().promise,
        deferred<PairReadPageFixture>().promise,
        onlyPage("Page row"),
      ];
      const { handle } = setup(true, true);
      await reads(1);
      act(() => addThreads(handle, 1));
      await reads(2);

      act(() =>
        useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
      );
      act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
      await reads(3);

      expect(screen.getByText("Page row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(3);
    });
  });

  describe("a tab that has nobody to ask for a while", () => {
    /** Forty messages, `Row 60` to `Row 99`, with older ones left to read. */
    const rows = Array.from({ length: 40 }, (_, index) =>
      sent(60 + index, `Row ${String(60 + index)}`),
    );
    const firstPage: PairReadPageFixture = {
      ...pageAt(rows, 99),
      before: pairCursor(50),
    };
    /** A message only the whole feed holds: shown while it is what is read. */
    const wholeRow = sent(120, "Whole row");

    /** The first page in, its feed open and one live message past it. */
    async function pagesOpen() {
      pairReadFixture.pages = [firstPage];
      const { handle, view } = setup(true, true);
      await reads(1);
      const feed = await openedFeed(0);
      act(() => feed.handlers.onEvent(liveMessage("Live row")));
      await publish();
      expect(screen.getByText("Live row")).toBeTruthy();
      return { handle, view, feed };
    }

    /** The whole feed, the second stream of the tile, holding `wholeRow`. */
    async function wholeShown(): Promise<void> {
      await catchUpWith(await wholeFeed(1), [wholeRow], 120);
      expect(screen.getByText("Whole row")).toBeTruthy();
    }

    /** Every computer has failed, and the whole feed is shown. */
    async function allFailed() {
      const opened = await pagesOpen();
      act(() => opened.feed.handlers.onStatus("unreachable"));
      await wholeShown();
      return opened;
    }

    /** Each stream the tile opened: how far it has got, and whether it is open. */
    function streams() {
      return openerCalls.calls.map((call, index) => ({
        from: call.readSinceCursor()?.ingestVersion ?? null,
        open: vi.mocked(openerCalls.closes[index]).mock.calls.length === 0,
      }));
    }

    /**
     * The pages again: the `index`th stream is the only one left open, and goes
     * on from where the tab's own feed had got to.
     */
    async function expectPagesAgain(index: number): Promise<void> {
      const back = await openedFeed(index);
      await settleLegendList();
      expect(back.readSinceCursor()).toEqual(pairCursor(110));
      expect(streams().filter((stream) => stream.open)).toEqual([
        { from: 110, open: true },
      ]);
      expect(screen.getByText("Live row")).toBeTruthy();
      expect(screen.queryByText("Whole row")).toBeNull();
    }

    /** The streams of the pair's own feed, which stands short of the whole. */
    function pairStreams() {
      return streams().filter((stream) => stream.from === 110);
    }

    /** The reader reaches the top, and the older page is asked for. */
    async function readOlder(count: number): Promise<void> {
      act(() => chatMessagesFixture.onListStartVisibleChange?.(true));
      await reads(count);
      expect(pairReadFixture.requests[count - 1]?.before).toEqual(
        pairCursor(50),
      );
    }

    it.each([
      {
        loss: "its last computer",
        lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
          configureFeed([], [], "host-a", false);
          view.rerender(tile(handle));
        },
        restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
          configureFeed(["host-a"], ["host-a"], "host-a", false);
          view.rerender(tile(handle));
        },
      },
      {
        loss: "its session",
        lose: () => {
          act(() =>
            useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
          );
        },
        restore: () => {
          act(() =>
            useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
          );
        },
      },
    ])(
      "keeps its rows without $loss, and follows on from its cursor after",
      async ({ lose, restore }) => {
        const { handle, view } = await pagesOpen();

        lose(handle, view);
        await settleLegendList();
        expectUnavailable();
        expect(screen.getByText("Row 99")).toBeTruthy();
        expect(screen.getByText("Live row")).toBeTruthy();
        expect(openerCalls.closes[0]).toHaveBeenCalled();
        expect(openerCalls.calls).toHaveLength(1);

        restore(handle, view);
        const back = await openedFeed(1);
        await settleLegendList();

        expect(back.readSinceCursor()).toEqual(pairCursor(110));
        expectNotice("");
        expect(screen.getByText("Live row")).toBeTruthy();
        expect(pairReadFixture.requests).toHaveLength(1);
        // Both streams are the pair's own: the whole feed starts from nothing.
        expect(openerCalls.calls).toHaveLength(2);
      },
    );

    it("goes back to its pages once a computer whose feed failed can be asked again", async () => {
      const { handle, view } = await allFailed();

      moveReadiness(handle, view, "host-a");
      await expectPagesAgain(3);

      expect(pairReadFixture.requests).toHaveLength(1);
      pairReadFixture.pages = [pageAt([sent(40, "Oldest row")], 110)];
      await readOlder(2);
      expect(chatMessagesFixture.drawnRows).toBe(rows.length + 2);
    });

    it("goes back to its pages once a computer whose page read failed can be asked again", async () => {
      const { handle, view } = await pagesOpen();
      const older = deferred<PairReadPageFixture>();
      pairReadFixture.pages = [older.promise];
      await readOlder(2);
      await failRead(older);
      await wholeShown();

      // The page that is out as the pages come back stays out.
      pairReadFixture.pages = [deferred<PairReadPageFixture>().promise];
      moveReadiness(handle, view, "host-a");
      await expectPagesAgain(3);

      expect(
        pairReadFixture.requests.filter(({ before }) => before === null),
      ).toHaveLength(1);
      await readOlder(3);
    });

    it("shows the whole feed again, having asked once, when the computer that came back fails too", async () => {
      const { handle, view } = await allFailed();
      moveReadiness(handle, view, "host-a");
      await expectPagesAgain(3);
      const back = await openedFeed(3);

      act(() => back.handlers.onStatus("unreachable"));
      await settleLegendList();
      await advanceLegendListTime(60_000);

      expect(screen.getByText("Whole row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(1);
      expect(pairStreams()).toEqual([
        { from: 110, open: false },
        { from: 110, open: false },
      ]);
    });

    it("asks nobody again and draws no new list when a tab on the whole feed is hidden and shown", async () => {
      const { handle, view } = await allFailed();
      const row = screen.getByText("Whole row");

      view.rerender(tabTile(handle, false));
      await advanceLegendListTime(60_000);
      view.rerender(tabTile(handle, true));
      await advanceLegendListTime(60_000);

      expect(screen.getByText("Whole row")).toBe(row);
      expect(pairReadFixture.requests).toHaveLength(1);
      expect(openerCalls.calls).toHaveLength(2);
    });

    it("reads nothing for a computer that comes back while the tab is hidden, and goes on once shown", async () => {
      const { handle, view } = await allFailed();
      view.rerender(tabTile(handle, false));

      feedConfiguration.versions = { "host-a": "2" };
      view.rerender(tabTile(handle, false));
      await advanceLegendListTime(60_000);
      expect(pairReadFixture.requests).toHaveLength(1);
      expect(pairStreams()).toEqual([{ from: 110, open: false }]);

      view.rerender(tabTile(handle, true));
      await expectPagesAgain(3);

      expect(pairReadFixture.requests).toHaveLength(1);
      expect(pairStreams()).toHaveLength(2);
    });

    it("goes from the whole feed to its pages over a lost session, opening nothing else", async () => {
      await allFailed();
      act(() =>
        useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
      );
      await settleLegendList();
      expectUnavailable();

      act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
      await expectPagesAgain(2);

      expect(openerCalls.calls).toHaveLength(3);
      expect(pairReadFixture.requests).toHaveLength(1);
    });

    it("asks for the newest page once a computer comes back to a tab that never read one", async () => {
      pairReadFixture.pages = ["fail"];
      const { handle, view } = setup(true, true);
      await reads(1);
      await catchUpWith(await wholeFeed(0), [wholeRow], 120);
      pairReadFixture.pages = [onlyPage("Page row")];

      moveReadiness(handle, view, "host-a");
      await reads(2);

      expect(pairReadFixture.requests[1]?.before).toBeNull();
      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Whole row")).toBeNull();
    });

    it("keeps the reader's row in place while every computer has failed and once one is back", async () => {
      const { handle, view, feed } = await pagesOpen();
      readUpFrom("Live row", 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      act(() => feed.handlers.onStatus("unreachable"));
      await catchUpWith(
        await wholeFeed(1),
        [...rows, liveMessage("Live row")],
        110,
      );
      expect(rowTop("Row 89")).toBe(top);

      moveReadiness(handle, view, "host-a");
      const back = await openedFeed(3);
      await settleLegendList();

      expect(back.readSinceCursor()).toEqual(pairCursor(110));
      expect(rowTop("Row 89")).toBe(top);
    });
  });

  describe("a handed-over row and the feeds that relayed the shared one", () => {
    /** The shared feed leaves computer A for B, which catches up to `head`. */
    async function relayedByB(
      whole: CommGraphCloudSubscriptionRequest,
      head: number,
    ): Promise<CommGraphCloudSubscriptionRequest> {
      act(() => whole.handlers.onStatus("unreachable"));
      const next = await wholeFeed(2);
      expect(next.hostId).toBe("host-b");
      await catchUp(next, head);
      return next;
    }

    it("stays when a team's computer relayed past its version and then goes", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      const { whole, handle, view } = await handedOver(30, []);
      await relayedByB(whole, 500);

      configureFeed(["host-a"], ["host-a", "host-b"], "host-a", false);
      feedConfiguration.teamHostIds = ["host-b"];
      view.rerender(tile(handle));
      await publish();

      expect(screen.getByText("Handed row")).toBeTruthy();
    });

    it("does not come back, once gone, when a team's computer relays afterwards", async () => {
      twoComputers();
      feedConfiguration.teamHostIds = ["host-b"];
      const { whole } = await handedOver(8, []);
      await catchUp(whole, 9);
      expect(screen.queryByText("Handed row")).toBeNull();

      await relayedByB(whole, 500);

      expect(screen.queryByText("Handed row")).toBeNull();
    });

    it("goes once the shared feed has brought it and then deleted it, whoever relays", async () => {
      feedConfiguration.unownedHostIds = ["host-a"];
      const { whole } = await handedOver(8, []);
      act(() => whole.handlers.onSnapshot([sent(8, "Handed row")], 8, null));
      await publish();

      act(() => whole.handlers.onSnapshot([], 20, 9));
      await publish();

      expect(screen.queryByText("Handed row")).toBeNull();
    });

    it("stays once a computer whose feed is not known has relayed", async () => {
      twoComputers();
      feedConfiguration.unownedHostIds = ["host-b"];
      const { whole } = await handedOver(30, []);
      await catchUp(whole, 10);

      await relayedByB(whole, 40);

      expect(screen.getByText("Handed row")).toBeTruthy();
    });
  });
});
