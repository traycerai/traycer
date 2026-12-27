import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  evictChatTabState,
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
const EMPTY_ARM_EVENTS: ReadonlyArray<HostCommunicationGraphCloudFeedEvent> =
  [];
const feedConfiguration = vi.hoisted(
  (): {
    hostIds: ReadonlyArray<string>;
    directoryHosts: ReadonlyArray<string> | undefined;
    /**
     * Rows of `directoryHosts` listed with no endpoint and not dialable, as
     * this computer is while it restarts.
     */
    offlineHostIds: ReadonlyArray<string>;
    tabHostId: string | null;
    openerThrows: boolean;
  } => ({
    hostIds: ["host-a"],
    directoryHosts: ["host-a"],
    offlineHostIds: [],
    tabHostId: "host-a",
    openerThrows: false,
  }),
);
const armFixture = vi.hoisted(
  (): { events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent> } => ({
    events: [],
  }),
);
const openerCalls = vi.hoisted(
  (): { calls: CommGraphCloudSubscriptionRequest[] } => ({ calls: [] }),
);
const chatMessagesFixture = vi.hoisted(
  (): {
    captureCallbacks: boolean;
    readerMoved: (() => void) | null;
    onListStartVisibleChange: ((startVisible: boolean) => void) | null;
  } => ({
    captureCallbacks: false,
    readerMoved: null,
    onListStartVisibleChange: null,
  }),
);
interface PairReadPositionFixture {
  readonly capturedAt: number;
  readonly eventId: string;
}
interface PairReadPageFixture {
  readonly result: "page";
  readonly events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>;
  readonly next: PairReadPositionFixture | null;
  readonly resumeCursor: HostCommunicationGraphCloudFeedCursor | null;
}
interface PairReadRequestFixture {
  readonly before: PairReadPositionFixture | null;
}
interface PairReadOptionsFixture {
  readonly signal: AbortSignal | undefined;
}
const pairReadFixture = vi.hoisted(() => {
  interface Client {
    requestWithOptions: (
      method: string,
      params: PairReadRequestFixture,
      options: PairReadOptionsFixture,
    ) => Promise<PairReadPageFixture>;
  }
  // One client a host, the same one each time it is asked for.
  const clients = new Map<string, Client>();
  const fixture: {
    pages: Array<PairReadPageFixture | Promise<PairReadPageFixture>>;
    requests: PairReadRequestFixture[];
    signals: Array<AbortSignal | undefined>;
    askedHostIds: string[];
    clientAvailable: boolean;
    clientFor: (hostId: string) => Client;
  } = {
    pages: [],
    requests: [],
    signals: [],
    askedHostIds: [],
    clientAvailable: true,
    clientFor: (hostId) => {
      const client = clients.get(hostId) ?? {
        requestWithOptions: (_method, params, options) => {
          fixture.requests.push(params);
          fixture.signals.push(options.signal);
          fixture.askedHostIds.push(hostId);
          const response = fixture.pages.shift();
          return response === undefined
            ? Promise.reject(new Error("pair read unavailable"))
            : Promise.resolve(response);
        },
      };
      clients.set(hostId, client);
      return client;
    },
  };
  return fixture;
});

vi.mock("@/lib/sandbox/sandbox-document", () => ({
  buildDocument: () => "",
}));

