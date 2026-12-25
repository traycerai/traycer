import {
  cleanup,
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useLayoutEffect } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  useDrawnReplyQuoteReader,
  type DrawnReplyQuote,
} from "@/components/chat/drawn-reply-quote";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  BotChat,
  DetailedBotThreadChat,
} from "@/components/courier/__tests__/courier-bot-chat-harness";
import {
  BOT_CHAT_ID,
  BOT_THREAD_ID,
  openBotSession,
  openBotThreadSession,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { parseComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { requestAnswerMessageId } from "@/components/chat/segments/use-request-session";
import {
  answerRow as deliveredAnswerRow,
  askingRow as askingRequestRow,
} from "@/components/chat/__tests__/request-answer-fixtures";
import { settlement } from "@/stores/chats/__tests__/request-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { ChatFindHighlighter } from "@/components/chat/chat-find-highlighter";

/**
 * A person's reply in a bot's conversation leads with a quote of the message
 * it answers (`courierReplyQuoteNode`). The sent bubble draws it as a strip -
 * the author and the first line, a way to that message - and the body below it
 * is what the person wrote. Copying still copies both. In any other chat the
 * quote is ordinary content.
 */

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ profile: null });
});

const QUOTED = "\nThe deploy is green.\n\nRollback is ready if needed.";
const TYPED = "Thanks, ship it.";
const STRIP_NAME = /^Release helper: ?.*, go to message$/;
const NO_MEMBER_NAME = (_id: string): null => null;

function requestRows(
  settled: Partial<ChatRequestSettlement>,
): ReadonlyArray<ChatMessageModel> {
  return [
    askingRequestRow("question", "request-1", settlement(settled)),
    { ...makeMessage(2, "assistant"), id: "between-question-and-answer" },
    deliveredAnswerRow("request-1", 5_000),
  ];
}

function answerReply(): ChatMessageModel {
  return replyRow({
    structuredContent: docOf(
      courierReplyQuoteNode({
        author: "Teammate",
        text: "I voted Tuesday.",
        quoted: {
          kind: "message",
          messageId: requestAnswerMessageId("request-1"),
        },
      }),
      paragraphOf(TYPED),
    ),
  });
}

function setBotOwner(session: OpenEpicStoreHandle, owner: string | null): void {
  session.store.setState((state) => {
    const chat = state.chats.byId[BOT_CHAT_ID];
    return {
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT_CHAT_ID]: { ...chat, userId: owner },
        },
      },
    };
  });
}

function renderDetailedAnswerQuote(input: {
  readonly session: OpenEpicStoreHandle;
  readonly message: ChatMessageModel;
  readonly rows: ReadonlyArray<ChatMessageModel>;
  readonly memberName: (id: string) => string | null;
  readonly onRead: (quote: DrawnReplyQuote | null) => void;
}) {
  const jumped: ChatTranscriptJumpTarget[] = [];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const renderTree = (
    rows: ReadonlyArray<ChatMessageModel>,
    memberName: (id: string) => string | null,
  ) => (
    <QueryClientProvider client={queryClient}>
      <PersonMembersContext
        value={(id) =>
          id === "owner-1" ? { displayName: "Avery", avatarUrl: null } : null
        }
      >
        <ChatExpansionTestProviders tileInstanceId="reply-answer-quote-test">
          <TabHostProvider hostId="host-1">
            <TooltipProvider>
              <CourierSkinContext value={false}>
                <BotChat
                  session={input.session}
                  botName="Release helper"
                  jump={(target) => jumped.push(target)}
                  messages={rows}
                  transcriptWindow={null}
                  detailed
                  memberName={memberName}
                >
                  <UserMessageBody actions={null} message={input.message} />
                  <ReadReplyQuote
                    message={input.message}
                    rows={rows}
                    onRead={input.onRead}
                  />
                </BotChat>
              </CourierSkinContext>
            </TooltipProvider>
          </TabHostProvider>
        </ChatExpansionTestProviders>
      </PersonMembersContext>
    </QueryClientProvider>
  );
  const view = rtlRender(renderTree(input.rows, input.memberName));
  return {
    jumped,
    rerender: (
      rows: ReadonlyArray<ChatMessageModel>,
      memberName: (id: string) => string | null,
    ) => view.rerender(renderTree(rows, memberName)),
  };
}

