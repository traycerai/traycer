import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { AgentConversationTile } from "@/components/agent-conversation/agent-conversation-tile";
import { conversationSideOf } from "@/components/courier/use-courier-exchange-peers";
import type { ChatMessageScrollRequest } from "@/components/chat/chat-messages";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { makeAgentConversationTileRef } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import {
  EMPTY_CHAT_RECORD_REFS,
  type ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";

const graph = vi.hoisted(() => ({
  events: [] as ReadonlyArray<CommGraphEvent>,
  scrollRequests: [] as Array<unknown>,
  messages: [] as Array<ReadonlyArray<ChatMessage>>,
  instanceIds: [] as Array<string>,
  visible: [] as Array<boolean>,
  history: "complete" as "loading" | "complete" | "unavailable",
  closeCalls: [] as Array<string>,
}));

vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-agents", () => ({
  useCommGraphAgents: () => ({ hostIds: ["host-a"] }),
}));
vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-snapshot", () => ({
  useCommGraphComposition: () => ({
    snapshot: { events: graph.events },
    history: graph.history,
  }),
  // These cases cover whole-feed landing behavior; leave no relay so the tile
  // selects that path without needing a host client fixture.
  useCommGraphRelayHostIds: () => ({ relayHostIds: [], directory: [] }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-close-canvas-tile-with-nested-focus",
  () => ({
    useCloseCanvasTileWithNestedFocus: () => (provenance: string) =>
      graph.closeCalls.push(provenance),
  }),
);
vi.mock("@/components/chat/chat-messages", () => ({
  ChatMessages: (props: {
    readonly scrollRequest: unknown;
    readonly onReaderMoved: () => void;
    readonly onScrollRequestSettled: (requestId: number) => void;
    readonly messages: ReadonlyArray<ChatMessage>;
    readonly instanceId: string;
    readonly visible: boolean;
  }) => {
    graph.scrollRequests.push(props.scrollRequest);
    graph.messages.push(props.messages);
    graph.instanceIds.push(props.instanceId);
    graph.visible.push(props.visible);
    return (
      <div
        data-testid="conversation-list"
        data-instance-id={props.instanceId}
        data-visible={props.visible}
      >
        <button type="button" onClick={props.onReaderMoved}>
          Reader moved
        </button>
        <button
          type="button"
          onClick={() => {
            if (
              typeof props.scrollRequest === "object" &&
              props.scrollRequest !== null &&
              "requestId" in props.scrollRequest &&
              typeof props.scrollRequest.requestId === "number"
            ) {
              props.onScrollRequestSettled(props.scrollRequest.requestId);
            }
          }}
        >
          Settled
        </button>
      </div>
    );
  },
}));

const EPIC_ID = "agent-conversation-landing";
const TILE = makeAgentConversationTileRef({
  epicId: EPIC_ID,
  fromChatId: "launch",
  toChatId: "changelog",
  name: "Launch ⇄ Changelog",
});
const BASE_CHATS = [
  chatProjection("launch", { title: "Launch", chatKind: "bot" }),
  chatProjection("changelog", { title: "Changelog", chatKind: "bot" }),
];

interface TileHarnessOptions {
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly chatRecordRefs: ChatRecordRefs;
  readonly node: typeof TILE;
  readonly isActive: boolean;
  readonly paneVisible: boolean;
  readonly tabSelected: boolean;
  readonly snapshotLoaded: boolean | undefined;
  readonly chatRecordListAuthoritative: boolean;
}

interface TileRenderOptions {
  readonly handle: OpenEpicStoreHandle;
  readonly node: typeof TILE;
  readonly isActive: boolean;
  readonly paneVisible: boolean;
  readonly tabSelected: boolean;
}

function isMessageScrollRequest(
  value: unknown,
): value is Extract<ChatMessageScrollRequest, { kind: "message" }> {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "message" &&
    "messageId" in value &&
    typeof value.messageId === "string"
  );
}

function conversationEvent(
  id: number,
  senderAgentId: string,
  receiverAgentId: string,
): CommGraphEvent {
  return {
    hostId: "host-a",
    id,
    kind: "a2a_message",
    timestamp: id * 10,
    senderAgentId,
    receiverAgentId,
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: `${senderAgentId} to ${receiverAgentId} ${id}`,
    noticeReason: null,
    originKind: "gui_message",
    originChatId: receiverAgentId,
    originRefId: `receipt-${id}`,
    peerEpicId: null,
  };
}

function tileUI(options: TileRenderOptions): ReactNode {
  return (
    <AgentConversationTile
      node={options.node}
      viewTabId="conversation-view-tab"
      paneId="conversation-pane"
      isActive={options.isActive}
    />
  );
}

