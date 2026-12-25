import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  answerRow,
  askingRow,
} from "@/components/chat/__tests__/request-answer-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { useDrawnReplyQuoteReader } from "@/components/chat/drawn-reply-quote";
import { useChatFindController } from "@/components/chat/use-chat-find-controller";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import { openBotSession } from "@/components/courier/__tests__/courier-bot-session-fixture";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FULLY_LOADED_TRANSCRIPT } from "@/components/chat/chat-find-index";
import type { ChatFindIndexRead } from "@/components/chat/chat-find-index";
import type { ChatFindAdapter } from "@/components/chat/chat-find-adapter";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { TileFindAdapter } from "@/stores/tile-find";
import { useAuthStore } from "@/stores/auth/auth-store";
import { settlement } from "@/stores/chats/__tests__/request-test-support";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const TILE_ID = "reply-quote-live-find-tile";
const EMPTY_IDS: ReadonlySet<string> = new Set();
const NO_COVERAGE = (): null => null;
const NO_SLICE_CHANGE = (): "unchanged" => "unchanged";
const NO_MEMBER_NAME = (_id: string): null => null;
const GET_SCROLLER = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-find-scroller]");
const GET_FIND_PLACEMENT = () => FULLY_LOADED_TRANSCRIPT;
const NO_INDEX_JUMP = (_target: string): void => undefined;
const NO_INDEX_READ = (_read: ChatFindIndexRead | null): void => undefined;
const SETTLE_SCROLL = (
  _location: unknown,
  afterSettle: () => void,
  _onCancelled: () => void,
): void => afterSettle();
const CANCEL_NAVIGATION = (): void => undefined;
const NO_NAVIGATION_GENERATION = (): number => 0;
const KEEP_ACTIVE_USER_MESSAGE = (_next: string | null): void => undefined;
const NO_SUBAGENT_VIEW = (): HTMLElement | null => null;

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function messageWithText(id: string, text: string): ChatMessage {
  return {
    ...makeMessage(1, "user"),
    id,
    content: text,
    structuredContent: {
      type: "doc",
      content: [paragraph(text)],
    },
  };
}

function replyToPerson(
  targetId: string,
  text: string,
  author: string,
): ChatMessage {
  return {
    ...messageWithText("reply-1", "Thanks, ship it."),
    structuredContent: {
      type: "doc",
      content: [
        courierReplyQuoteNode({
          author,
          text,
          quoted: { kind: "message", messageId: targetId },
        }),
        paragraph("Thanks, ship it."),
      ],
    },
  };
}

function FindChild(props: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly reply: ChatMessage;
}): ReactNode {
  const drawnReplyQuote = useDrawnReplyQuoteReader();
  const messagesRef = useRef(props.messages);
  const rowIndexByKeyRef = useRef(
    new Map(
      props.messages.map((message, index) => [message.id, index] as const),
    ),
  );
  useLayoutEffect(() => {
    messagesRef.current = props.messages;
    rowIndexByKeyRef.current = new Map(
      props.messages.map((message, index) => [message.id, index]),
    );
  }, [props.messages]);
  const backgroundToolBlockIdsRef = useRef(EMPTY_IDS);
  useChatFindController({
    instanceId: TILE_ID,
    messages: props.messages,
    messagesRef,
    transcriptRef: messagesRef,
    backgroundToolBlockIds: EMPTY_IDS,
    backgroundToolBlockIdsRef,
    splitLongTurns: true,
    drawnReplyQuote,
    isBotConversationRow: () => false,
    getFindCoverageMessage: NO_COVERAGE,
    getFindPlacement: GET_FIND_PLACEMENT,
    requestIndexJump: NO_INDEX_JUMP,
    requestIndexRead: NO_INDEX_READ,
    rowIndexByKeyRef,
    getTopVisibleMessageId: () => null,
    visible: true,
    getFirstRowKey: () => null,
    revealRowInSlice: NO_SLICE_CHANGE,
    openFoldOverRow: () => undefined,
    getScroller: GET_SCROLLER,
    scrollToLocation: SETTLE_SCROLL,
    cancelManualNavigation: CANCEL_NAVIGATION,
    getNavigationGeneration: NO_NAVIGATION_GENERATION,
    setScrolledActiveUserMessageIdIfChanged: KEEP_ACTIVE_USER_MESSAGE,
    openSubagentId: null,
    getSubagentViewRoot: NO_SUBAGENT_VIEW,
  });
  return <UserMessageBody actions={null} message={props.reply} />;
}