function paragraphOf(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function docOf(...content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

/** The reply's quote as sent, naming the bot's send `send-1`. */
const QUOTE_NODE = courierReplyQuoteNode({
  author: "Release helper",
  text: QUOTED,
  quoted: { kind: "block", blockId: "send-1" },
});

function replyRow(overrides: Partial<ChatMessageModel>): ChatMessageModel {
  return {
    ...makeMessage(0, "user"),
    id: "reply-1",
    content: `Release helper\n${QUOTED}\n${TYPED}`,
    structuredContent: docOf(QUOTE_NODE, paragraphOf(TYPED)),
    createdAt: 5_000,
    persistentMessageId: "reply-1",
    senderLabel: "You",
    ...overrides,
  };
}

/** The bot's turn that sent `text`, as block `send-1`. */
function botTurn(text: string, startedAt: number): ChatMessageModel {
  return {
    ...makeMessage(1, "assistant"),
    segments: [personSend("send-1", text, startedAt)],
  };
}

const HELD: ReadonlyArray<ChatMessageModel> = [botTurn(QUOTED, 1_000)];

/** A quote as replies stored it before they named their message. */
function olderQuote(author: string, text: string): JsonContent {
  const { attrs: _named, ...node } = courierReplyQuoteNode({
    author,
    text,
    quoted: { kind: "block", blockId: "unused" },
  });
  return node;
}

/**
 * The sent message, the bubble view on or off, in a bot's conversation holding
 * `rows`, or in an ordinary chat where `rows` is `null`.
 */
function renderMessage(input: {
  readonly message: ChatMessageModel;
  readonly bubbles: boolean;
  readonly rows: ReadonlyArray<ChatMessageModel> | null;
  readonly detailed?: boolean;
  readonly memberName?: (memberId: string) => string | null;
  readonly onReadReplyQuote?: (quote: DrawnReplyQuote | null) => void;
}): ChatTranscriptJumpTarget[] {
  const jumped: ChatTranscriptJumpTarget[] = [];
  const body = <UserMessageBody actions={null} message={input.message} />;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  rtlRender(
    <QueryClientProvider client={queryClient}>
      <PersonMembersContext
        value={(id) =>
          id === "owner-1" ? { displayName: "Avery", avatarUrl: null } : null
        }
      >
        <ChatExpansionTestProviders tileInstanceId="reply-quote-test-tile">
          <TabHostProvider hostId="host-1">
            <TooltipProvider>
              <CourierSkinContext value={input.bubbles}>
                {input.rows === null ? (
                  body
                ) : (
                  <BotChat
                    session={openBotSession("Release helper")}
                    botName="Release helper"
                    jump={(target) => {
                      jumped.push(target);
                    }}
                    messages={input.rows}
                    transcriptWindow={null}
                    detailed={input.detailed}
                    memberName={input.memberName}
                  >
                    {body}
                    {input.onReadReplyQuote === undefined ? null : (
                      <ReadReplyQuote
                        message={input.message}
                        rows={input.rows}
                        onRead={input.onReadReplyQuote}
                      />
                    )}
                  </BotChat>
                )}
              </CourierSkinContext>
            </TooltipProvider>
          </TabHostProvider>
        </ChatExpansionTestProviders>
      </PersonMembersContext>
    </QueryClientProvider>,
  );
  return jumped;
}

function ReadReplyQuote(props: {
  readonly message: ChatMessageModel;
  readonly rows: ReadonlyArray<ChatMessageModel>;
  readonly onRead: (quote: DrawnReplyQuote | null) => void;
}): null {
  const reader = useDrawnReplyQuoteReader();
  useLayoutEffect(() => {
    props.onRead(reader?.(props.message) ?? null);
  });
  return null;
}

function strip(): HTMLElement {
  return screen.getByTestId("courier-bubble-quote");
}

describe.each(["Focused", "Detailed"] as const)(
  "a person's reply in a bot's conversation in %s view",
  (view) => {
    const bubbles = view === "Focused";
    function renderInView(
      input: Omit<Parameters<typeof renderMessage>[0], "detailed">,
    ): ChatTranscriptJumpTarget[] {
      return renderMessage({
        ...input,
        bubbles,
        detailed: view === "Detailed",
      });
    }

    it("draws the quote as a strip of the author and the first non-empty line", () => {
      renderInView({ message: replyRow({}), bubbles, rows: HELD });

      expect(strip().textContent).toBe(
        "Release helper: The deploy is green., go to message",
      );
      expect(within(strip()).getByText("Release helper").tagName).toBe("B");
    });

    it("does not repeat the quote in the body, which is what they wrote", () => {
      renderInView({ message: replyRow({}), bubbles, rows: HELD });

      expect(screen.getByText(TYPED)).not.toBeNull();
      // The strip shows one line of it; the second is not drawn anywhere.
      expect(screen.queryByText("Rollback is ready if needed.")).toBeNull();
      expect(document.querySelector("blockquote")).toBeNull();
      expect(screen.getAllByText("The deploy is green.")).toHaveLength(1);
    });

    it("jumps to the send it names when pressed, and not before", async () => {
      const jumped = renderInView({
        message: replyRow({}),
        bubbles,
        rows: HELD,
      });
      expect(jumped).toEqual([]);

      await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));

      expect(jumped).toEqual([{ kind: "block", blockId: "send-1" }]);
    });

    it("jumps to their own message when the reply answers it, not to a send of the same text", async () => {
      const own = { ...makeMessage(2, "user"), id: "own-1" };
      const jumped = renderInView({
        message: replyRow({
          structuredContent: docOf(
            courierReplyQuoteNode({
              author: "You",
              text: "Done.",
              quoted: { kind: "message", messageId: "own-1" },
            }),
            paragraphOf(TYPED),
          ),
        }),
        bubbles,
        rows: [own, botTurn("Done.", 1_000)],
      });

      await userEvent.click(
        screen.getByRole("button", { name: /^You: ?Done\., go to message$/ }),
      );

      expect(jumped).toEqual([{ kind: "message", messageId: "own-1" }]);
    });

    it("leaves an older reply to their own message as text, though a send has the same text", () => {
      renderInView({
        message: replyRow({
          structuredContent: docOf(
            olderQuote("You", "Done."),
            paragraphOf(TYPED),
          ),
        }),
        bubbles,
        rows: [botTurn("Done.", 1_000)],
      });

      expect(strip().tagName).toBe("DIV");
      expect(strip().textContent).toBe("You: Done.");
    });

    it("finds an older reply's send by the time the host sent the reply", async () => {
      // Sent after the row was made and before the host sent the reply.
      const jumped = renderInView({
        message: replyRow({
          structuredContent: docOf(
            olderQuote("Release helper", "Done."),
            paragraphOf(TYPED),
          ),
          sentAt: 7_000,
        }),
        bubbles,
        rows: [botTurn("Done.", 6_000)],
      });

      await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));

      expect(jumped).toEqual([{ kind: "block", blockId: "send-1" }]);
    });

    it("draws an older reply holding raw markdown without asterisks and still jumps to its target", async () => {
      const rawMarkdown =
        "**The database change** (cloud, staging first):\n\nDetails follow.";
      const jumped = renderInView({
        message: replyRow({
          structuredContent: docOf(
            olderQuote("Release helper", rawMarkdown),
            paragraphOf(TYPED),
          ),
          sentAt: 7_000,
        }),
        bubbles,
        rows: [botTurn(rawMarkdown, 6_000)],
      });

      const quoteStrip = strip();
      expect(quoteStrip.textContent).not.toContain("*");
      expect(quoteStrip.textContent).toBe(
        "Release helper: The database change (cloud, staging first):, go to message",
      );

      await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));

      expect(jumped).toEqual([{ kind: "block", blockId: "send-1" }]);
    });

    it.each(["1. first", "# 5"])(
      "shows a legacy You quote holding %s literally without stripping markdown syntax",
      (raw) => {
        renderInView({
          message: replyRow({
            structuredContent: docOf(
              olderQuote("You", raw),
              paragraphOf(TYPED),
            ),
          }),
          bubbles,
          rows: HELD,
        });

        expect(strip().textContent).toBe(`You: ${raw}`);
      },
    );

    it("keeps a literal middle dot intact on a bot reply strip", () => {
      const text = "API · deploy failed";
      renderInView({
        message: replyRow({
          structuredContent: docOf(
            courierReplyQuoteNode({
              author: "Release helper",
              text,
              quoted: { kind: "block", blockId: "send-1" },
            }),
            paragraphOf(TYPED),
          ),
        }),
        bubbles,
        rows: [botTurn(text, 1_000)],
      });

      expect(strip().textContent).toBe(
        "Release helper: API · deploy failed, go to message",
      );
    });

    it("is not a button when the message is gone from a chat held whole", () => {
      renderInView({ message: replyRow({}), bubbles, rows: [] });

      expect(strip().tagName).toBe("DIV");
      expect(strip().textContent).toBe("Release helper: The deploy is green.");
    });

    it("keeps a pasted quote headed in bold by another name whole in the body", () => {
      renderInView({
        message: replyRow({
          structuredContent: docOf(
            olderQuote("Release notes", "Fixed a crash.\nAdded a flag."),
            paragraphOf(TYPED),
          ),
        }),
        bubbles,
        rows: HELD,
      });

      expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
      const quote = document.querySelector("blockquote");
      expect(quote?.textContent).toContain("Release notes");
      expect(quote?.textContent).toContain("Fixed a crash.");
      expect(quote?.textContent).toContain("Added a flag.");
      expect(screen.getByText(TYPED)).not.toBeNull();
    });

    it("makes a strip of a quote headed by another name that carries an id", async () => {
      const jumped = renderInView({
        message: replyRow({
          structuredContent: docOf(
            courierReplyQuoteNode({
              author: "Release notes",
              text: "Fixed a crash.",
              quoted: { kind: "block", blockId: "send-1" },
            }),
            paragraphOf(TYPED),
          ),
        }),
        bubbles,
        rows: HELD,
      });

      await userEvent.click(
        screen.getByRole("button", {
          name: /^Release notes: ?Fixed a crash\., go to message$/,
        }),
      );

      expect(jumped).toEqual([{ kind: "block", blockId: "send-1" }]);
    });

    it("draws no strip for a message that quotes nothing", () => {
      renderInView({
        message: replyRow({
          structuredContent: docOf(paragraphOf("Just a question.")),
        }),
        bubbles,
        rows: HELD,
      });

      expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
      expect(screen.getByText("Just a question.")).not.toBeNull();
    });

    it("keeps the quote a selection made as it is, with no strip", () => {
      renderInView({
        message: replyRow({
          structuredContent: docOf(
            { type: "blockquote", content: [paragraphOf("A selected line")] },
            paragraphOf("My thoughts."),
          ),
        }),
        bubbles,
        rows: HELD,
      });

      expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
      expect(screen.getByText("A selected line")).not.toBeNull();
      expect(screen.getByText("My thoughts.")).not.toBeNull();
    });
  },
);

