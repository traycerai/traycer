import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import { openBotSession } from "@/components/courier/__tests__/courier-bot-session-fixture";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { parseComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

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
});

const QUOTED = "\nThe deploy is green.\n\nRollback is ready if needed.";
const TYPED = "Thanks, ship it.";
const STRIP_NAME = /^Release helper: ?.*, go to message$/;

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
}): ChatTranscriptJumpTarget[] {
  const jumped: ChatTranscriptJumpTarget[] = [];
  const body = <UserMessageBody actions={null} message={input.message} />;
  rtlRender(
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
              >
                {body}
              </BotChat>
            )}
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>,
  );
  return jumped;
}

function strip(): HTMLElement {
  return screen.getByTestId("courier-bubble-quote");
}

describe("a person's reply in a bot's conversation", () => {
  const bubbles = true;

  it("draws the quote as a strip of the author and the first non-empty line", () => {
    renderMessage({ message: replyRow({}), bubbles, rows: HELD });

    expect(strip().textContent).toBe(
      "Release helper: The deploy is green., go to message",
    );
    expect(within(strip()).getByText("Release helper").tagName).toBe("B");
  });

  it("does not repeat the quote in the body, which is what they wrote", () => {
    renderMessage({ message: replyRow({}), bubbles, rows: HELD });

    expect(screen.getByText(TYPED)).not.toBeNull();
    // The strip shows one line of it; the second is not drawn anywhere.
    expect(screen.queryByText("Rollback is ready if needed.")).toBeNull();
    expect(document.querySelector("blockquote")).toBeNull();
    expect(screen.getAllByText("The deploy is green.")).toHaveLength(1);
  });

  it("jumps to the send it names when pressed, and not before", async () => {
    const jumped = renderMessage({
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
    const jumped = renderMessage({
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
    renderMessage({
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
    const jumped = renderMessage({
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
    const jumped = renderMessage({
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
      renderMessage({
        message: replyRow({
          structuredContent: docOf(olderQuote("You", raw), paragraphOf(TYPED)),
        }),
        bubbles,
        rows: HELD,
      });

      expect(strip().textContent).toBe(`You: ${raw}`);
    },
  );

  it("keeps a literal middle dot intact on a bot reply strip", () => {
    const text = "API · deploy failed";
    renderMessage({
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
    renderMessage({ message: replyRow({}), bubbles, rows: [] });

    expect(strip().tagName).toBe("DIV");
    expect(strip().textContent).toBe("Release helper: The deploy is green.");
  });

  it("keeps a quote headed in bold as ordinary content outside a bot's chat", () => {
    renderMessage({
      message: replyRow({
        structuredContent: docOf(
          olderQuote("Warning", "This drops the table."),
          paragraphOf(TYPED),
        ),
      }),
      bubbles,
      rows: null,
    });

    expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
    const quote = document.querySelector("blockquote");
    expect(quote?.textContent).toContain("Warning");
    expect(quote?.textContent).toContain("This drops the table.");
    expect(screen.getByText(TYPED)).not.toBeNull();
  });

  it("keeps a pasted quote headed in bold by another name whole in the body", () => {
    renderMessage({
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
    const jumped = renderMessage({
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
    renderMessage({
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
    renderMessage({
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
});

describe("a person's reply in the Detailed view", () => {
  it("draws the whole quote in the body, with no strip", () => {
    renderMessage({ message: replyRow({}), bubbles: false, rows: null });

    expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
    const quote = document.querySelector("blockquote");
    expect(quote?.textContent).toContain("Release helper");
    expect(quote?.textContent).toContain("The deploy is green.");
    expect(quote?.textContent).toContain("Rollback is ready if needed.");
    expect(screen.getByText(TYPED)).not.toBeNull();
  });
});

describe("a person's reply: copying it", () => {
  it("copies the quote and what they wrote together, as it was sent", async () => {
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
      renderMessage({ message, bubbles: false, rows: null });

      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Message actions" }),
        { button: 0 },
      );
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), {
        key: "Enter",
      });

      await waitFor(() => {
        expect(write).toHaveBeenCalledTimes(1);
      });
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
