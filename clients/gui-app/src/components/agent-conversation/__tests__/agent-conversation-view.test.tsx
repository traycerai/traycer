import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { AgentConversationView } from "@/components/agent-conversation/agent-conversation-tile";
import { agentConversation } from "@/components/agent-conversation/agent-conversation-rows";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import {
  parseEpicCanvasState,
  serializeEpicCanvasState,
} from "@/stores/epics/canvas/migrate-canvas";
import { openFixtureSession } from "@/__tests__/browser/chat-tree-fixture-session";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import type { ChatStreamClientFactory } from "@/stores/chats/chat-session-store";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";

const EPIC_ID = "agent-conversation-read-only";
const HOST_ID = "conversation-host";
const LEAD = "launch";
const CHANGELOG = "changelog";
const TILE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: LEAD,
  toChatId: CHANGELOG,
  name: "Launch lead ⇄ Changelog bot",
});
const scrollFactory = vi.fn();

function event(id: number, from: string, to: string, text: string) {
  return {
    hostId: HOST_ID,
    id,
    kind: "a2a_message" as const,
    timestamp: id * 1_000,
    senderAgentId: from,
    receiverAgentId: to,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: text,
    noticeReason: null,
    originKind: "gui_message" as const,
    originChatId: to,
    originRefId: `received-${id}`,
    peerEpicId: null,
  };
}

function meta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  };
}

const handle = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: meta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(handle, HOST_ID);
handle.store.setState({
  chats: {
    allIds: [LEAD, CHANGELOG],
    byId: {
      [LEAD]: chatProjection(LEAD, {
        title: "Launch lead",
        chatKind: "bot",
        updatedAt: 20,
      }),
      [CHANGELOG]: chatProjection(CHANGELOG, {
        title: "Changelog bot",
        chatKind: "bot",
        updatedAt: 21,
      }),
    },
  },
});

const threadReads = {
  byViewer: {
    viewer: { [LEAD]: { lastSeenAt: 11 }, [CHANGELOG]: { lastSeenAt: 12 } },
  },
  viewerId: "viewer",
  byChatId: { [LEAD]: { lastSeenAt: 11 }, [CHANGELOG]: { lastSeenAt: 12 } },
};

function restoredTile(): typeof TILE {
  const pane = {
    kind: "pane" as const,
    id: "conversation-pane",
    tabInstanceIds: [TILE.instanceId],
    activeTabId: TILE.instanceId,
    previewTabId: null,
    activationHistory: [TILE.instanceId],
  };
  const parsed = parseEpicCanvasState(
    serializeEpicCanvasState({
      root: pane,
      activePaneId: pane.id,
      tilesByInstanceId: { [TILE.instanceId]: TILE },
      sizesByGroupId: {},
    }),
  );
  const tile = parsed?.tilesByInstanceId[TILE.instanceId];
  if (tile === undefined || tile.type !== "agent-conversation") {
    throw new Error("persisted conversation tile did not restore");
  }
  return tile;
}

function renderView(
  historyComplete: boolean,
  active: boolean,
  visible: boolean,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const sessionFactory: ChatStreamClientFactory = (...args) => {
    scrollFactory(...args);
    throw new Error("AgentConversationView must not start chat.subscribe");
  };
  __setChatStreamClientFactoryForTests(sessionFactory);
  const node = restoredTile();
  return render(
    <QueryClientProvider client={client}>
      <EpicSessionContext value={handle}>
        <EpicViewTabContext value="conversation-tab">
          <TabHostContext value={HOST_ID}>
            <CourierChatScopeContext value={null}>
              <TileMinimapScope tileInstanceId={node.instanceId}>
                <AgentConversationView
                  node={node}
                  tileId={node.instanceId}
                  active={active}
                  visible={visible}
                  conversation={agentConversation(
                    [
                      event(1, LEAD, CHANGELOG, "Earlier"),
                      event(2, CHANGELOG, LEAD, "Reply"),
                    ],
                    { a: new Set([LEAD]), b: new Set([CHANGELOG]) },
                    null,
                  )}
                  historyComplete={historyComplete}
                  landing={{
                    request: null,
                    settled: vi.fn(),
                    readerMoved: vi.fn(),
                  }}
                />
              </TileMinimapScope>
            </CourierChatScopeContext>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  __setChatStreamClientFactoryForTests(null);
  useThreadReadStore.setState(threadReads);
  restoreLegendListTestClock();
});

beforeEach(() => {
  installLegendListViewportMetrics();
  installLegendListTestClock();
});

describe("AgentConversationView read-only transcript", () => {
  it("renders without opening chat sessions or changing thread read state", async () => {
    useThreadReadStore.setState(threadReads);
    renderView(true, true, true);
    await settleLegendList();
    expect(screen.getByText("Earlier")).toBeTruthy();
    expect(screen.getByText("Reply")).toBeTruthy();
    const scroller = document.querySelector(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller !== null) fireEvent.scroll(scroller);
    expect(scrollFactory).not.toHaveBeenCalled();
    expect(useThreadReadStore.getState().byChatId).toEqual(
      threadReads.byChatId,
    );
    expect(__getChatSessionRegistryForTests().size()).toBe(0);
  });

  it("shows an incomplete history loading state without an error", () => {
    renderView(false, true, true);
    expect(screen.getByText("Loading earlier messages…")).toBeTruthy();
    expect(screen.queryByText(/error|failed/i)).toBeNull();
  });

  it("keeps hidden transcript content inactive and lets Page Down reach the body", async () => {
    renderView(true, false, false);
    await settleLegendList();
    expect(document.querySelector('[data-active="false"]')).not.toBeNull();
    const pageDown = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(pageDown);
    expect(pageDown.defaultPrevented).toBe(false);
  });
});