describe("a person's reply in the Detailed view", () => {
  it.each([
    { name: "a non-bot chat", detailed: false, rows: null },
    { name: "a bot chat", detailed: true, rows: HELD },
  ])("copies the full stored message in $name", async ({ detailed, rows }) => {
    const payloads: Record<string, Blob>[] = [];
    class MockClipboardItem {
      constructor(items: Record<string, Blob>) {
        payloads.push(items);
      }
    }
    const write = vi.fn((_items: ClipboardItem[]) => Promise.resolve());
    const clipboardBefore = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const itemBefore = Object.getOwnPropertyDescriptor(
      globalThis,
      "ClipboardItem",
    );
    Object.defineProperty(globalThis, "ClipboardItem", {
      configurable: true,
      writable: true,
      value: MockClipboardItem,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      writable: true,
      value: { write, writeText: vi.fn() },
    });
    try {
      const message = replyRow({});
      renderMessage({ message, bubbles: false, rows, detailed });
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Message actions" }),
        { button: 0 },
      );
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), {
        key: "Enter",
      });
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      const html = await payloads[0]["text/html"].text();
      expect(parseComposerClipboardHtml(html)).toEqual(
        message.structuredContent,
      );
    } finally {
      restore(globalThis, "ClipboardItem", itemBefore);
      restore(navigator, "clipboard", clipboardBefore);
    }
  });
});

