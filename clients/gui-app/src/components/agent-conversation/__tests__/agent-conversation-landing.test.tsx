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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostCommunicationGraphCloudFeedEvent,
  HostCommunicationGraphPairPageResponseV21,
} from "@traycer/protocol/host/epic/communication-graph";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  pairCursor,
  pairEvent,
  pairPosition,
  type PairPosition,
} from "./pair-read-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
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
  /** Which read serves the tab: pair or feed pages. */
  read: "pair" as "pair" | "feed",
  events: [] as ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  /** The newest messages never come back. */
  pending: false,
  feeds: [] as CommGraphCloudSubscriptionRequest[],
  scrollRequests: [] as Array<unknown>,
  messages: [] as Array<ReadonlyArray<ChatMessage>>,
  instanceIds: [] as Array<string>,
  visible: [] as Array<boolean>,
  closeCalls: [] as Array<string>,
  /** Resolves when the pair read is first asked for. */
  asked: Promise.resolve(),
  onAsked: (): void => undefined,
  /** Whether the fallback page was requested. */
  fed: false,
  window: null as HostCommunicationGraphPairPageResponseV21 | null,
  reads: [] as Array<"newest" | "around">,
  newestBefore: null as PairPosition | null,
}));

vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-agents", () => ({
  useCommGraphAgents: () => ({ hostIds: ["host-a"] }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => {
  // The cloud's side of the read: it answers for the chats it was asked about.
  const client = {
    requestWithOptions: (
      method: string,
      params:
        | {
            readonly sides: {
              readonly a: ReadonlyArray<string>;
              readonly b: ReadonlyArray<string>;
            };
            readonly around?: object;
          }
        | { readonly eventIds: ReadonlyArray<string> },
    ) => {
      if (
        method === "host.communicationGraph.readDetails" &&
        "eventIds" in params
      ) {
        return Promise.resolve({
          settledCount: params.eventIds.length,
          entries: graph.events
            .filter((row) => params.eventIds.includes(row.eventId))
            .map(
              ({
                eventId,
                messageText,
                originKind,
                originChatId,
                originRefId,
              }) => ({
                eventId,
                messageText,
                originKind,
                originChatId,
                originRefId,
              }),
            ),
        });
      }
      if (method === "host.communicationGraph.readPage") {
        graph.fed = true;
        graph.onAsked();
        if (graph.pending) return new Promise<never>(() => undefined);
        return Promise.resolve({
          taskId: "task",
          events: graph.events.map(
            ({
              messageText: _messageText,
              originKind: _originKind,
              originChatId: _originChatId,
              originRefId: _originRefId,
              ...row
            }) => ({ ...row, peerEnd: null }),
          ),
          next: null,
          resumeCursor: pairCursor(graph.events.at(-1)?.ingestVersion ?? 0),
          chats: [],
        });
      }
      if (graph.read === "feed") {
        return Promise.resolve({
          result: "unavailable" as const,
          reason: "server-unsupported" as const,
        });
      }
      graph.onAsked();
      if (!("sides" in params)) throw new Error("expected a pair page");
      if (graph.pending) return new Promise<never>(() => undefined);
      if (params.around !== undefined && graph.window !== null) {
        graph.reads.push("around");
        return Promise.resolve(graph.window);
      }
      graph.reads.push("newest");
      const { a, b } = params.sides;
      const between = (from: string | null, to: string | null): boolean =>
        from !== null && to !== null && a.includes(from) && b.includes(to);
      return Promise.resolve({
        result: "page" as const,
        events: graph.events.filter(
          (row) =>
            between(row.senderAgentId, row.receiverAgentId) ||
            between(row.receiverAgentId, row.senderAgentId),
        ),
        next: graph.newestBefore,
        resumeCursor: null,
      });
    },
  };
  return { useHostClientForHostId: () => client };
});
vi.mock(
  "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot",
  async () => {
    const { personComputer, relaysThrough } =
      await import("@/lib/comm-graph/__tests__/listed-computers");
    const NOTHING_HELD: ReadonlyArray<never> = [];
    const relays = {
      relays: relaysThrough([personComputer("host-a")]),
      awaitsList: false,
      noneDialable: false,
    };
    return {
      UNDELIVERABLE_STATUSES: new Set<string>(),
      sharedGraphRelays: () => relays.relays,
      useCommGraphRelays: () => relays,
      useHeldCommGraphEvents: () => NOTHING_HELD,
    };
  },
);
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => vi.fn(),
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
): HostCommunicationGraphCloudFeedEvent {
  return pairEvent({
    id,
    from: senderAgentId,
    to: receiverAgentId,
    messageText: `${senderAgentId} to ${receiverAgentId} ${id}`,
    originRefId: `receipt-${id}`,
  });
}