function renderFind(input: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly reply: ChatMessage;
  readonly memberName: (id: string) => string | null;
  readonly tileFindContext: TileFindContextValue;
  readonly session: OpenEpicStoreHandle;
  readonly queryClient: QueryClient;
}) {
  return render(
    <HydrationTree
      messages={input.messages}
      reply={input.reply}
      memberName={input.memberName}
      tileFindContext={input.tileFindContext}
      session={input.session}
      queryClient={input.queryClient}
    />,
  );
}

function storedAdapter(adapter: TileFindAdapter | null): ChatFindAdapter {
  if (adapter === null) throw new Error("chat find adapter did not register");
  return adapter as ChatFindAdapter;
}

function storeRegistration(): {
  readonly register: (adapter: TileFindAdapter) => () => void;
  readonly getAdapter: () => ChatFindAdapter;
} {
  let adapter: TileFindAdapter | null = null;
  return {
    register: (next) => {
      adapter = next;
      return () => {
        if (adapter === next) adapter = null;
      };
    },
    getAdapter: () => storedAdapter(adapter),
  };
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ profile: null });
});

describe("open chat find and a reply quote", () => {
  it("adds the loaded quoted author without changing the open query", async () => {
    useAuthStore.setState({
      profile: {
        userId: "viewer-1",
        userName: "Viewer",
        email: "viewer@example.com",
      },
    });
    const body = messageWithText("body-message", "Dana has another update.");
    const reply = replyToPerson(
      "original-message",
      "The release is ready.",
      "Teammate",
    );
    const initial = [body, reply];
    const registration = storeRegistration();
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: TILE_ID,
      registerAdapter: registration.register,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const session = openBotSession("Release helper");
    const view = renderFind({
      messages: initial,
      reply,
      memberName: NO_MEMBER_NAME,
      tileFindContext,
      queryClient,
      session,
    });
    const adapter = registration.getAdapter();

    act(() => {
      void adapter.search({ requestId: 1, query: "Dana", matchCase: false });
    });
    await waitFor(() => expect(adapter.getSnapshot().total).toBe(1));

    const original = {
      ...messageWithText("original-message", "The release is ready."),
      senderUserId: "member-2",
      senderLabel: "Dana",
    };
    view.rerender(
      <HydrationTree
        messages={[body, original, reply]}
        reply={reply}
        memberName={NO_MEMBER_NAME}
        tileFindContext={tileFindContext}
        queryClient={queryClient}
        session={session}
      />,
    );
    await waitFor(() => expect(adapter.getSnapshot().total).toBe(2));
    expect(registration.getAdapter()).toBe(adapter);
    expect(adapter.getSnapshot().query).toBe("Dana");
  });

  it("uses a renamed member in an open query without changing the rows or query", async () => {
    useAuthStore.setState({
      profile: {
        userId: "member-2",
        userName: "Viewer",
        email: "viewer@example.com",
      },
    });
    const reply = replyToPerson(
      requestAnswerMessageId("request-1"),
      "I voted Tuesday.",
      "Teammate",
    );
    const messages = [
      askingRow("question", "request-1", settlement({ by: "owner" })),
      { ...makeMessage(2, "assistant"), id: "between-question-and-answer" },
      answerRow("request-1", 5_000),
      reply,
    ];
    const registration = storeRegistration();
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: TILE_ID,
      registerAdapter: registration.register,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const session = openBotSession("Release helper");
    const initialName = NO_MEMBER_NAME;
    const view = renderFind({
      messages,
      reply,
      memberName: initialName,
      tileFindContext,
      queryClient,
      session,
    });
    const adapter = registration.getAdapter();

    act(() => {
      void adapter.search({
        requestId: 1,
        query: "Priya Owner",
        matchCase: false,
      });
    });
    await waitFor(() =>
      expect(adapter.getSnapshot().query).toBe("Priya Owner"),
    );
    expect(adapter.getSnapshot().total).toBe(0);

    view.rerender(
      <HydrationTree
        messages={messages}
        reply={reply}
        memberName={(id) => (id === "owner-1" ? "Priya Owner" : null)}
        tileFindContext={tileFindContext}
        queryClient={queryClient}
        session={session}
      />,
    );
    await waitFor(() => expect(adapter.getSnapshot().total).toBe(1));
    expect(registration.getAdapter()).toBe(adapter);
    expect(adapter.getSnapshot().query).toBe("Priya Owner");
  });

  it("adds the viewer answer attribution when the asking block arrives", async () => {
    useAuthStore.setState({
      profile: {
        userId: "owner-1",
        userName: "Avery",
        email: "owner@example.com",
      },
    });
    const reply = replyToPerson(
      requestAnswerMessageId("request-1"),
      "I voted Tuesday.",
      "Teammate",
    );
    const initial = [answerRow("request-1", 5_000), reply];
    const registration = storeRegistration();
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: TILE_ID,
      registerAdapter: registration.register,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const session = openBotSession("Release helper");
    const view = renderFind({
      messages: initial,
      reply,
      memberName: NO_MEMBER_NAME,
      tileFindContext,
      queryClient,
      session,
    });
    const adapter = registration.getAdapter();

    act(() => {
      void adapter.search({ requestId: 1, query: "You", matchCase: false });
    });
    await waitFor(() => expect(adapter.getSnapshot().query).toBe("You"));
    expect(adapter.getSnapshot().total).toBe(0);

    view.rerender(
      <HydrationTree
        messages={[
          askingRow("question", "request-1", settlement({ by: "owner" })),
          { ...makeMessage(2, "assistant"), id: "between-question-and-answer" },
          ...initial,
        ]}
        reply={reply}
        memberName={NO_MEMBER_NAME}
        tileFindContext={tileFindContext}
        queryClient={queryClient}
        session={session}
      />,
    );
    await waitFor(() => expect(adapter.getSnapshot().total).toBe(1));
    expect(registration.getAdapter()).toBe(adapter);
    expect(adapter.getSnapshot().query).toBe("You");
  });
});