vi.mock("@/components/chat/chat-messages", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/chat/chat-messages")>();
  return {
    ...actual,
    ChatMessages: (props: Parameters<typeof actual.ChatMessages>[0]) => {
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
        : feedConfiguration.directoryHosts.map((hostId) => {
            const offline = feedConfiguration.offlineHostIds.includes(hostId);
            return {
              ...mockLocalHostEntry,
              hostId,
              label: hostId,
              version: null,
              websocketUrl: offline ? null : mockLocalHostEntry.websocketUrl,
              transportDialability: offline ? "not-dialable" : "dialable",
            };
          }),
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
    hostId !== null && pairReadFixture.clientAvailable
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
function feedEvent(
  id: number,
  from: string,
  to: string,
  messageText: string,
): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId: `event-${id}`,
    originHostId: "host-a",
    originSequence: id,
    ingestVersion: id,
    kind: "a2a_message",
    capturedAt: id * 1000,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: to,
    originRefId: `receipt-${id}`,
    peerEpicId: null,
    historicalUpload: false,
  };
}
function pairCursor(id: number): HostCommunicationGraphCloudFeedCursor {
  return {
    ingestVersion: id,
    eventId: `018f2e34-1234-7abc-8def-${id.toString(16).padStart(12, "0")}`,
  };
}
function pairPosition(id: number): PairReadPositionFixture {
  return { capturedAt: id * 1000, eventId: pairCursor(id).eventId };
}
/** A page with no messages in it, with something older behind `next`. */
function emptyPage(next: PairReadPositionFixture | null): PairReadPageFixture {
  return {
    result: "page",
    events: [],
    next,
    resumeCursor: pairCursor(104),
  };
}
/** The last page: one message, and nothing older. */
function lastPage(messageText: string): PairReadPageFixture {
  return {
    result: "page",
    events: [
      pairEvent({
        id: 49,
        from: CHAT_B,
        to: CHAT_A,
        messageText,
        originRefId: "receipt-behind-empty",
      }),
    ],
    next: null,
    resumeCursor: null,
  };
}
/** A conversation of one message: nothing older, followed live from it. */
function firstPage(id: number, messageText: string): PairReadPageFixture {
  return {
    result: "page",
    events: [
      pairEvent({
        id,
        from: CHAT_A,
        to: CHAT_B,
        messageText,
        originRefId: `receipt-first-${String(id)}`,
      }),
    ],
    next: null,
    resumeCursor: pairCursor(id),
  };
}
/** `host-a`'s first page on screen, with `host-b` the task's only origin host. */
async function showHostAPage() {
  pairReadFixture.pages = [
    firstPage(100, "Row from host-a"),
    firstPage(80, "Row from host-b"),
  ];
  configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
  const shown = setup(true, true);
  await waitFor(() => expectBubble("Row from host-a"));
  return shown;
}
function expectStillReadThroughHostA(row: HTMLElement): void {
  expect(screen.getByText("Row from host-a")).toBe(row);
  expect(pairReadFixture.askedHostIds).toEqual(["host-a"]);
  expect(openerCalls.calls.map((call) => call.hostId)).toEqual(["host-a"]);
}
function askedBefore(): ReadonlyArray<PairReadPositionFixture | null> {
  return pairReadFixture.requests.map((request) => request.before);
}
function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred response is not initialized");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}
function pairEvent(input: {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly messageText: string;
  readonly originRefId: string;
}): HostCommunicationGraphCloudFeedEvent {
  const { id, from, to, messageText, originRefId } = input;
  return {
    eventId: pairCursor(id).eventId,
    originHostId: "host-a",
    originSequence: id,
    ingestVersion: id,
    kind: "a2a_message",
    capturedAt: id * 1000,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: to,
    originRefId,
    peerEpicId: null,
    historicalUpload: false,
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
}
function tile(handle: OpenEpicStoreHandle) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <EpicSessionContext value={handle}>
        <AgentConversationTile
          node={NODE}
          viewTabId="conversation-tab"
          paneId="conversation-pane"
          isActive
        />
      </EpicSessionContext>
    </QueryClientProvider>
  );
}
function setup(secondChat: boolean, signedIn: boolean) {
  if (signedIn) useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  else useAuthStore.getState().setSignedOut();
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
  return { handle, view: render(tile(handle)) };
}
async function request(): Promise<CommGraphCloudSubscriptionRequest> {
  await waitFor(() => expect(openerCalls.calls.length).toBeGreaterThan(0));
  const req = openerCalls.calls.at(0);
  if (req === undefined) throw new Error("cloud feed was not opened");
  act(() => req.handlers.onAvailability("available"));
  return req;
}
function deliver(
  req: CommGraphCloudSubscriptionRequest,
  events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  caughtUp: boolean,
): void {
  act(() => {
    req.handlers.onSnapshot(events, events.length, events.length);
    if (caughtUp) req.handlers.onCaughtUp(null, events.length);
  });
}
async function publishWindow(): Promise<void> {
  await advanceLegendListTime(commGraphDataCommitWindowMs());
}
function expectNotice(text: string): void {
  const tileElement = screen.getByTestId("agent-conversation-tile");
  const region = within(tileElement).getAllByRole("status").at(0);
  if (region === undefined) throw new Error("expected the status region");
  expect(region.textContent).toBe(text);
}
function expectBubble(text: string): void {
  const bubble = document.querySelector("[data-courier-bubble]");
  if (bubble === null) throw new Error("expected a conversation bubble");
  expect(bubble.textContent).toContain(text);
}