/** Applies what the pair read answered, then checks what the list was handed. */
async function drawnMessages(count: number): Promise<void> {
  await askedPage();
  expect(graph.messages.at(-1)).toHaveLength(count);
}

async function askedPage(): Promise<void> {
  // A refusal has to reach the reducer before it can request the fallback.
  await act(async () => {});
  await act(() => graph.asked);
}

/** A message arriving on the live tail of the opened page. */
function arrive(row: HostCommunicationGraphCloudFeedEvent): void {
  act(() => graph.feeds.at(-1)?.handlers.onEvent(row));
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

beforeEach(() => {
  graph.asked = new Promise<void>((resolve) => {
    graph.onAsked = resolve;
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "v@example.com" },
      { userId: "viewer", username: "Viewer" },
      [],
    );
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    graph.feeds.push(request);
    return { close: () => undefined };
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  __setCommGraphCloudSubscriptionOpenerForTests(null);
  useAuthStore.getState().setSignedOut();
  graph.events = [];
  graph.pending = false;
  graph.fed = false;
  graph.feeds = [];
  graph.scrollRequests = [];
  graph.messages = [];
  graph.instanceIds = [];
  graph.visible = [];
  graph.closeCalls = [];
  if (graph.window !== null) publishEnvironmentArmScope(null, "ready", true);
  graph.window = null;
  graph.reads = [];
  graph.newestBefore = null;
  useAgentConversationFocus.setState({ targets: {} });
});

it("keeps the ordinary tail while a link shows a stretch of older rows", async () => {
  graph.read = "pair";
  publishEnvironmentArmScope(null, "ready", false);
  graph.events = [conversationEvent(100, "launch", "changelog")];
  graph.newestBefore = pairPosition(90);
  const target = {
    kind: "receipt" as const,
    senderAgentId: "launch",
    receiverAgentId: "changelog",
    messageId: "receipt-32",
    requestId: 700,
  };
  useAgentConversationFocus.setState({ targets: { [TILE.id]: target } });
  graph.window = {
    result: "page",
    events: [
      pairEvent({
        id: 32,
        from: "launch",
        to: "changelog",
        messageText: "The linked row",
        originRefId: target.messageId,
      }),
    ],
    next: pairPosition(20),
    newer: pairPosition(50),
    anchor: pairPosition(32),
    resumeCursor: pairCursor(100),
  };
  mount(baseOptions(TILE));
  await askedPage();
  expect(graph.reads.toSorted()).toEqual(["around", "newest"]);
  expect(graph.scrollRequests.at(-1)).toMatchObject({
    kind: "message",
    requestId: target.requestId,
  });
  expect(graph.messages.at(-1)).toHaveLength(1);
  expect(graph.feeds).toHaveLength(1);

  arrive(conversationEvent(45, "launch", "changelog"));
  expect(graph.messages.at(-1)).toHaveLength(2);
  expect(graph.feeds).toHaveLength(1);
});

describe.each(["pair", "feed"] as const)(
  "agent conversation landing and tile context, read from the %s",
  (read) => {
    beforeEach(() => {
      graph.read = read;
    });

    it("does not request a late target after the reader moves first", async () => {
      useAgentConversationFocus.getState().focus(TILE.id, "receipt-2");
      graph.events = [conversationEvent(1, "launch", "changelog")];
      mount(baseOptions(TILE));
      await drawnMessages(1);
      expect(graph.scrollRequests.at(-1)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Reader moved" }));
      arrive(conversationEvent(2, "launch", "changelog"));
      await drawnMessages(2);

      expect(graph.scrollRequests.at(-1)).toBeNull();
    });

    it("issues a message scroll request when the target row arrives first", async () => {
      useAgentConversationFocus.getState().focus(TILE.id, "receipt-2");
      graph.events = [conversationEvent(1, "launch", "changelog")];
      mount(baseOptions(TILE));
      await drawnMessages(1);
      arrive(conversationEvent(2, "launch", "changelog"));
      await drawnMessages(2);

      const request = graph.scrollRequests.at(-1);
      if (!isMessageScrollRequest(request)) {
        throw new Error("the target row did not request a message scroll");
      }
      expect(request.messageId).toContain("agent-conversation:");
    });

    it("does not issue a second landing after remounting a tile", async () => {
      useAgentConversationFocus.getState().focus(TILE.id, "receipt-1");
      graph.events = [conversationEvent(1, "launch", "changelog")];
      const { handle, view } = mount(baseOptions(TILE));
      await drawnMessages(1);
      const request = graph.scrollRequests.at(-1);
      if (!isMessageScrollRequest(request)) {
        throw new Error("the first mount did not request the target row");
      }
      fireEvent.click(screen.getByRole("button", { name: "Reader moved" }));
      view.unmount();
      graph.scrollRequests = [];
      graph.messages = [];

      renderTile({
        handle,
        node: TILE,
        isActive: true,
        paneVisible: true,
        tabSelected: true,
      });
      await drawnMessages(1);

      expect(graph.scrollRequests.at(-1)).toBeNull();
    });

    it("keeps the list state under each tab instance rather than the pane", async () => {
      graph.events = [conversationEvent(1, "launch", "changelog")];
      const { view } = mount(baseOptions(TILE));
      await drawnMessages(1);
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

      await askedPage();

      expect(new Set(graph.instanceIds)).toEqual(
        new Set([TILE.instanceId, second.instanceId]),
      );
      expect(graph.visible.at(-1)).toBe(true);
    });

    it("includes a bot's thread on another computer, and excludes unlisted and ambiguous ones", async () => {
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

      await drawnMessages(3);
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

    it("passes inactive state and hidden visibility into the transcript", async () => {
      graph.events = [conversationEvent(1, "launch", "changelog")];
      mount({ ...baseOptions(TILE), isActive: false, tabSelected: false });
      await drawnMessages(1);
      const list = screen.getByTestId("conversation-list");
      expect(list.getAttribute("data-visible")).toBe("false");
      expect(document.querySelector('[data-active="false"]')).not.toBeNull();
    });

    it("shows no notice for a side missing from the task's lists without a retraction", async () => {
      graph.events = [conversationEvent(1, "launch", "changelog")];
      mount({
        ...baseOptions(TILE),
        chats: [BASE_CHATS[0]],
        chatRecordListAuthoritative: true,
        snapshotLoaded: true,
      });
      expect(screen.queryByTestId("agent-conversation-gone")).toBeNull();
      await drawnMessages(1);
      expect(screen.getByTestId("conversation-list")).toBeTruthy();
    });

    it("keeps loaded messages visible when the missing chat is retracted", async () => {
      graph.events = [conversationEvent(1, "launch", "changelog")];
      const { handle } = mount({
        ...baseOptions(TILE),
        chats: BASE_CHATS,
        snapshotLoaded: true,
      });
      await drawnMessages(1);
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

    it("keeps a missing side in loading state until the snapshot is loaded", async () => {
      graph.pending = true;
      mount({
        ...baseOptions(TILE),
        chats: [BASE_CHATS[0]],
        snapshotLoaded: false,
      });
      await askedPage();
      expect(graph.fed).toBe(read === "feed");
      expect(screen.getByText("Loading this task's messages…")).toBeTruthy();
      expect(
        screen.queryByText(
          "A bot or thread in this conversation is no longer in the task.",
        ),
      ).toBeNull();
    });
  },
);