function HydrationTree(props: {
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly reply: ChatMessage;
  readonly memberName: (id: string) => string | null;
  readonly tileFindContext: TileFindContextValue;
  readonly session: OpenEpicStoreHandle;
  readonly queryClient: QueryClient;
}): ReactNode {
  return (
    <QueryClientProvider client={props.queryClient}>
      <PersonMembersContext
        value={(id) => {
          const displayName = props.memberName(id);
          return displayName === null ? null : { displayName, avatarUrl: null };
        }}
      >
        <ChatExpansionTestProviders tileInstanceId={TILE_ID}>
          <TileFindContext.Provider value={props.tileFindContext}>
            <TabHostProvider hostId="host-1">
              <TooltipProvider>
                <CourierSkinContext value={false}>
                  <BotChat
                    session={props.session}
                    botName="Release helper"
                    jump={() => undefined}
                    messages={props.messages}
                    transcriptWindow={null}
                    detailed
                    memberName={props.memberName}
                  >
                    <div data-find-scroller>
                      <FindChild
                        messages={props.messages}
                        reply={props.reply}
                      />
                    </div>
                  </BotChat>
                </CourierSkinContext>
              </TooltipProvider>
            </TabHostProvider>
          </TileFindContext.Provider>
        </ChatExpansionTestProviders>
      </PersonMembersContext>
    </QueryClientProvider>
  );
}