/** The bubbles as laid out: the list's DOM order is not its screen order. */
function bubblesTopToBottom(): ReadonlyArray<string> {
  return Array.from(
    document.querySelectorAll("[data-courier-bubble]"),
    (bubble) => {
      const row = bubble.closest('[style*="position: absolute"]');
      if (!(row instanceof HTMLElement)) throw new Error("expected a list row");
      return { top: parseFloat(row.style.top), text: bubble.textContent };
    },
  )
    .sort((a, b) => a.top - b.top)
    .map((bubble) => bubble.text);
}

beforeEach(() => {
  evictChatTabState([SAVED_POSITION_IDENTITY.tileInstanceId]);
  openerCalls.calls = [];
  armFixture.events = EMPTY_ARM_EVENTS;
  pairReadFixture.pages = [];
  pairReadFixture.requests = [];
  pairReadFixture.signals = [];
  pairReadFixture.askedHostIds = [];
  pairReadFixture.clientAvailable = true;
  chatMessagesFixture.captureCallbacks = false;
  chatMessagesFixture.readerMoved = null;
  chatMessagesFixture.onListStartVisibleChange = null;
  useAgentConversationFocus.getState().focus(NODE.id, null);
  configureFeed(["host-a"], ["host-a"], "host-a", false);
  feedConfiguration.offlineHostIds = [];
  useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  __resetCommGraphCloudRegistryForTests();
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    if (feedConfiguration.openerThrows) throw new Error("relay unavailable");
    openerCalls.calls.push(request);
    return { close: vi.fn() };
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
        next: null,
        resumeCursor: pairCursor(101),
      },
    ];
    setup(true, true);

    await waitFor(() => expectBubble("Pair page row"));
    expectNotice("");
    expect(screen.queryByText("Loading this task's messages…")).toBeNull();
  });

  it("reads past an empty first page that has older messages", async () => {
    pairReadFixture.pages = [
      emptyPage(pairPosition(100)),
      lastPage("Row behind an empty page"),
    ];
    setup(true, true);

    await waitFor(() => expectBubble("Row behind an empty page"));
    expect(screen.queryByText("Loading this task's messages…")).toBeNull();
    expect(askedBefore()).toEqual([null, pairPosition(100)]);
  });

  it("says there are no messages once empty pages reach the start", async () => {
    pairReadFixture.pages = [emptyPage(pairPosition(100)), emptyPage(null)];
    setup(true, true);

    await waitFor(() => expectNotice("No messages between them yet."));
    expect(askedBefore()).toEqual([null, pairPosition(100)]);
  });

  it("asks for nothing older after an empty first page with no next", async () => {
    pairReadFixture.pages = [emptyPage(null)];
    setup(true, true);

    await waitFor(() => expectNotice("No messages between them yet."));
    expect(askedBefore()).toEqual([null]);
  });

  it("reads one older page at a time past empty pages", async () => {
    const second = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      emptyPage(pairPosition(100)),
      second.promise,
      lastPage("Row behind two empty pages"),
    ];
    setup(true, true);

    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));
    await act(async () => {});
    expect(pairReadFixture.requests).toHaveLength(2);

    await act(async () => {
      second.resolve(emptyPage(pairPosition(50)));
      await second.promise;
    });
    await waitFor(() => expectBubble("Row behind two empty pages"));
    expect(askedBefore()).toEqual([null, pairPosition(100), pairPosition(50)]);
  });

  it("aborts an older read of an empty conversation when the tab closes", async () => {
    const second = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [emptyPage(pairPosition(100)), second.promise];
    const { view } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));
    expect(pairReadFixture.signals[1]?.aborted).toBe(false);

    view.unmount();
    expect(pairReadFixture.signals[1]?.aborted).toBe(true);
    await act(async () => {
      second.resolve(emptyPage(pairPosition(50)));
      await second.promise;
    });
    expect(pairReadFixture.requests).toHaveLength(2);
  });

  it("aborts that read and starts again when a side gains a thread", async () => {
    const second = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      emptyPage(pairPosition(100)),
      second.promise,
      emptyPage(null),
    ];
    const { handle } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));

    const { chats } = handle.store.getState();
    const thread = chatProjection("changelog-thread", {
      title: "Feed history",
      chatKind: "thread",
      threadOf: CHAT_B,
      hostId: "host-a",
    });
    act(() =>
      handle.store.setState({
        chats: {
          allIds: [...chats.allIds, thread.id],
          byId: { ...chats.byId, [thread.id]: thread },
        },
      }),
    );
    expect(pairReadFixture.signals[1]?.aborted).toBe(true);
    await act(async () => {
      second.resolve(emptyPage(pairPosition(50)));
      await second.promise;
    });
    await waitFor(() => expectNotice("No messages between them yet."));
    expect(askedBefore()).toEqual([null, pairPosition(100), null]);
  });

  it("hands a failed older read of an empty conversation to the whole feed", async () => {
    // No second page: that read fails.
    pairReadFixture.pages = [emptyPage(pairPosition(100))];
    setup(true, true);

    // The whole feed is read from its start, not from the pair page's cursor.
    await waitFor(() =>
      expect(openerCalls.calls.at(-1)?.readSinceCursor()).toBeNull(),
    );
    const req = openerCalls.calls.at(-1);
    if (req === undefined) throw new Error("cloud feed was not opened");
    act(() => req.handlers.onAvailability("available"));
    deliver(req, [feedEvent(1, CHAT_A, CHAT_B, "Whole feed row")], true);
    await publishWindow();
    await settleLegendList();
    expectBubble("Whole feed row");
    expect(askedBefore()).toEqual([null, pairPosition(100)]);
  });

  it("leaves an empty conversation to the whole feed when a page leads no further back", async () => {
    pairReadFixture.pages = [
      emptyPage(pairPosition(100)),
      emptyPage(pairPosition(100)),
      emptyPage(pairPosition(100)),
      emptyPage(pairPosition(100)),
    ];
    setup(true, true);

    await waitFor(() =>
      expect(openerCalls.calls.at(-1)?.readSinceCursor()).toBeNull(),
    );
    const req = openerCalls.calls.at(-1);
    if (req === undefined) throw new Error("cloud feed was not opened");
    act(() => req.handlers.onAvailability("available"));
    deliver(req, [feedEvent(1, CHAT_A, CHAT_B, "Whole feed row")], true);
    await publishWindow();
    await settleLegendList();
    expectBubble("Whole feed row");
    expect(askedBefore()).toEqual([null, pairPosition(100)]);
  });

  it("reads a replacement relay from its own first page", async () => {
    pairReadFixture.pages = [
      firstPage(100, "Row from host-a"),
      firstPage(80, "Row from host-b"),
    ];
    const { handle, view } = setup(true, true);
    await waitFor(() => expectBubble("Row from host-a"));

    configureFeed(["host-b"], ["host-b"], "host-b", false);
    view.rerender(tile(handle));

    await waitFor(() => expectBubble("Row from host-b"));
    expect(screen.queryByText("Row from host-a")).toBeNull();
    expect(askedBefore()).toEqual([null, null]);
    expect(pairReadFixture.askedHostIds).toEqual(["host-a", "host-b"]);
    await waitFor(() =>
      expect(openerCalls.calls.at(-1)?.hostId).toBe("host-b"),
    );
    expect(openerCalls.calls.at(-1)?.readSinceCursor()).toEqual(pairCursor(80));
  });

  it("aborts an older read when the relay changes and ignores its late answer", async () => {
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [
      emptyPage(pairPosition(100)),
      older.promise,
      firstPage(80, "Row from host-b"),
    ];
    const { handle, view } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));

    configureFeed(["host-b"], ["host-b"], "host-b", false);
    view.rerender(tile(handle));

    expect(pairReadFixture.signals[1]?.aborted).toBe(true);
    await act(async () => {
      older.resolve(lastPage("Late row from host-a"));
      await older.promise;
    });
    await waitFor(() => expectBubble("Row from host-b"));
    expect(screen.queryByText("Late row from host-a")).toBeNull();
  });

  it("reads a first page again from a relay it comes back to", async () => {
    pairReadFixture.pages = [
      firstPage(100, "First row from host-a"),
      firstPage(80, "Row from host-b"),
      firstPage(120, "Second row from host-a"),
    ];
    const { handle, view } = setup(true, true);
    await waitFor(() => expectBubble("First row from host-a"));
    configureFeed(["host-b"], ["host-b"], "host-b", false);
    view.rerender(tile(handle));
    await waitFor(() => expectBubble("Row from host-b"));

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));

    await waitFor(() => expectBubble("Second row from host-a"));
    expect(screen.queryByText("First row from host-a")).toBeNull();
    expect(screen.queryByText("Row from host-b")).toBeNull();
    expect(askedBefore()).toEqual([null, null, null]);
    expect(pairReadFixture.askedHostIds).toEqual([
      "host-a",
      "host-b",
      "host-a",
    ]);
  });

  it("keeps its relay while the directory is unknown and only origin hosts are guessed", async () => {
    const { handle, view } = await showHostAPage();
    const row = screen.getByText("Row from host-a");

    configureFeed(["host-b"], undefined, "host-a", false);
    view.rerender(tile(handle));
    await act(async () => {});
    expectStillReadThroughHostA(row);

    configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
    view.rerender(tile(handle));
    await act(async () => {});
    expectStillReadThroughHostA(row);
  });

  it("finishes an older read through its relay while the directory is unknown", async () => {
    const older = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [emptyPage(pairPosition(100)), older.promise];
    configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
    const { handle, view } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));

    configureFeed(["host-b"], undefined, "host-a", false);
    view.rerender(tile(handle));
    expect(pairReadFixture.signals[1]?.aborted).toBe(false);
    await act(async () => {
      older.resolve(lastPage("Older row from host-a"));
      await older.promise;
    });

    await waitFor(() => expectBubble("Older row from host-a"));
    expect(pairReadFixture.askedHostIds).toEqual(["host-a", "host-a"]);
  });

  it("reads through the host listed when the directory returns without its relay", async () => {
    const { handle, view } = await showHostAPage();

    configureFeed(["host-b"], undefined, "host-a", false);
    view.rerender(tile(handle));
    await act(async () => {});
    configureFeed(["host-b"], ["host-b"], "host-a", false);
    view.rerender(tile(handle));

    await waitFor(() => expectBubble("Row from host-b"));
    expect(screen.queryByText("Row from host-a")).toBeNull();
    expect(pairReadFixture.askedHostIds).toEqual(["host-a", "host-b"]);
  });

  it("keeps its relay when the directory lists no host to dial", async () => {
    const { handle, view } = await showHostAPage();
    const row = screen.getByText("Row from host-a");

    feedConfiguration.offlineHostIds = ["host-a", "host-b"];
    view.rerender(tile(handle));
    await act(async () => {});

    expectStillReadThroughHostA(row);
  });

  it("keeps a guessed first relay once the directory lists it", async () => {
    pairReadFixture.pages = [
      firstPage(80, "Row from host-b"),
      firstPage(100, "Row from host-a"),
    ];
    configureFeed(["host-b"], undefined, "host-a", false);
    const { handle, view } = setup(true, true);
    await waitFor(() => expectBubble("Row from host-b"));

    configureFeed(["host-b"], ["host-a", "host-b"], "host-a", false);
    view.rerender(tile(handle));
    await act(async () => {});

    expectBubble("Row from host-b");
    expect(pairReadFixture.askedHostIds).toEqual(["host-b"]);
  });

  it("reads again through the cloud when its computer relay is offline", async () => {
    pairReadFixture.pages = [
      firstPage(100, "Row from host-a"),
      firstPage(80, "Row from the cloud"),
    ];
    const { handle, view } = setup(true, true);
    await waitFor(() => expectBubble("Row from host-a"));

    configureFeed(["host-a"], ["host-a"], POOL_HOST_ID, false);
    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));

    await waitFor(() => expectBubble("Row from the cloud"));
    expect(screen.queryByText("Row from host-a")).toBeNull();
    expect(pairReadFixture.askedHostIds).toEqual(["host-a", POOL_HOST_ID]);
  });

  it("orders a same-time tie with an arm's message by event id", async () => {
    const pairRow = {
      ...pairEvent({
        id: 2,
        from: CHAT_A,
        to: CHAT_B,
        messageText: "Higher event id",
        originRefId: "receipt-tie-pair",
      }),
      originHostId: "host-a",
      originSequence: 1,
      capturedAt: 5_000,
    };
    armFixture.events = [
      {
        ...pairEvent({
          id: 1,
          from: CHAT_B,
          to: CHAT_A,
          messageText: "Lower event id",
          originRefId: "receipt-tie-arm",
        }),
        originHostId: "host-z",
        originSequence: 2,
        capturedAt: 5_000,
      },
    ];
    pairReadFixture.pages = [
      {
        result: "page",
        events: [pairRow],
        next: null,
        resumeCursor: pairCursor(2),
      },
    ];
    setup(true, true);

    await waitFor(() =>
      expect(bubblesTopToBottom()).toEqual([
        expect.stringContaining("Lower event id"),
        expect.stringContaining("Higher event id"),
      ]),
    );
  });

  it("keeps the feed body's loading, unavailable and empty notices after pair fallback", async () => {
    setup(true, true);
    const req = await request();
    expectNotice("Loading this task's messages…");
    deliver(req, [], true);
    await publishWindow();
    expectNotice("No messages between them yet.");
    act(() => req.handlers.onStatus("reconnecting"));
    expectNotice("Messages can't be loaded right now.");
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
        next: pairPosition(100),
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
        next: null,
        resumeCursor: null,
      },
    ];
    setup(true, true);

    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByText("Older landing target")).toBeTruthy(),
    );
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(100),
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
        next: pairPosition(100),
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
        next: pairPosition(50),
        resumeCursor: null,
      },
    ];
    setup(true, true);

    await waitFor(() =>
      expect(screen.getByText("Saved position row")).toBeTruthy(),
    );
    expect(pairReadFixture.requests.map((request) => request.before)).toEqual([
      null,
      pairPosition(100),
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
        next: pairPosition(100),
        resumeCursor: pairCursor(104),
      },
    ];
    setup(true, true);

    await waitFor(() =>
      expect(screen.getByText("Following-end newest row")).toBeTruthy(),
    );
    expect(pairReadFixture.requests).toHaveLength(1);
    expect(pairReadFixture.requests[0]?.before).toBeNull();
  });

  it("keeps a restarting relay's rows until its feed ends, then stays on the whole feed", async () => {
    pairReadFixture.pages = [
      firstPage(100, "Row from host-a"),
      firstPage(80, "Row from a second pair read"),
    ];
    configureFeed([], ["host-a"], "host-a", false);
    const { handle, view } = setup(true, true);
    await waitFor(() => expectBubble("Row from host-a"));
    const row = screen.getByText("Row from host-a");
    const pairFeed = openerCalls.calls.at(0);
    if (pairFeed === undefined) throw new Error("pair feed was not opened");

    feedConfiguration.offlineHostIds = ["host-a"];
    view.rerender(tile(handle));
    await act(async () => {});
    expectStillReadThroughHostA(row);

    act(() => pairFeed.handlers.onStatus("unreachable"));
    await waitFor(() => expectNotice("Messages can't be loaded right now."));
    expect(screen.queryByText("Row from host-a")).toBeNull();

    feedConfiguration.offlineHostIds = [];
    view.rerender(tile(handle));
    await waitFor(() =>
      expect(openerCalls.calls.at(-1)?.readSinceCursor()).toBeNull(),
    );
    expect(openerCalls.calls.at(-1)?.hostId).toBe("host-a");
    expect(pairReadFixture.askedHostIds).toEqual(["host-a"]);
    expect(screen.queryByText("Row from host-a")).toBeNull();
  });

  it("stays on the whole feed after a started pair read's person signs out and back in", async () => {
    pairReadFixture.pages = [
      firstPage(100, "Row from host-a"),
      firstPage(80, "Row from a second pair read"),
    ];
    setup(true, true);
    await waitFor(() => expectBubble("Row from host-a"));

    act(() => useAuthStore.getState().setSignedOut());
    await waitFor(() => expectNotice("Messages can't be loaded right now."));
    expect(screen.queryByText("Row from host-a")).toBeNull();

    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await waitFor(() =>
      expect(openerCalls.calls.at(-1)?.readSinceCursor()).toBeNull(),
    );
    expect(pairReadFixture.askedHostIds).toEqual(["host-a"]);
    expect(screen.queryByText("Row from host-a")).toBeNull();
  });

  it("starts the pair read when authorization arrives before the first page", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 101,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Authorized pair page",
            originRefId: "receipt-authorized-pair",
          }),
        ],
        next: null,
        resumeCursor: pairCursor(101),
      },
    ];
    setup(true, false);
    expect(pairReadFixture.requests).toHaveLength(0);

    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));

    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(1));
    await waitFor(() => expectBubble("Authorized pair page"));
  });

  it("starts paging after a relay arrives following directory resolution", async () => {
    pairReadFixture.pages = [
      {
        result: "page",
        events: [
          pairEvent({
            id: 101,
            from: CHAT_A,
            to: CHAT_B,
            messageText: "Directory-resolved pair row",
            originRefId: "receipt-directory-resolved-pair",
          }),
        ],
        next: null,
        resumeCursor: pairCursor(101),
      },
    ];
    configureFeed([], undefined, "host-a", false);
    const { handle, view } = setup(true, true);

    expect(pairReadFixture.requests).toHaveLength(0);
    configureFeed([], [], "host-a", false);
    view.rerender(tile(handle));
    expect(pairReadFixture.requests).toHaveLength(0);
    expectNotice("Messages can't be loaded right now.");

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));

    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(1));
    await waitFor(() => expectBubble("Directory-resolved pair row"));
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
        next: pairPosition(100),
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
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));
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
        next: pairPosition(50),
        resumeCursor: null,
      });
      await olderPage.promise;
    });

    expect(pairReadFixture.requests).toHaveLength(2);
    expect(pairReadFixture.requests[1]?.before).toEqual(pairPosition(100));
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
        next: pairPosition(100),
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
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(1));
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));
    const onStartVisibleChange = chatMessagesFixture.onListStartVisibleChange;
    if (onStartVisibleChange === null)
      throw new Error("list-start callback missing");

    act(() => onStartVisibleChange(true));
    expect(pairReadFixture.requests).toHaveLength(1);

    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));
    expect(pairReadFixture.requests[1]?.before).toEqual(pairPosition(100));
  });

  it("retries a pending landing when its relay returns after the directory was pending", async () => {
    useAgentConversationFocus.getState().focus(NODE.id, null);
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
        next: pairPosition(50),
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
        next: null,
        resumeCursor: null,
      },
    ];
    chatMessagesFixture.captureCallbacks = true;
    const { handle, view } = setup(true, true);
    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(2));

    configureFeed([], undefined, "host-a", false);
    pairReadFixture.clientAvailable = false;
    view.rerender(tile(handle));
    useAgentConversationFocus
      .getState()
      .focus(NODE.id, "receipt-pending-target");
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
        next: pairPosition(25),
        resumeCursor: null,
      });
      await intermediatePage.promise;
    });
    await waitFor(() =>
      expect(screen.queryByTestId("agent-conversation-older")).toBeNull(),
    );
    expect(pairReadFixture.requests).toHaveLength(2);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    pairReadFixture.clientAvailable = true;
    view.rerender(tile(handle));

    await waitFor(() => expect(pairReadFixture.requests).toHaveLength(3));
    expect(pairReadFixture.requests[2]?.before).toEqual(pairPosition(25));
    await waitFor(() =>
      expect(screen.queryByTestId("agent-conversation-older")).toBeNull(),
    );
  });

  it("rejects a pool-only relay, then recovers when a computer relay appears", async () => {
    configureFeed([], [], POOL_HOST_ID, false);
    const { handle, view } = setup(true, true);
    const req = await request();
    expect(req.hostId).toBe(POOL_HOST_ID);
    act(() => req.handlers.onStatus("unsupported"));
    expectNotice("Messages can't be loaded right now.");
    expect(openerCalls.calls).toHaveLength(1);

    configureFeed(["host-a"], ["host-a"], "host-a", false);
    view.rerender(tile(handle));
    await waitFor(() => expect(openerCalls.calls).toHaveLength(2));
    const recovered = openerCalls.calls.at(1);
    if (recovered === undefined)
      throw new Error("recovery feed was not opened");
    act(() => recovered.handlers.onAvailability("available"));
    act(() => recovered.handlers.onStatus("live"));
    deliver(recovered, [feedEvent(1, CHAT_A, CHAT_B, "Recovered row")], true);
    await publishWindow();
    await settleLegendList();
    expectNotice("");
    expectBubble("Recovered row");
  });

  it("shows unavailable when opening the relay throws", async () => {
    configureFeed([], [], POOL_HOST_ID, true);
    setup(true, true);
    await waitFor(() => expectNotice("Messages can't be loaded right now."));
  });

  it("keeps history loading while the host directory is pending", () => {
    configureFeed([], undefined, "host-a", false);
    setup(true, true);
    expectNotice("Loading this task's messages…");
  });

  it("returns to the empty notice when a reconnecting empty feed goes live", async () => {
    setup(true, true);
    const req = await request();
    deliver(req, [], true);
    await publishWindow();
    expectNotice("No messages between them yet.");
    act(() => req.handlers.onStatus("reconnecting"));
    expectNotice("Messages can't be loaded right now.");
    act(() => req.handlers.onStatus("live"));
    expectNotice("No messages between them yet.");
  });

  it("keeps caught-up rows visible through relay loss and recovery", async () => {
    setup(true, true);
    const req = await request();
    deliver(req, [feedEvent(1, CHAT_A, CHAT_B, "Existing row")], true);
    await publishWindow();
    await settleLegendList();
    expectNotice("");
    expectBubble("Existing row");
    act(() => req.handlers.onStatus("reconnecting"));
    expectNotice("Messages can't be loaded right now.");
    expectBubble("Existing row");
    act(() => req.handlers.onStatus("live"));
    expectNotice("");
    expectBubble("Existing row");
  });

  it("moves from loading through reconnecting and live to caught-up rows", async () => {
    setup(true, true);
    const req = await request();
    deliver(req, [feedEvent(1, CHAT_A, CHAT_B, "Arriving row")], false);
    await publishWindow();
    await settleLegendList();
    expectNotice("Loading this task's messages…");
    act(() => req.handlers.onStatus("reconnecting"));
    expectNotice("Messages can't be loaded right now.");
    act(() => req.handlers.onStatus("live"));
    expectNotice("Loading this task's messages…");
    act(() => req.handlers.onCaughtUp(null, 1));
    await publishWindow();
    expectNotice("");
    expectBubble("Arriving row");
  });

  it("shows caught-up rows after an unreachable relay fails over", async () => {
    configureFeed(["host-a", "host-b"], ["host-a", "host-b"], "host-a", false);
    setup(true, true);
    const req = await request();
    act(() => req.handlers.onStatus("unreachable"));
    await waitFor(() => expect(openerCalls.calls).toHaveLength(2));
    const failover = openerCalls.calls.at(1);
    if (failover === undefined) throw new Error("failover feed was not opened");
    act(() => failover.handlers.onAvailability("available"));
    act(() => failover.handlers.onStatus("live"));
    deliver(failover, [feedEvent(1, CHAT_A, CHAT_B, "Failover row")], true);
    await publishWindow();
    await settleLegendList();
    expectNotice("");
    expectBubble("Failover row");
  });

  it("shows the first live message after an empty catch-up without reopening", async () => {
    setup(true, true);
    const req = await request();
    deliver(req, [], true);
    await publishWindow();
    expectNotice("No messages between them yet.");
    act(() =>
      req.handlers.onEvent(feedEvent(1, CHAT_A, CHAT_B, "First live row")),
    );
    await publishWindow();
    await settleLegendList();
    expectNotice("");
    expectBubble("First live row");
    expect(openerCalls.calls).toHaveLength(1);
  });

  it("keeps the generic chat empty state absent while an empty snapshot loads", async () => {
    setup(true, true);
    const req = await request();
    deliver(req, [], false);
    await publishWindow();
    expectNotice("Loading this task's messages…");
    expect(screen.queryByText("Start the conversation")).toBeNull();
    expect(screen.queryByText("Send a message to get started.")).toBeNull();
  });
});
