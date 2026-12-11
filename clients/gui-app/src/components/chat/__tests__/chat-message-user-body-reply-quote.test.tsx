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
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  ChatQuoteJumpContext,
  type ChatQuoteJump,
} from "@/components/chat/chat-quote-jump";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { replyContent } from "@/components/courier/__tests__/courier-reply-quote-support";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import type { QuoteJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { TooltipProvider } from "@/components/ui/tooltip";
import { parseComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

/**
 * A person's reply in a bot's conversation leads with a quote of the message
 * it answers (`replyQuote` in `courier-reply-send.ts`). The sent bubble draws
 * it as a strip - the author and the first line, a way to that message - and
 * the body below it is what the person wrote. Copying still copies both.
 */

afterEach(cleanup);

const QUOTED = "\nThe deploy is green.\n\nRollback is ready if needed.";
const TYPED = "Thanks, ship it.";
const STRIP_NAME = "Go to the message this replies to";

function replyRow(overrides: Partial<ChatMessageModel>): ChatMessageModel {
  const structuredContent = replyContent({
    author: "Release helper",
    quoted: QUOTED,
    typed: [TYPED],
  });
  return {
    id: "reply-1",
    role: "user",
    content: `Release helper\n${QUOTED}\n${TYPED}`,
    segments: [],
    structuredContent,
    attachments: [],
    settings: null,
    createdAt: 5_000,
    completedAt: null,
    stopped: null,
    persistentMessageId: "reply-1",
    senderLabel: "You",
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
    ...overrides,
  };
}

function plainRow(text: string): ChatMessageModel {
  return replyRow({
    content: text,
    structuredContent: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
}

function quoteJumpWith(input: {
  readonly jumped: QuoteJumpTarget[];
  readonly gone: boolean;
}): ChatQuoteJump {
  return {
    jump: (target) => {
      input.jumped.push(target);
    },
    isGone: () => input.gone,
  };
}

/** The sent message in a bot's conversation, the bubble view on or off. */
function renderMessage(input: {
  readonly message: ChatMessageModel;
  readonly bubbles: boolean;
  readonly quoteJump?: ChatQuoteJump | null;
}): void {
  rtlRender(
    <ChatExpansionTestProviders tileInstanceId="reply-quote-test-tile">
      <TabHostProvider hostId="host-1">
        <TooltipProvider>
          <CourierSkinContext value={input.bubbles}>
            <ChatQuoteJumpContext value={input.quoteJump ?? null}>
              <UserMessageBody actions={null} message={input.message} />
            </ChatQuoteJumpContext>
          </CourierSkinContext>
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>,
  );
}

function strip(): HTMLElement {
  return screen.getByTestId("courier-bubble-quote");
}

describe.each([
  { view: "the bubble view", bubbles: true },
  { view: "the Detailed view", bubbles: false },
])("a person's reply in $view", ({ bubbles }) => {
  it("draws the quote as a strip of the author and the first non-empty line", () => {
    renderMessage({
      message: replyRow({}),
      bubbles,
      quoteJump: quoteJumpWith({ jumped: [], gone: false }),
    });

    expect(strip().textContent).toBe("Release helperThe deploy is green.");
    expect(within(strip()).getByText("Release helper").tagName).toBe("B");
  });

  it("does not repeat the quote in the body, which is what they wrote", () => {
    renderMessage({
      message: replyRow({}),
      bubbles,
      quoteJump: quoteJumpWith({ jumped: [], gone: false }),
    });

    expect(screen.getByText(TYPED)).not.toBeNull();
    // The strip shows one line of it; the second is not drawn anywhere.
    expect(screen.queryByText("Rollback is ready if needed.")).toBeNull();
    expect(document.querySelector("blockquote")).toBeNull();
    expect(screen.getAllByText("The deploy is green.")).toHaveLength(1);
  });

  it("parks nothing until it is pressed, then jumps to the sent message it quotes", async () => {
    const jumped: QuoteJumpTarget[] = [];
    renderMessage({
      message: replyRow({}),
      bubbles,
      quoteJump: quoteJumpWith({ jumped, gone: false }),
    });
    expect(jumped).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));

    expect(jumped).toEqual([
      {
        kind: "sent-message",
        receiverAgentId: "person",
        messageText: "\nThe deploy is green.\n\nRollback is ready if needed.",
        timestamp: 5_000,
      },
    ]);
  });

  it("names the send by the time the host sent the reply, when it has one", async () => {
    const jumped: QuoteJumpTarget[] = [];
    renderMessage({
      message: replyRow({ sentAt: 7_000 }),
      bubbles,
      quoteJump: quoteJumpWith({ jumped, gone: false }),
    });

    await userEvent.click(screen.getByRole("button", { name: STRIP_NAME }));

    expect(jumped[0]).toMatchObject({ kind: "sent-message", timestamp: 7_000 });
  });

  it("is not a button when the message is known to be gone", async () => {
    const jumped: QuoteJumpTarget[] = [];
    renderMessage({
      message: replyRow({}),
      bubbles,
      quoteJump: quoteJumpWith({ jumped, gone: true }),
    });

    await userEvent.click(strip());

    expect(screen.queryByRole("button", { name: STRIP_NAME })).toBeNull();
    expect(strip().tagName).toBe("DIV");
    expect(strip().textContent).toBe("Release helperThe deploy is green.");
    expect(jumped).toEqual([]);
  });

  it("is not a button outside a chat tile, and still reads as a quote", () => {
    renderMessage({ message: replyRow({}), bubbles, quoteJump: null });

    expect(screen.queryByRole("button", { name: STRIP_NAME })).toBeNull();
    expect(strip().textContent).toBe("Release helperThe deploy is green.");
    expect(screen.getByText(TYPED)).not.toBeNull();
  });

  it("draws no strip for a message that quotes nothing", () => {
    renderMessage({
      message: plainRow("Just a question."),
      bubbles,
      quoteJump: quoteJumpWith({ jumped: [], gone: false }),
    });

    expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
    expect(screen.getByText("Just a question.")).not.toBeNull();
  });

  it("keeps the quote a selection made as it is, with no strip", () => {
    const selection: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "A selected line" }],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "My thoughts." }],
        },
      ],
    };
    renderMessage({
      message: replyRow({ structuredContent: selection }),
      bubbles,
      quoteJump: quoteJumpWith({ jumped: [], gone: false }),
    });

    expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
    expect(screen.getByText("A selected line")).not.toBeNull();
    expect(screen.getByText("My thoughts.")).not.toBeNull();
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
      renderMessage({
        message,
        bubbles: false,
        quoteJump: quoteJumpWith({ jumped: [], gone: false }),
      });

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