function renderTile(options: TileRenderOptions): RenderResult {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Providers(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={client}>
        <EpicSessionContext value={options.handle}>
          <PaneVisibilityContext value={options.paneVisible}>
            <TabBodySelectedContext value={options.tabSelected}>
              {props.children}
            </TabBodySelectedContext>
          </PaneVisibilityContext>
        </EpicSessionContext>
      </QueryClientProvider>
    );
  }
  return render(
    <AgentConversationTile
      node={options.node}
      viewTabId="conversation-view-tab"
      paneId="conversation-pane"
      isActive={options.isActive}
    />,
    { wrapper: Providers },
  );
}

function mount(options: TileHarnessOptions): {
  readonly handle: OpenEpicStoreHandle;
  readonly view: RenderResult;
} {
  warmEpic(EPIC_ID, options.chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("task missing");
  handleHostIds.set(handle, "host-a");
  handle.store.setState({
    chatRecordRefs: options.chatRecordRefs,
    snapshotLoaded: options.snapshotLoaded ?? true,
    chatRecordListAuthoritative: options.chatRecordListAuthoritative,
  });
  return {
    handle,
    view: renderTile({
      handle,
      node: options.node,
      isActive: options.isActive,
      paneVisible: options.paneVisible,
      tabSelected: options.tabSelected,
    }),
  };
}

function baseOptions(node: typeof TILE): TileHarnessOptions {
  return {
    chats: BASE_CHATS,
    chatRecordRefs: EMPTY_CHAT_RECORD_REFS,
    node,
    isActive: true,
    paneVisible: true,
    tabSelected: true,
    snapshotLoaded: undefined,
    chatRecordListAuthoritative: false,
  };
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  graph.events = [];
  graph.scrollRequests = [];
  graph.messages = [];
  graph.instanceIds = [];
  graph.visible = [];
  graph.history = "complete";
  graph.closeCalls = [];
  useAgentConversationFocus.setState({ targets: {} });
});

