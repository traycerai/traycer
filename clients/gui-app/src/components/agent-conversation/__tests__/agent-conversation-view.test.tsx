import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  AgentConversationView,
  type AgentConversationOlderPages,
} from "@/components/agent-conversation/agent-conversation-tile";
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
const CHANGELOG_THREAD = "changelog-thread";
const TODAY = new Date().setHours(10, 0, 0, 0);
const YESTERDAY = TODAY - 24 * 60 * 60_000;
const TILE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: LEAD,
  toChatId: CHANGELOG,
  name: "Launch lead ⇄ Changelog bot",
});
const scrollFactory = vi.fn();

vi.mock("@/lib/sandbox/sandbox-document", () => ({
  buildDocument: () => "",
}));

function event(input: {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly timestamp: number;
}) {
  const { id, from, to, text, timestamp } = input;
  return {
    hostId: HOST_ID,
    id,
    kind: "a2a_message" as const,
    timestamp,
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

const handle = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: meta(),
});
handleHostIds.set(handle, HOST_ID);
handle.store.setState({
  chats: {
    allIds: [LEAD, CHANGELOG, CHANGELOG_THREAD],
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
      [CHANGELOG_THREAD]: chatProjection(CHANGELOG_THREAD, {
        title: "Feed history",
        chatKind: "thread",
        threadOf: CHANGELOG,
        updatedAt: 22,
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

function renderView(options: {
  readonly history: "loading" | "complete" | "unavailable";
  readonly active: boolean;
  readonly visible: boolean;
  readonly older: AgentConversationOlderPages | null;
  readonly empty: boolean;
  readonly onRetry: (() => void) | null;
}) {
  const { history, active, visible, older, empty, onRetry } = options;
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
                    empty
                      ? []
                      : [
                          event({
                            id: 1,
                            from: LEAD,
                            to: CHANGELOG,
                            text: "Please collect every change merged since the last release, grouped by package, and leave out the ones that only touch tests.",
                            timestamp: YESTERDAY + 12 * 60 * 60_000,
                          }),
                          event({
                            id: 2,
                            from: CHANGELOG,
                            to: LEAD,
                            text: "Done. Twelve changes across three packages; two only touch tests.",
                            timestamp:
                              YESTERDAY + 12 * 60 * 60_000 + 4 * 60_000,
                          }),
                          event({
                            id: 3,
                            from: LEAD,
                            to: CHANGELOG,
                            text: [
                              "Mark these entries as breaking:",
                              "",
                              "```",
                              "api 2.0.0",
                              "cli 1.4.0",
                              "```",
                              "",
                              "Keep the others as they are.",
                            ].join("\n"),
                            timestamp: TODAY,
                          }),
                          event({
                            id: 4,
                            from: CHANGELOG_THREAD,
                            to: LEAD,
                            text: "Marked. The notes say what changes for each.",
                            timestamp: TODAY + 3 * 60_000,
                          }),
                        ],
                    {
                      a: new Set([LEAD]),
                      b: new Set([CHANGELOG, CHANGELOG_THREAD]),
                    },
                    null,
                  )}
                  history={history}
                  onRetry={onRetry}
                  landing={{
                    request: null,
                    pending: false,
                    settled: vi.fn(),
                    readerMoved: vi.fn(),
                  }}
                  older={older}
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
    renderView({
      history: "complete",
      active: true,
      visible: true,
      older: null,
      empty: false,
      onRetry: null,
    });
    await settleLegendList();
    const tile = screen.getByTestId("agent-conversation-tile");
    expect(tile.textContent).toContain("Launch lead");
    expect(tile.textContent).toContain("Changelog bot");
    const bubbles = Array.from(
      tile.querySelectorAll<HTMLElement>("[data-courier-bubble]"),
    );
    expect(bubbles).toHaveLength(4);
    expect(bubbles[0].textContent).toContain("Please collect every change");
    expect(bubbles[1].textContent).toContain("Done. Twelve changes");
    expect(bubbles[2].textContent).toContain("Mark these entries as breaking");
    expect(bubbles[3].textContent).toContain("Marked. The notes");
    const rowForBubble = (index: number): HTMLElement => {
      const row = bubbles[index].closest<HTMLElement>("[data-row-key]");
      if (row === null) throw new Error("bubble is missing its transcript row");
      return row;
    };
    expect(rowForBubble(0).textContent).toContain("Launch lead");
    expect(rowForBubble(1).textContent).toContain("Changelog bot");
    expect(rowForBubble(2).textContent).toContain("Launch lead");
    expect(rowForBubble(3).textContent).toContain(
      "Changelog bot · Feed history",
    );
    expect(tile.textContent).toContain("Yesterday");
    expect(tile.textContent).toContain("Today");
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
    renderView({
      history: "loading",
      active: true,
      visible: true,
      older: null,
      empty: false,
      onRetry: null,
    });
    expect(screen.getByText("Loading this task's messages…")).toBeTruthy();
    expect(screen.queryByText(/error|failed/i)).toBeNull();
  });

  it("shows the unavailable history notice for an empty pair", () => {
    renderView({
      history: "unavailable",
      active: true,
      visible: true,
      older: null,
      empty: true,
      onRetry: null,
    });
    expect(
      screen.getByText("Messages can't be loaded right now."),
    ).toBeTruthy();
    expect(document.querySelectorAll("[data-courier-bubble]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again where asking again can help", () => {
    const onRetry = vi.fn();
    renderView({
      history: "unavailable",
      active: true,
      visible: true,
      older: null,
      empty: false,
      onRetry,
    });

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the older-page loading line while a page is in flight", () => {
    renderView({
      history: "complete",
      active: true,
      visible: true,
      older: { loading: true, onStartVisibleChange: vi.fn() },
      empty: false,
      onRetry: null,
    });
    expect(screen.getByTestId("agent-conversation-older").textContent).toBe(
      "Loading earlier messages…",
    );
  });

  it("keeps hidden transcript content inactive and lets Page Down reach the body", async () => {
    renderView({
      history: "complete",
      active: false,
      visible: false,
      older: null,
      empty: false,
      onRetry: null,
    });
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
