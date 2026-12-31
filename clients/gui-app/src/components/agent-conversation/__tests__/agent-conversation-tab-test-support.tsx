import { acquirePagedCloudSubscription } from "@/lib/comm-graph/__tests__/cloud-registry-fixtures";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphEventDetailsResponseV10,
  HostCommunicationGraphEventDetailsV10,
  HostCommunicationGraphFeedPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { StreamFrameEnvelope } from "@traycer-clients/shared/host-transport/i-stream-session";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { setPagedGraphOpenerForTests } from "@/lib/comm-graph/__tests__/cloud-page-ports";
import {
  __resetCommGraphCloudRegistryForTests,
  getCommGraphCloudSubscriptionManager,
  observeCommGraphCloudSubscription,
  releaseCommGraphCloudObserver,
  releaseCommGraphCloudSubscription,
  useCommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphFeedsOf } from "@/lib/comm-graph/comm-graph-feed";
import {
  eventsFrame,
  PoolArmClient,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictChatTabState,
  evictChatTabStateForChat,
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
  pairPosition,
  type Deferred,
  type PairPosition,
} from "./pair-read-fixtures";

export const PROFILE = {
  userId: "viewer",
  userName: "Viewer",
  email: "v@example.com",
};

export const AUTH_CONTEXT = { userId: "viewer", username: "Viewer" };

export const EPIC_ID = "conversation-history-states";

export const CHAT_A = "launch";

export const CHAT_B = "changelog";

export const NODE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: CHAT_A,
  toChatId: CHAT_B,
  name: "Launch ⇄ Changelog",
});

export const SAVED_POSITION_IDENTITY = {
  tileInstanceId: `courier:${NODE.instanceId}`,
  epicId: EPIC_ID,
  chatId: `courier:${NODE.id}`,
  hostId: null,
} as const;