describe("agent conversation landing and tile context", () => {
  it("does not request a late target after the reader moves first", () => {
    useAgentConversationFocus.getState().focus(TILE.id, "receipt-2");
    graph.events = [conversationEvent(1, "launch", "changelog")];
    const { handle, view } = mount(baseOptions(TILE));
    expect(graph.scrollRequests.at(-1)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reader moved" }));
    graph.events = [
      conversationEvent(1, "launch", "changelog"),
      conversationEvent(2, "launch", "changelog"),
    ];
    view.rerender(
      tileUI({
        handle,
        node: TILE,
        isActive: true,
        paneVisible: true,
        tabSelected: true,
      }),
    );

    expect(graph.scrollRequests.at(-1)).toBeNull();
  });

  it("issues a message scroll request when the target row arrives first", () => {
    useAgentConversationFocus.getState().focus(TILE.id, "receipt-2");
    graph.events = [conversationEvent(1, "launch", "changelog")];
    const { handle, view } = mount(baseOptions(TILE));
    graph.events = [
      conversationEvent(1, "launch", "changelog"),
      conversationEvent(2, "launch", "changelog"),
    ];
    view.rerender(
      tileUI({
        handle,
        node: TILE,
        isActive: true,
        paneVisible: true,
        tabSelected: true,
      }),
    );

    const request = graph.scrollRequests.at(-1);
    if (!isMessageScrollRequest(request)) {
      throw new Error("the target row did not request a message scroll");
    }
    expect(request.messageId).toContain("agent-conversation:");
  });

  it("does not issue a second landing after remounting a tile", () => {
    useAgentConversationFocus.getState().focus(TILE.id, "receipt-1");
    graph.events = [conversationEvent(1, "launch", "changelog")];
    const { handle, view } = mount(baseOptions(TILE));
    const request = graph.scrollRequests.at(-1);
    if (!isMessageScrollRequest(request)) {
      throw new Error("the first mount did not request the target row");
    }
    fireEvent.click(screen.getByRole("button", { name: "Reader moved" }));
    view.unmount();
    graph.scrollRequests = [];

    renderTile({
      handle,
      node: TILE,
      isActive: true,
      paneVisible: true,
      tabSelected: true,
    });

    expect(graph.scrollRequests.at(-1)).toBeNull();
  });

  it("keeps the list state under each tab instance rather than the pane", () => {
    graph.events = [conversationEvent(1, "launch", "changelog")];
    const { view } = mount(baseOptions(TILE));
    const second = makeAgentConversationTileRef({
      epicId: EPIC_ID,
      fromChatId: "launch",
      toChatId: "changelog",
      name: "Launch ⇄ Changelog copy",
    });
    graph.instanceIds = [];
    view.rerender(
      <>
        <AgentConversationTile
          node={TILE}
          viewTabId="view-tab"
          paneId="pane"
          isActive
        />
        <AgentConversationTile
          node={second}
          viewTabId="view-tab"
          paneId="pane"
          isActive={false}
        />
      </>,
    );

    expect(graph.instanceIds).toContain(TILE.instanceId);
    expect(graph.instanceIds).toContain(second.instanceId);
    expect(new Set(graph.instanceIds)).toEqual(
      new Set([TILE.instanceId, second.instanceId]),
    );
    expect(graph.visible.at(-1)).toBe(true);
  });

  it("includes a bot's thread on another computer, and excludes unlisted and ambiguous ones", () => {
    const chats = [
      chatProjection("launch", {
        title: "Launch",
        chatKind: "bot",
        hostId: "host-a",
        userId: "owner-a",
      }),
      chatProjection("changelog", {
        title: "Changelog",
        chatKind: "bot",
        hostId: "host-a",
        userId: "owner-a",
      }),
      chatProjection("listed-thread", {
        title: "Listed thread",
        chatKind: "thread",
        threadOf: "changelog",
        hostId: "host-a",
        userId: "owner-a",
      }),
      chatProjection("moved-thread", {
        title: "Moved thread",
        chatKind: "thread",
        threadOf: "changelog",
        hostId: "host-b",
        userId: "owner-a",
      }),
      chatProjection("wrong-owner-thread", {
        title: "Wrong owner",
        chatKind: "thread",
        threadOf: "changelog",
        hostId: "host-a",
        userId: "owner-b",
      }),
      chatProjection("ambiguous-thread", {
        title: "Ambiguous",
        chatKind: "thread",
        threadOf: "changelog",
        hostId: "host-a",
        userId: "owner-a",
      }),
      chatProjection("shared-bot", {
        title: "Shared bot",
        chatKind: "bot",
        hostId: "host-a",
        userId: "owner-a",
      }),
    ];
    const refs: ChatRecordRefs = {
      ...EMPTY_CHAT_RECORD_REFS,
      byKey: {
        localBot: {
          chatId: "shared-bot",
          ownerUserId: "owner-a",
          hostId: "host-a",
          ownerEpoch: 0,
          title: "Shared bot",
          publicId: null,
          pendingMove: false,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: null,
          readById: null,
        },
        foreign: {
          chatId: "ambiguous-thread",
          ownerUserId: "owner-b",
          hostId: "host-b",
          ownerEpoch: 0,
          title: "Other owner copy",
          publicId: null,
          pendingMove: false,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: null,
          readById: null,
        },
        foreignBot: {
          chatId: "shared-bot",
          ownerUserId: "owner-b",
          hostId: "host-b",
          ownerEpoch: 0,
          title: "Foreign bot",
          publicId: null,
          pendingMove: false,
          listedHarnessId: null,
          runSettingsSummary: null,
          deltaSeq: null,
          readById: null,
        },
      },
    };
    graph.events = [
      conversationEvent(1, "launch", "listed-thread"),
      conversationEvent(2, "launch", "moved-thread"),
      conversationEvent(3, "wrong-owner-thread", "launch"),
      conversationEvent(5, "launch", "changelog"),
      conversationEvent(6, "launch", "shared-bot"),
    ];
    const { handle } = mount({
      ...baseOptions(TILE),
      chats,
      chatRecordRefs: refs,
    });

    const renderedMessages = graph.messages.at(-1) ?? [];
    const messageText = renderedMessages.flatMap((row) =>
      row.segments.flatMap((segment) =>
        segment.kind === "tool" && segment.agentMessageSend !== null
          ? [segment.agentMessageSend.message]
          : [],
      ),
    );
    expect(messageText).toEqual([
      "launch to listed-thread 1",
      "launch to moved-thread 2",
      "launch to changelog 5",
    ]);

    expect(
      conversationSideOf(handle.store.getState(), "changelog", "launch"),
    ).toContain("listed-thread");
  });

  it("passes inactive state and hidden visibility into the transcript", () => {
    graph.events = [conversationEvent(1, "launch", "changelog")];
    mount({ ...baseOptions(TILE), isActive: false, tabSelected: false });
    const list = screen.getByTestId("conversation-list");
    expect(list.getAttribute("data-visible")).toBe("false");
    expect(document.querySelector('[data-active="false"]')).not.toBeNull();
  });

  it("shows no notice for a side missing from the task's lists without a retraction", () => {
    graph.events = [conversationEvent(1, "launch", "changelog")];
    mount({
      ...baseOptions(TILE),
      chats: [BASE_CHATS[0]],
      chatRecordListAuthoritative: true,
      snapshotLoaded: true,
    });
    expect(screen.queryByTestId("agent-conversation-gone")).toBeNull();
    expect(screen.getByTestId("conversation-list")).toBeTruthy();
    expect(graph.messages.at(-1)).toHaveLength(1);
  });

  it("keeps loaded messages visible when the missing chat is retracted", () => {
    graph.events = [conversationEvent(1, "launch", "changelog")];
    const { handle } = mount({
      ...baseOptions(TILE),
      chats: BASE_CHATS,
      snapshotLoaded: true,
    });
    const listBefore = screen.getByTestId("conversation-list");
    act(() => {
      handle.store.setState({
        chatRetractions: {
          changelog: { "host-other": { "user-1": "deleted" } },
        },
      });
    });
    expect(
      screen.getByText(
        "A bot or thread in this conversation is no longer in the task.",
      ),
    ).toBeTruthy();
    // The same list, not a new one: the reader keeps their place.
    expect(screen.getByTestId("conversation-list")).toBe(listBefore);
    expect(graph.messages.at(-1)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(graph.closeCalls).toEqual(["user"]);
  });

  describe("when only the task's unarchived chats are listed", () => {
    const GONE_LINE =
      "A bot or thread in this conversation is no longer in the task.";
    const OWNED_CHATS = BASE_CHATS.map((chat) => ({
      ...chat,
      userId: "user-a",
    }));
    const WITHOUT_CHANGELOG = [OWNED_CHATS[0]];

    function removeChangelog(
      handle: OpenEpicStoreHandle,
      facts: Partial<OpenEpicState>,
    ): void {
      act(() => {
        handle.store.setState({
          chats: {
            allIds: ["launch"],
            byId: { launch: OWNED_CHATS[0] },
          },
          ...facts,
        });
      });
    }

    function mountUnarchived(chats: ReadonlyArray<ChatProjection>) {
      graph.events = [conversationEvent(1, "launch", "changelog")];
      const mounted = mount({
        ...baseOptions(TILE),
        chats,
        snapshotLoaded: true,
      });
      act(() => {
        mounted.handle.store.setState({ chatListCoverage: "unarchived" });
      });
      return mounted;
    }

    it("shows no line even once this app has deleted the chat the tab saw held on that side, and keeps the list", () => {
      const { handle } = mountUnarchived(OWNED_CHATS);
      const listBefore = screen.getByTestId("conversation-list");

      removeChangelog(handle, {
        confirmedChatDeletions: [
          {
            ownerUserId: "user-a",
            originHostId: "host-a",
            chatId: "changelog",
          },
        ],
      });

      expect(screen.queryByText(GONE_LINE)).toBeNull();
      expect(screen.getByTestId("conversation-list")).toBe(listBefore);
    });

    it("shows no line when a tab's side is another host's archived chat and this app deletes the same-id chat it holds", () => {
      const { handle } = mountUnarchived(OWNED_CHATS);

      act(() => {
        handle.store.getState().applyConfirmedChatMutation({
          kind: "remove",
          ownerUserId: "user-a",
          originHostId: "host-a",
          chatId: "changelog",
        });
        handle.store.setState({
          chats: {
            allIds: ["launch"],
            byId: { launch: OWNED_CHATS[0] },
          },
        });
      });

      expect(screen.queryByText(GONE_LINE)).toBeNull();
      expect(graph.messages.at(-1)).toHaveLength(1);
    });

    it("shows no line for a retraction of another computer's copy of the id", () => {
      const { handle } = mountUnarchived(OWNED_CHATS);

      removeChangelog(handle, {
        chatRetractions: {
          changelog: { "host-other": { "user-a": "deleted" } },
        },
      });

      expect(screen.queryByText(GONE_LINE)).toBeNull();
    });

    it("shows no line when this app deleted another host's chat of that id", () => {
      const { handle } = mountUnarchived(OWNED_CHATS);

      removeChangelog(handle, {
        confirmedChatDeletions: [
          {
            ownerUserId: "user-a",
            originHostId: "host-b",
            chatId: "changelog",
          },
        ],
      });

      expect(screen.queryByText(GONE_LINE)).toBeNull();
    });

    it("shows no line for a side the tab never saw held, whatever was deleted", () => {
      const { handle } = mountUnarchived(WITHOUT_CHANGELOG);

      act(() => {
        handle.store.setState({
          confirmedChatDeletions: [
            {
              ownerUserId: "user-a",
              originHostId: "host-a",
              chatId: "changelog",
            },
          ],
        });
      });

      expect(screen.queryByText(GONE_LINE)).toBeNull();
    });
  });

  it("keeps a missing side in loading state until the snapshot is loaded", () => {
    graph.history = "loading";
    mount({
      ...baseOptions(TILE),
      chats: [BASE_CHATS[0]],
      snapshotLoaded: false,
    });
    expect(screen.getByText("Loading this task's messages…")).toBeTruthy();
    expect(
      screen.queryByText(
        "A bot or thread in this conversation is no longer in the task.",
      ),
    ).toBeNull();
  });
});
