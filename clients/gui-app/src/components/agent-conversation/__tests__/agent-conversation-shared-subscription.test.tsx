import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openFixtureSession } from "@/__tests__/browser/chat-tree-fixture-session";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { commGraphDataCommitWindowMs } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  restoreLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";

const PROFILE = {
  userId: "viewer",
  userName: "Viewer",
  email: "v@example.com",
};
const AUTH_CONTEXT = { userId: "viewer", username: "Viewer" };
const EPIC_ID = "conversation-shared-graph";
const openerCalls = vi.hoisted(
  (): {
    calls: CommGraphCloudSubscriptionRequest[];
    /** Resolves when the first feed is opened. */
    opened: Promise<void>;
    onOpened: () => void;
  } => ({
    calls: [],
    opened: Promise.resolve(),
    onOpened: () => undefined,
  }),
);
const conversationRows = vi.hoisted(
  (): { current: ReadonlyArray<ChatMessage> } => ({ current: [] }),
);

vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    requestWithOptions: () =>
      Promise.resolve({ result: "unavailable", reason: "server-unsupported" }),
  }),
}));
vi.mock("@/hooks/host/use-listed-hosts", async () => {
  const { personComputer } =
    await import("@/lib/comm-graph/__tests__/listed-computers");
  const listed = [personComputer("host-a")];
  return { useListedHosts: () => listed };
});
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
/** No environment arm is named for the graph. */
const armFeeds = vi.hoisted(() => ({
  arms: [],
  pending: false,
  unread: false,
}));

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphFeeds: () => armFeeds,
  useEnvironmentArmGraphEvents: () => ({ events: [], historySettled: true }),
  useEnvironmentArmChats: () => [],
}));
vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-agents", () => ({
  useCommGraphAgents: () => ({ chats: [], hostIds: ["host-a"] }),
  useCommGraphKnownAgents: () => ({
    nodes: [],
    placeableNodes: [],
    namedOnlyIds: new Set(),
    foreignEndOf: () => null,
  }),
}));
vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-timeline", () => ({
  useCommGraphPictureRows: () => ({
    asOfEvents: [],
    drawnEvents: [],
    placedEvents: [],
  }),
  useCommGraphTimelineProjection: () => ({
    placedAgents: [],
    playing: false,
    pulse: null,
    pulseEventKey: null,
    visibleAgentIds: new Set(),
  }),
}));
vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-jump", () => ({
  useCommGraphJump: () => ({
    canJump: false,
    jump: vi.fn(),
    canJumpToSender: false,
    jumpToSender: vi.fn(),
    canJumpToCreated: false,
    jumpToCreated: vi.fn(),
    openerOf: () => null,
  }),
}));
vi.mock("@/components/epic-canvas/comm-graph/comm-graph-canvas", () => ({
  CommGraphCanvas: () => null,
}));
vi.mock(
  "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas",
  () => ({
    CommGraphOfficeCanvas: () => null,
  }),
);
vi.mock("@/components/epic-canvas/comm-graph/comm-graph-transport-bar", () => ({
  CommGraphTransportBar: () => null,
}));
vi.mock(
  "@/components/epic-canvas/comm-graph/comm-graph-view-mode-toggle",
  () => ({
    CommGraphViewModeToggle: () => null,
  }),
);
vi.mock(
  "@/components/epic-canvas/comm-graph/office/office-view-picker",
  () => ({
    OfficeViewPicker: () => null,
  }),
);
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock("@/components/chat/chat-messages", () => ({
  ChatMessages: (props: { readonly messages: ReadonlyArray<ChatMessage> }) => {
    conversationRows.current = props.messages;
    return null;
  },
}));

function cloudEvent(): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId: "conversation-event",
    originHostId: "host-a",
    originSequence: 1,
    ingestVersion: 1,
    kind: "a2a_message",
    capturedAt: 1_000,
    senderAgentId: "launch",
    receiverAgentId: "changelog",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "shared conversation message",
    noticeReason: null,
    originKind: "gui_message",
    originChatId: "changelog",
    originRefId: "receipt-1",
    peerEpicId: null,
    historicalUpload: false,
  };
}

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

beforeEach(() => {
  openerCalls.calls = [];
  openerCalls.opened = new Promise<void>((resolve) => {
    openerCalls.onOpened = resolve;
  });
  conversationRows.current = [];
  useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []);
  __resetCommGraphCloudRegistryForTests();
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    openerCalls.calls.push(request);
    openerCalls.onOpened();
    return { close: vi.fn() };
  });
});

afterEach(() => {
  cleanup();
  restoreLegendListTestClock();
  __setCommGraphCloudSubscriptionOpenerForTests(null);
  __resetCommGraphCloudRegistryForTests();
  useAuthStore.getState().setSignedOut();
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("agent conversation shared graph subscription", () => {
  it("shares the task's single cloud subscription with the Comm Graph tile", async () => {
    const handle = openFixtureSession({
      epicId: EPIC_ID,
      userId: "viewer",
      context: meta(),
    });
    handleHostIds.set(handle, "host-a");
    handle.store.setState({
      chats: {
        allIds: ["launch", "changelog"],
        byId: {
          launch: chatProjection("launch", {
            title: "Launch",
            chatKind: "bot",
            hostId: "host-a",
          }),
          changelog: chatProjection("changelog", {
            title: "Changelog",
            chatKind: "bot",
            hostId: "host-a",
          }),
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const conversation = makeAgentConversationTileRef({
      epicId: EPIC_ID,
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch ⇄ Changelog",
    });
    const graph = makeCommGraphTileRef(EPIC_ID);
    // The registry publishes a feed's rows a commit window after its status.
    installLegendListTestClock();
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext value={handle}>
          <AgentConversationTile
            node={conversation}
            viewTabId="conversation-view-tab"
            paneId="conversation-pane"
            isActive
          />
          <CommGraphTile
            node={{ ...graph, view: { ...graph.view, mode: "graph" } }}
            viewTabId="graph"
          />
        </EpicSessionContext>
      </QueryClientProvider>,
    );

    await act(() => openerCalls.opened);
    expect(openerCalls.calls).toHaveLength(1);
    const request = openerCalls.calls.at(0);
    if (request === undefined) throw new Error("cloud subscription missing");
    act(() => {
      request.handlers.onAvailability("available");
      request.handlers.onSnapshot([cloudEvent()], 1, 1);
    });
    await advanceLegendListTime(commGraphDataCommitWindowMs());
    const messages = conversationRows.current.flatMap((row) =>
      row.segments.flatMap((segment) => {
        if (segment.kind !== "tool" || segment.agentMessageSend === null) {
          return [];
        }
        return [segment.agentMessageSend.message];
      }),
    );
    expect(messages).toContain("shared conversation message");
  });
});