const feedConfiguration = vi.hoisted(
  (): {
    hostIds: ReadonlyArray<string>;
    /** The computers listed, `null` while the list has not been read. */
    directoryHosts: ReadonlyArray<string> | null;
    tabHostId: string | null;
    openerThrows: boolean;
    teamHostIds: ReadonlyArray<string>;
    /** Computers the list names no owner for. */
    unownedHostIds: ReadonlyArray<string>;
    /** A computer whose feed ends while it is still being opened. */
    endsAsOpened: string | null;
    /** Computers listed without an address, as one is while it restarts. */
    offlineHostIds: ReadonlyArray<string>;
    /** A computer's address, which its readiness key is made of. */
    addresses: Readonly<Record<string, string>>;
  } => ({
    hostIds: ["host-a"],
    directoryHosts: ["host-a"],
    tabHostId: "host-a",
    openerThrows: false,
    teamHostIds: [],
    unownedHostIds: [],
    endsAsOpened: null,
    offlineHostIds: [],
    addresses: {},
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

interface TeamReadRequestFixture extends PairReadRequestFixture {
  readonly environmentId: string;
}

/** The pages the pool has of each team's feed, by its environment. */
const teamReadFixture = vi.hoisted(() => {
  const fixture: {
    /** With nothing queued a team's read fails. */
    pages: Map<string, PairReadQueued[]>;
    requests: TeamReadRequestFixture[];
    asked: (count: number) => Promise<void>;
    reached: (count: number) => void;
  } = {
    pages: new Map(),
    requests: [],
    asked: (count) => reads.until(count, fixture.requests.length),
    reached: (count) => {
      reads.reached(count);
    },
  };
  const reads = arrivals();
  return fixture;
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
    viewport: Parameters<
      typeof import("@/components/chat/chat-messages").ChatMessages
    >[0]["conversationViewport"];
    scrollRequest: Parameters<
      typeof import("@/components/chat/chat-messages").ChatMessages
    >[0]["scrollRequest"];
    firstMessageId: string | null;
    onTopMessageChange: ((messageId: string | null) => void) | null;
  } => ({
    captureCallbacks: false,
    drawnRows: 0,
    readerMoved: null,
    viewport: undefined,
    scrollRequest: null,
    firstMessageId: null,
    onTopMessageChange: null,
  }),
);

export interface PairReadPageFixture {
  readonly result: "page";
  readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly next: PairPosition | null;
  readonly resumeCursor: HostCommunicationGraphCloudFeedCursor | null;
}

interface PairReadUnavailableFixture {
  readonly result: "unavailable";
  readonly reason: "server-unsupported" | "too-many-pairs";
}

export type PairReadAnswerFixture =
  | PairReadPageFixture
  | PairReadUnavailableFixture;

/**
 * `fail` is a read that throws, `denied` one the cloud forbids, `outdated` one
 * the app refuses to send to a computer that serves only the older version.
 */
export type PairReadQueued =
  | PairReadAnswerFixture
  | Promise<PairReadAnswerFixture>
  | "fail"
  | "denied"
  | "outdated";

interface PairReadRequestFixture {
  readonly before: PairPosition | null;
}

interface PairReadClientFixture {
  readonly requestWithOptions: (
    method: string,
    params:
      | PairReadRequestFixture
      | TeamReadRequestFixture
      | FeedReadRequestFixture
      | DetailReadRequestFixture,
    options: { readonly signal: AbortSignal | undefined },
  ) => Promise<
    | PairReadAnswerFixture
    | HostCommunicationGraphFeedPageResponseV10
    | HostCommunicationGraphEventDetailsResponseV10
  >;
}

interface FeedReadRequestFixture {
  readonly cursor: PairPosition | null;
  readonly direction: "before" | "after";
  readonly includeCursor: boolean;
  readonly maxRows: number;
}

interface DetailReadRequestFixture {
  readonly eventIds: ReadonlyArray<string>;
}

type QueuedFeedPage =
  | HostCommunicationGraphFeedPageResponseV10
  | Promise<HostCommunicationGraphFeedPageResponseV10>
  | Error;

const feedReadFixture = vi.hoisted(() => ({
  pages: [] as QueuedFeedPage[],
  requests: [] as Array<FeedReadRequestFixture & { readonly hostId: string }>,
  detailsRequests: [] as ReadonlyArray<string>[],
  details: new Map<string, HostCommunicationGraphEventDetailsV10>(),
}));

/** With nothing queued every read fails. */
const pairReadFixture = vi.hoisted(() => {
  const fixture: {
    pages: PairReadQueued[];
    requests: PairReadRequestFixture[];
    askedHosts: string[];
    /** Each request's signal, in the same order. */
    signals: Array<AbortSignal | undefined>;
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
        requestWithOptions: (method, params, { signal }) => {
          if (
            method === "host.communicationGraph.readPage" &&
            "cursor" in params
          ) {
            feedReadFixture.requests.push({ ...params, hostId });
            const page = feedReadFixture.pages.shift();
            if (page instanceof Error) return Promise.reject(page);
            return Promise.resolve(page ?? emptyFeedPage());
          }
          if (
            method === "host.communicationGraph.readDetails" &&
            "eventIds" in params
          ) {
            feedReadFixture.detailsRequests.push(params.eventIds);
            const entries = params.eventIds.flatMap((id) => {
              const entry = feedReadFixture.details.get(id);
              return entry === undefined ? [] : [entry];
            });
            return Promise.resolve({
              settledCount: params.eventIds.length,
              entries,
            });
          }
          if (!("before" in params))
            return Promise.reject(new Error("wrong request"));
          if ("environmentId" in params) {
            teamReadFixture.requests.push(params);
            teamReadFixture.reached(teamReadFixture.requests.length);
            return answerOf(teamReadFixture.pages.get(params.environmentId));
          }
          fixture.requests.push(params);
          fixture.signals.push(signal);
          fixture.askedHosts.push(hostId);
          reads.reached(fixture.requests.length);
          return answerOf(fixture.pages);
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

/** Takes the next of `queue` for the answer. */
function answerOf(
  queue: PairReadQueued[] | undefined,
): Promise<PairReadAnswerFixture> {
  const response = queue?.shift();
  if (response === "denied") return Promise.reject(forbidden());
  if (response === "outdated") return Promise.reject(unservedVersion());
  return response === undefined || response === "fail"
    ? Promise.reject(new Error("pair read unavailable"))
    : Promise.resolve(response);
}

function emptyFeedPage(): HostCommunicationGraphFeedPageResponseV10 {
  return {
    taskId: EPIC_ID,
    events: [],
    next: null,
    resumeCursor: pairCursor(0),
    chats: [],
  };
}

const feedArrivals = vi.hoisted(() => arrivals());

export function forbidden(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "not allowed",
    requestId: "pair-read-forbidden",
    method: "host.communicationGraph.readPairPage",
    fatalDetails: null,
  });
}

function unservedVersion(): HostRpcError {
  return new HostRpcError({
    code: "DOWNGRADE_UNSUPPORTED",
    message: "Host serves no allowed wire version",
    requestId: "pair-read-outdated",
    method: "host.communicationGraph.readPairPage",
    fatalDetails: null,
  });
}

/** The person's own computer, unless a case says otherwise. */
function ownerOf(hostId: string): HostOwnerPrincipal | null {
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
      chatMessagesFixture.viewport = props.conversationViewport;
      chatMessagesFixture.scrollRequest = props.scrollRequest;
      chatMessagesFixture.firstMessageId = props.messages.at(0)?.id ?? null;
      chatMessagesFixture.onTopMessageChange = props.onTopMessageChange ?? null;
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

/** The rows of the computers `feedConfiguration` lists. */
function directoryRows(): HostDirectoryEntry[] | null {
  return feedConfiguration.directoryHosts?.map(rowOf) ?? null;
}

function rowOf(hostId: string): HostDirectoryEntry {
  const offline = feedConfiguration.offlineHostIds.includes(hostId);
  const address =
    feedConfiguration.addresses[hostId] ?? "ws://first.invalid/rpc";
  return {
    ...mockLocalHostEntry,
    hostId,
    version: null,
    owner: ownerOf(hostId),
    websocketUrl: offline ? null : address,
    transportDialability: offline ? "not-dialable" : "dialable",
  };
}

vi.mock("@/hooks/host/use-listed-hosts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-listed-hosts")>();
  const { useHostBinding } = await import("@/lib/host");
  let held: HostDirectoryEntry[] | null = null;
  return {
    useListedHosts: () => {
      const listed = actual.useListedHosts();
      // A case that gives the app a directory of its own reads the list there.
      if (useHostBinding() !== null) return listed;
      // Rows that say the same are the same list, as the directory hands it out.
      const rows = directoryRows();
      if (JSON.stringify(rows) !== JSON.stringify(held)) held = rows;
      return held;
    },
  };
});

vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => {
  const hasReadySessionFor = () => false;
  return { useRemoteSessionsPollReadiness: () => hasReadySessionFor };
});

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

export function configureFeed(
  hostIds: ReadonlyArray<string>,
  directoryHosts: ReadonlyArray<string> | null,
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
  feedConfiguration.offlineHostIds = [];
  feedConfiguration.addresses = {};
}

/** The tile as the selected tab of its pane, or behind another. */
export function tabTile(handle: OpenEpicStoreHandle, selected: boolean) {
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

export function tile(handle: OpenEpicStoreHandle) {
  return tabTile(handle, true);
}

/** The task with the two bots, `secondChat` left out when it is not listed. */
export function openTask(secondChat: boolean): OpenEpicStoreHandle {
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

/** The `index`th thread that `addThreads` puts under `bot`. */
export function threadOf(bot: string, index: number): string {
  return `${bot}-thread-${String(index)}`;
}

/** `count` more threads under each of the two bots. */
export function addThreads(handle: OpenEpicStoreHandle, count: number): void {
  const threads = [CHAT_A, CHAT_B].flatMap((bot) =>
    Array.from({ length: count }, (_, index) =>
      chatProjection(threadOf(bot, index), {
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

export function setup(secondChat: boolean, signedIn: boolean) {
  const auth = useAuthStore.getState();
  if (signedIn) auth.setSignedIn(PROFILE, AUTH_CONTEXT, auth.shareableTeams);
  else auth.setSignedOut();
  const handle = openTask(secondChat);
  return { handle, view: render(tile(handle)) };
}

/** The tile over two bots that each have `count` threads. */
export function setupWithThreads(count: number): void {
  const handle = openTask(true);
  addThreads(handle, count);
  render(tile(handle));
}

/** A message from `CHAT_A` numbered `id`, drawn as `messageText`. */
export function sent(
  id: number,
  messageText: string,
): HostCommunicationGraphCloudFeedEvent & { readonly kind: "a2a_message" } {
  return pairEvent({
    id,
    from: CHAT_A,
    to: CHAT_B,
    messageText,
    originRefId: `receipt-${String(id)}`,
  });
}

export function feedPageAt(
  messages: ReadonlyArray<
    HostCommunicationGraphCloudFeedEvent & { readonly kind: "a2a_message" }
  >,
  head: number,
  next: PairPosition | null,
): HostCommunicationGraphFeedPageResponseV10 {
  return {
    ...emptyFeedPage(),
    events: messages.map(
      ({ messageText, originKind, originChatId, originRefId, ...row }) => {
        feedReadFixture.details.set(row.eventId, {
          eventId: row.eventId,
          messageText,
          originKind: originKind === "remote_host" ? null : originKind,
          originChatId: originKind === "remote_host" ? null : originChatId,
          originRefId: originKind === "remote_host" ? null : originRefId,
        });
        return { ...row, peerEnd: null };
      },
    ),
    next,
    resumeCursor: pairCursor(head),
  };
}

/** A newest page holding `events`, read when the feed stood at `head`. */
export function pageAt(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  head: number,
): PairReadPageFixture {
  return {
    result: "page",
    events,
    next: null,
    resumeCursor: pairCursor(head),
  };
}

/**
 * The four reads of ten chats a side, made at heads 100 and 102: row 99 can be
 * placed at once, and row 102 waits for the feed to replay. `next` is where the
 * first read's older messages start.
 */
export function unevenReads(
  placed: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  next: PairPosition | null,
): PairReadPageFixture[] {
  return [
    { ...pageAt(placed, 100), next },
    pageAt([sent(102, "Held row")], 102),
    pageAt([], 100),
    pageAt([], 100),
  ];
}

/**
 * Fills the feed the task shares with `events`, as the graph would, and leaves
 * it closed with them held.
 */
export async function holdInSharedFeed(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<void> {
  const feed = await claimSharedFeed(events);
  feed.release();
}

interface SharedFeed {
  readonly request: CommGraphCloudSubscriptionRequest;
  readonly release: () => void;
}

/**
 * The task's shared feed of whoever is signed in, holding `events`, until it is
 * released. It is read
 * through computer A, whether or not the tab is told of that one.
 */
export async function claimSharedFeed(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<SharedFeed> {
  const opened = deferred<CommGraphCloudSubscriptionRequest>();
  const claim = {};
  const task = renderHook(() => useCommGraphCloudTask(EPIC_ID)).result.current;
  // As a surface does: made as it renders, observed once it is on screen.
  getCommGraphCloudSubscriptionManager(task).reconcileRelays({
    hostIds: ["host-a"],
    readinessKeys: new Map(),
    feeds: commGraphFeedsOf([rowOf("host-a")]),
  });
  observeCommGraphCloudSubscription(task, claim);
  acquirePagedCloudSubscription(
    task,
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
      releaseCommGraphCloudObserver(task, claim);
      releaseCommGraphCloudSubscription(task, claim);
    },
  };
}

/**
 * Waits for the tile's first `count` reads and applies their answers. One at a
 * time: a read that follows an answer is sent only once that answer has applied.
 */
export async function reads(count: number): Promise<void> {
  for (let next = 1; next <= count; next += 1) {
    await act(() => pairReadFixture.asked(next));
  }
  await settleLegendList();
}

/** The `index`th feed the tile opened, once it has. */
export async function openedFeed(
  index: number,
): Promise<CommGraphCloudSubscriptionRequest> {
  await act(() => feedArrivals.until(index + 1, openerCalls.calls.length));
  const request = openerCalls.calls.at(index);
  if (request === undefined) throw new Error("cloud feed was not opened");
  return request;
}

/** The `index`th feed, once the cloud can serve it. */
export async function wholeFeed(
  index: number,
): Promise<CommGraphCloudSubscriptionRequest> {
  await settleLegendList();
  const request = await openedFeed(index);
  act(() => request.handlers.onAvailability("available"));
  return request;
}

/** The whole feed of a tile whose pair read the cloud answered `unavailable`. */
export async function refusedToFeed(): Promise<CommGraphCloudSubscriptionRequest> {
  pairReadFixture.pages = [REFUSED_PAIRS];
  setup(true, true);
  await reads(1);
  return wholeFeed(0);
}

/** Lets the feed's rows reach the list. */
export async function publish(): Promise<void> {
  await advanceLegendListTime(commGraphDataCommitWindowMs());
  await settleLegendList();
}

/** `events` and a catch-up to `head`, published to the tile. */
export async function catchUpWith(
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
export async function deliver(
  request: CommGraphCloudSubscriptionRequest,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): Promise<void> {
  const head = Math.max(0, ...events.map((event) => event.ingestVersion));
  await catchUpWith(request, events, head);
}

export const TEAM = "environment-launch";
export const OTHER_TEAM = "environment-docs";

/** The pool's streams of this test, made anew for each. */
export const teamStreams = { client: new PoolArmClient() };

/** The signed-in person is in the teams of `environmentIds` and no others. */
export function joinTeams(environmentIds: ReadonlyArray<string>): void {
  useAuthStore.setState({
    shareableTeams: environmentIds.map((teamId) => ({
      teamId,
      slug: teamId,
      avatarUrl: null,
    })),
  });
}

/**
 * The task's teams are those of `environmentIds`, as the app finds them. Each
 * environment has its team's id.
 */
export function listTeams(environmentIds: ReadonlyArray<string>): void {
  act(() => {
    joinTeams(environmentIds);
    publishEnvironmentArmScope(
      {
        poolHostId: POOL_HOST_ID,
        client: teamStreams.client,
        viewerId: PROFILE.userId,
        environmentIds,
        environmentIdByTeamId: new Map(environmentIds.map((id) => [id, id])),
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
    );
  });
}

/** The task has one team, whose feed gives `pages`. */
export function teamGives(...pages: PairReadQueued[]): void {
  teamReadFixture.pages.set(TEAM, pages);
  listTeams([TEAM]);
}

/** The task has one team, with `events` and no others in its feed. */
export function teamHas(
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
): void {
  const head = Math.max(0, ...events.map((event) => event.ingestVersion));
  teamGives(pageAt(events, head));
}

/**
 * A team's message numbered `id`, sent just after the person's of that number and
 * drawn as `messageText`.
 */
export function teamSent(
  id: number,
  messageText: string,
): HostCommunicationGraphCloudFeedEvent & { readonly kind: "a2a_message" } {
  return {
    ...sent(id, messageText),
    eventId: teamPosition(id).eventId,
    originHostId: "host-team",
    capturedAt: teamPosition(id).capturedAt,
    originRefId: `receipt-team-${String(id)}`,
  };
}

/** The place in the pages of the team's message numbered `id`. */
export function teamPosition(id: number): PairPosition {
  return {
    capturedAt: id * 1000 + 500,
    eventId: pairCursor(0x100000 + id).eventId,
  };
}

/** What the `index`th stream that the tile opened of a team brings. */
export async function teamStreamBrings(
  index: number,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  headVersion: number,
): Promise<void> {
  const frame = eventsFrame({
    epicId: EPIC_ID,
    generation: 0,
    events,
    caughtUp: true,
  });
  await teamStreamSends(index, { ...frame, headVersion });
}

/** One page of the replay of the `index`th stream, which goes to `through`. */
export async function teamStreamReplays(
  index: number,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  through: number,
): Promise<void> {
  const frame = eventsFrame({
    epicId: EPIC_ID,
    generation: 0,
    events,
    caughtUp: false,
  });
  await teamStreamSends(index, { ...frame, cursor: pairCursor(through) });
}

async function teamStreamSends(
  index: number,
  frame: StreamFrameEnvelope,
): Promise<void> {
  act(() => {
    teamStreams.client.armSessions[index].emit(frame, null);
  });
  await settleLegendList();
}

/** Waits for the tile's first `count` reads of teams, and for their answers. */
export async function teamReads(count: number): Promise<void> {
  for (let next = 1; next <= count; next += 1) {
    await act(() => teamReadFixture.asked(next));
  }
  await settleLegendList();
}

/** Every stream the tile opened breaks off, as with the computer it ran on. */
export function endStreams(): void {
  act(() => {
    for (const { handlers } of openerCalls.calls) {
      handlers.onStatus("unreachable");
    }
  });
}

export function expectNotice(text: string): void {
  const tileElement = screen.getByTestId("agent-conversation-tile");
  const region = within(tileElement).getAllByRole("status").at(0);
  if (region === undefined) throw new Error("expected the status region");
  expect(region.textContent).toBe(text);
}

/** The computer `hostId` comes back at another address. */
export function moveReadiness(
  handle: OpenEpicStoreHandle,
  view: RenderResult,
  hostId: string,
): void {
  feedConfiguration.addresses = {
    ...feedConfiguration.addresses,
    [hostId]: "ws://second.invalid/rpc",
  };
  view.rerender(tile(handle));
}

/** The newest page holding one message and nothing older. */
export function onlyPage(messageText: string): PairReadPageFixture {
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
    next: null,
    resumeCursor: pairCursor(101),
  };
}

export const EMPTY_PAGE: PairReadPageFixture = {
  result: "page",
  events: [],
  next: null,
  resumeCursor: null,
};

/** A page holding no message, with older ones still to read. */
export function emptyPageBefore(id: number): PairReadPageFixture {
  return {
    result: "page",
    events: [],
    next: pairPosition(id),
    resumeCursor: null,
  };
}

export function liveMessage(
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

export const REFUSED_PAIRS: PairReadUnavailableFixture = {
  result: "unavailable",
  reason: "too-many-pairs",
};

export const UNAVAILABLE_NOTICE = "Messages can't be loaded right now.";

/** How far down the page the row reading `text` stands. */
export function rowTop(text: string): number {
  return screen.getByText(text).getBoundingClientRect().top;
}

/** The reader scrolls `by` up from where the list holds the row `text`. */
export function readUpFrom(text: string, by: number): void {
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

/** The captured list says that its view begins at the message `firstId`. */
export function lookAt(firstId: string): void {
  const { onTopMessageChange } = chatMessagesFixture;
  if (onTopMessageChange === null) throw new Error("expected a captured list");
  act(() => onTopMessageChange(firstId));
}

/** The captured list says that the reader is at its first message. */
export function reachFirstMessage(): void {
  const { firstMessageId } = chatMessagesFixture;
  if (firstMessageId === null) throw new Error("expected a message");
  lookAt(firstMessageId);
}

export function expectUnavailable(): void {
  const region = within(
    screen.getByTestId("agent-conversation-tile"),
  ).getByTestId("agent-conversation-notice");
  expect(region.textContent).toBe(UNAVAILABLE_NOTICE);
}

export function expectBubble(text: string): void {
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
  feedReadFixture.pages = [];
  feedReadFixture.requests = [];
  feedReadFixture.detailsRequests = [];
  feedReadFixture.details.clear();
  pairReadFixture.askedHosts = [];
  pairReadFixture.clientAvailable = true;
  teamReadFixture.pages.clear();
  teamReadFixture.requests = [];
  teamStreams.client = new PoolArmClient();
  chatMessagesFixture.captureCallbacks = false;
  chatMessagesFixture.drawnRows = 0;
  chatMessagesFixture.readerMoved = null;
  chatMessagesFixture.viewport = undefined;
  chatMessagesFixture.scrollRequest = null;
  chatMessagesFixture.firstMessageId = null;
  chatMessagesFixture.onTopMessageChange = null;
  useAgentConversationFocus.getState().focus(NODE.id, null);
  configureFeed(["host-a"], ["host-a"], "host-a", false);
  useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  __resetCommGraphCloudRegistryForTests();
  setPagedGraphOpenerForTests((request) => {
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
  publishEnvironmentArmScope(null, "ready", false);
  restoreLegendListTestClock();
  setPagedGraphOpenerForTests(null);
  __resetCommGraphCloudRegistryForTests();
  useAuthStore.getState().setSignedOut();
  __getOpenEpicRegistryForTests().disposeAll();
  useAgentConversationFocus.getState().focus(NODE.id, null);
  evictChatTabState([SAVED_POSITION_IDENTITY.tileInstanceId]);
  chatMessagesFixture.captureCallbacks = false;
  chatMessagesFixture.drawnRows = 0;
  chatMessagesFixture.readerMoved = null;
  chatMessagesFixture.firstMessageId = null;
  chatMessagesFixture.onTopMessageChange = null;
});

export async function catchUp(
  feed: CommGraphCloudSubscriptionRequest,
  head: number,
): Promise<void> {
  act(() => feed.handlers.onCaughtUp(null, head));
  await publish();
}

/** The tile's list of computers is now `hostIds`. */
export function relist(
  handle: OpenEpicStoreHandle,
  view: RenderResult,
  hostIds: ReadonlyArray<string>,
): void {
  configureFeed(hostIds, hostIds, "host-a", false);
  view.rerender(tile(handle));
}

export async function failRead<T>(read: Deferred<T>): Promise<void> {
  await act(async () => {
    read.reject(new Error("pair read unavailable"));
    await expect(read.promise).rejects.toThrow();
  });
}

export {
  feedConfiguration,
  openerCalls,
  chatMessagesFixture,
  pairReadFixture,
  feedReadFixture,
  teamReadFixture,
};