describe("a reply quote drawn in Detailed", () => {
  it("uses the parent bot's name and picture in a thread and still jumps", async () => {
    const jumped: ChatTranscriptJumpTarget[] = [];
    const session = openBotThreadSession("Release helper");
    const message = replyRow({});
    rtlRender(
      <ChatExpansionTestProviders tileInstanceId="reply-thread-quote-test">
        <TabHostProvider hostId="host-1">
          <TooltipProvider>
            <CourierSkinContext value={false}>
              <DetailedBotThreadChat
                session={session}
                threadChatId={BOT_THREAD_ID}
                jump={(target) => jumped.push(target)}
                messages={HELD}
                transcriptWindow={null}
              >
                <UserMessageBody actions={null} message={message} />
              </DetailedBotThreadChat>
            </CourierSkinContext>
          </TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>,
    );

    expect(strip().textContent).toBe(
      "Release helper: The deploy is green., go to message",
    );
    expect(screen.getByTestId(`bot-mascot-${BOT_CHAT_ID}`)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));
    expect(jumped).toEqual([{ kind: "block", blockId: "send-1" }]);
  });

  it.each([
    {
      name: "the viewer",
      settled: { by: "owner" },
      viewer: "owner-1",
      expected: "You",
    },
    {
      name: "the owner",
      settled: { by: "owner" },
      viewer: "member-2",
      expected: "Avery",
    },
    {
      name: "a member whose name is unavailable",
      settled: { by: "member" },
      viewer: "owner-1",
      expected: "Teammate",
    },
    {
      name: "a colleague the record names",
      settled: { by: "member", byUserId: "owner-1" },
      viewer: "member-2",
      expected: "Avery",
    },
    {
      name: "the viewer the record names",
      settled: { by: "member", byUserId: "owner-1" },
      viewer: "owner-1",
      expected: "You",
    },
  ] as const)(
    "names $name's answer to a bot request",
    ({ settled, viewer, expected }) => {
      useAuthStore.setState({
        profile: {
          userId: viewer,
          userName: viewer,
          email: `${viewer}@example.com`,
        },
      });
      const message = replyRow({
        structuredContent: docOf(
          courierReplyQuoteNode({
            author: "Teammate",
            text: "The request is approved.",
            quoted: {
              kind: "message",
              messageId: requestAnswerMessageId("request-1"),
            },
          }),
          paragraphOf(TYPED),
        ),
      });
      renderMessage({
        message,
        bubbles: false,
        rows: requestRows(settled),
        detailed: true,
        memberName: (id) => (id === "owner-1" ? "Avery" : null),
      });

      expect(strip().textContent).toBe(
        `${expected}: The request is approved., go to message`,
      );
    },
  );

  it("keeps the stored teammate name until the asking block loads, then resolves the loaded answer", () => {
    useAuthStore.setState({
      profile: {
        userId: "owner-1",
        userName: "Avery",
        email: "owner@example.com",
      },
    });
    const message = answerReply();
    const read: Array<DrawnReplyQuote | null> = [];
    const session = openBotSession("Release helper");
    const rendered = renderDetailedAnswerQuote({
      session,
      message,
      rows: [
        { ...makeMessage(1, "assistant"), id: "between-question-and-answer" },
        deliveredAnswerRow("request-1", 5_000),
      ],
      memberName: () => null,
      onRead: (quote) => read.push(quote),
    });

    expect(strip().textContent).toContain("Teammate: I voted Tuesday.");
    expect(read.at(-1)?.author).toBe("Teammate");

    act(() => rendered.rerender(requestRows({ by: "member" }), NO_MEMBER_NAME));
    expect(strip().textContent).toContain("Teammate: I voted Tuesday.");
    expect(read.at(-1)?.author).toBe("Teammate");

    act(() => rendered.rerender(requestRows({ by: "owner" }), NO_MEMBER_NAME));
    expect(strip().textContent).toContain("You: I voted Tuesday.");
    expect(read.at(-1)?.author).toBe("You");
  });

  it.each([
    { name: "owner", owner: null, viewer: "member-2" },
    { name: "viewer", owner: "owner-1", viewer: null },
  ] as const)(
    "keeps the stored teammate name when the $name is unknown",
    ({ owner, viewer }) => {
      useAuthStore.setState({
        profile:
          viewer === null
            ? null
            : {
                userId: viewer,
                userName: viewer,
                email: `${viewer}@example.com`,
              },
      });
      const message = answerReply();
      const read: Array<DrawnReplyQuote | null> = [];
      const session = openBotSession("Release helper");
      if (owner === null) setBotOwner(session, null);
      renderDetailedAnswerQuote({
        session,
        message,
        rows: requestRows({ by: "owner" }),
        memberName: () => null,
        onRead: (quote) => read.push(quote),
      });

      expect(strip().textContent).toContain("Teammate: I voted Tuesday.");
      expect(read.at(-1)?.author).toBe("Teammate");
    },
  );

  it.each([
    {
      name: "a bot quote",
      message: replyRow({}),
      rows: HELD,
      expectedAuthor: "Release helper",
      expectedLine: "The deploy is green.",
    },
    {
      name: "a viewer quote",
      message: replyRow({
        structuredContent: docOf(
          courierReplyQuoteNode({
            author: "You",
            text: "My earlier note.",
            quoted: { kind: "message", messageId: "viewer-message" },
          }),
          paragraphOf(TYPED),
        ),
      }),
      rows: [{ ...makeMessage(2, "user"), id: "viewer-message" }],
      expectedAuthor: "You",
      expectedLine: "My earlier note.",
    },
    {
      name: "another member quote",
      message: replyRow({
        structuredContent: docOf(
          courierReplyQuoteNode({
            author: "Teammate",
            text: "A teammate's update.",
            quoted: { kind: "message", messageId: "member-message" },
          }),
          paragraphOf(TYPED),
        ),
      }),
      rows: [
        {
          ...makeMessage(2, "user"),
          id: "member-message",
          senderUserId: "member-2",
          senderLabel: "Dana",
        },
      ],
      expectedAuthor: "Dana",
      expectedLine: "A teammate's update.",
    },
    {
      name: "an answer quote",
      message: replyRow({
        structuredContent: docOf(
          courierReplyQuoteNode({
            author: "Teammate",
            text: "The request is approved.",
            quoted: {
              kind: "message",
              messageId: requestAnswerMessageId("request-1"),
            },
          }),
          paragraphOf(TYPED),
        ),
      }),
      rows: requestRows({ by: "owner" }),
      expectedAuthor: "You",
      expectedLine: "The request is approved.",
    },
    {
      name: "an old quote without an id",
      message: replyRow({
        structuredContent: docOf(
          olderQuote("Release helper", "**The database change** is ready."),
          paragraphOf(TYPED),
        ),
      }),
      rows: [botTurn("**The database change** is ready.", 1_000)],
      expectedAuthor: "Release helper",
      expectedLine: "The database change is ready.",
    },
    {
      name: "a raw markdown quote",
      message: replyRow({
        structuredContent: docOf(
          courierReplyQuoteNode({
            author: "Release helper",
            text: "**The database change** is ready.",
            quoted: { kind: "block", blockId: "send-1" },
          }),
          paragraphOf(TYPED),
        ),
      }),
      rows: [botTurn("**The database change** is ready.", 1_000)],
      expectedAuthor: "Release helper",
      expectedLine: "The database change is ready.",
    },
  ])(
    "find reads what the strip draws for $name",
    ({ name, message, rows, expectedAuthor, expectedLine }) => {
      if (name === "an answer quote") {
        useAuthStore.setState({
          profile: {
            userId: "owner-1",
            userName: "Avery",
            email: "owner@example.com",
          },
        });
      }
      const read: Array<DrawnReplyQuote | null> = [];
      renderMessage({
        message,
        bubbles: false,
        rows,
        detailed: true,
        onReadReplyQuote: (quote) => {
          read.push(quote);
        },
      });

      const drawn = read.at(-1);
      expect(drawn).toMatchObject({
        author: expectedAuthor,
        line: expectedLine,
      });
      expect(strip().textContent).toContain(
        `${expectedAuthor}: ${expectedLine}`,
      );
      expect(drawn?.rest).toEqual(docOf(paragraphOf(TYPED)));
      expect(screen.getByText(TYPED)).toBeTruthy();
      const findUnit = `message:${message.id}:reply-quote`;
      expect(strip().getAttribute("data-chat-find-unit")).toBe(findUnit);
    },
  );

  it("puts the find unit on both strip forms and the real highlighter paints the button", () => {
    renderMessage({
      message: replyRow({}),
      bubbles: false,
      rows: HELD,
      detailed: true,
    });
    const button = strip();
    expect(button.tagName).toBe("BUTTON");
    expect(button.dataset.chatFindUnit).toBe("message:reply-1:reply-quote");

    const registry = new Map<string, { readonly ranges: readonly Range[] }>();
    class FakeHighlight {
      readonly ranges: readonly Range[];
      constructor(...ranges: readonly Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal("CSS", {
      highlights: {
        set: (name: string, value: FakeHighlight) => registry.set(name, value),
        delete: (name: string) => registry.delete(name),
      },
    });
    vi.stubGlobal("Highlight", FakeHighlight);
    const highlighter = new ChatFindHighlighter();
    try {
      expect(
        highlighter.paint({
          root: button,
          query: "deploy",
          matchCase: false,
          activeMatchIndex: 0,
          scrollActiveIntoView: false,
        }),
      ).toBe(true);
      const ranges = [...registry.values()].flatMap((value) => value.ranges);
      expect(ranges).toHaveLength(1);
      expect(ranges[0]?.toString()).toBe("deploy");
    } finally {
      highlighter.dispose();
      vi.unstubAllGlobals();
    }
    cleanup();
    renderMessage({
      message: replyRow({}),
      bubbles: false,
      rows: [],
      detailed: true,
    });
    expect(strip().tagName).toBe("DIV");
    expect(strip().dataset.chatFindUnit).toBe("message:reply-1:reply-quote");
  });
});

it("keeps a bold headed quote whole outside a bot chat", () => {
  renderMessage({
    message: replyRow({
      structuredContent: docOf(
        olderQuote("Warning", "This drops the table."),
        paragraphOf(TYPED),
      ),
    }),
    bubbles: false,
    rows: null,
  });

  expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
  const quote = document.querySelector("blockquote");
  expect(quote?.textContent).toContain("Warning");
  expect(quote?.textContent).toContain("This drops the table.");
  expect(screen.getByText(TYPED)).not.toBeNull();
});

function restore(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(target, key);
  } else {
    Object.defineProperty(target, key, descriptor);
  }
}
