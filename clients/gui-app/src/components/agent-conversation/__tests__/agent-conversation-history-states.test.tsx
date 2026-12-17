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
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { useAuthStore } from "@/stores/auth/auth-store";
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
const feedConfiguration = vi.hoisted(
  (): {
    hostIds: ReadonlyArray<string>;
    directoryHosts: ReadonlyArray<string> | undefined;
    tabHostId: string | null;
    openerThrows: boolean;
  } => ({
    hostIds: ["host-a"],
    directoryHosts: ["host-a"],
    tabHostId: "host-a",
    openerThrows: false,
  }),
);
const openerCalls = vi.hoisted(
  (): { calls: CommGraphCloudSubscriptionRequest[] } => ({ calls: [] }),
);

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data:
      feedConfiguration.directoryHosts === undefined
        ? undefined
        : feedConfiguration.directoryHosts.map((hostId) => ({ hostId })),
  }),
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphEvents: () => ({ events: [], historySettled: true }),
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
  const node = makeAgentConversationTileRef({
    epicId: EPIC_ID,
    fromChatId: CHAT_A,
    toChatId: CHAT_B,
    name: "Launch ⇄ Changelog",
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <EpicSessionContext value={handle}>
        <AgentConversationTile
          node={node}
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

beforeEach(() => {
  openerCalls.calls = [];
  configureFeed(["host-a"], ["host-a"], "host-a", false);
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
});

describe("agent conversation history states", () => {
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

  it("shows unavailable when opening the relay throws", () => {
    configureFeed([], [], POOL_HOST_ID, true);
    setup(true, true);
    expectNotice("Messages can't be loaded right now.");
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
