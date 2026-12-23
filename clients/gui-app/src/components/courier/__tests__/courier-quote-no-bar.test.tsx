import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import {
  BOT_CHAT_ID,
  HOST_ID,
  openBotSession,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { courierQuoteColor } from "@/components/courier/use-courier-quote-color";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatMascotColor } from "@/lib/task-bots/mascot-mark";
import {
  clearCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

const EXPECTED_BOT_QC = courierQuoteColor(chatMascotColor(BOT_CHAT_ID, null));

function classTokens(element: Element): readonly string[] {
  return element.className.trim().split(/\s+/).filter(Boolean);
}

function expectNoLeftBorder(element: Element): void {
  const tokens = classTokens(element);
  expect(tokens.some((token) => /^border-l-/.test(token))).toBe(false);
  expect(tokens).not.toContain("border-(--qc)");
}

beforeEach(() => {
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
});

describe("CourierQuoteStrip without the coloured left bar", () => {
  it.each([
    { side: "bot" as const, ground: "bg-foreground/6" },
    { side: "person" as const, ground: "bg-background" },
  ])(
    "renders side=$side with its box and ground, no left bar, coloured author and foreground quoted text",
    ({ side, ground }) => {
      const session = openBotSession("Release helper");
      const messageId = "quoted-1";
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BotChat
            session={session}
            botName="Release helper"
            jump={() => undefined}
            messages={[{ ...makeMessage(0, "user"), id: messageId }]}
            transcriptWindow={null}
          >
            <CourierQuoteStrip
              findUnitId={null}
              side={side}
              author="Release helper"
              text="The build is green."
              target={{ kind: "message", messageId }}
            />
          </BotChat>
        </QueryClientProvider>,
      );

      const strip = screen.getByTestId("courier-bubble-quote");
      expectNoLeftBorder(strip);
      expect(classTokens(strip)).toEqual(
        expect.arrayContaining(["rounded-md", ground, "px-2.5", "py-1.5"]),
      );
      expect(strip.style.getPropertyValue("--qc")).toBe(EXPECTED_BOT_QC);
      expect(strip.style.getPropertyValue("--qc")).toMatch(/^light-dark\(/);

      const author = strip.querySelector("b");
      expect(author).not.toBeNull();
      if (author === null) throw new Error("expected author <b>");
      expect(classTokens(author)).toContain("text-[var(--qc)]");
      expect(classTokens(author)).not.toContain("text-foreground");

      const quotedText = screen.getByText("The build is green.");
      expect(quotedText.tagName).toBe("SPAN");
      expect(classTokens(quotedText)).toContain("text-foreground");
    },
  );

  it("falls back to var(--foreground) for --qc outside a bot chat", () => {
    render(
      <CourierQuoteStrip
        findUnitId={null}
        side="bot"
        author="You"
        text="Outside a bot chat"
        target={null}
      />,
    );

    const strip = screen.getByTestId("courier-bubble-quote");
    expectNoLeftBorder(strip);
    expect(strip.style.getPropertyValue("--qc")).toBe("var(--foreground)");
  });

  it("renders no <b> and colours nothing when author is null", () => {
    const session = openBotSession("Release helper");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BotChat
          session={session}
          botName="Release helper"
          jump={() => undefined}
          messages={[]}
          transcriptWindow={null}
        >
          <CourierQuoteStrip
            findUnitId={null}
            side="bot"
            author={null}
            text="Quoted without a known author"
            target={null}
          />
        </BotChat>
      </QueryClientProvider>,
    );

    const strip = screen.getByTestId("courier-bubble-quote");
    expect(strip.querySelector("b")).toBeNull();
    expect(strip.querySelector('[class*="text-[var(--qc)]"]')).toBeNull();
    expect(
      classTokens(screen.getByText("Quoted without a known author")),
    ).toContain("text-foreground");
  });
});

describe("CourierReplyBar without the coloured left bar", () => {
  it("keeps its rounded box without a left bar, sets --qc, colours the author and keeps the excerpt foreground", () => {
    const session = openBotSession("Release helper");
    setCourierReply(
      { hostId: HOST_ID, chatId: BOT_CHAT_ID },
      {
        author: "Release helper",
        text: "The rollout plan looks right to me.",
        quoted: { kind: "block", blockId: "send-1" },
      },
    );

    render(
      <EpicSessionContext value={session}>
        <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />
      </EpicSessionContext>,
    );

    const bar = screen.getByTestId("courier-reply-bar");
    const box = bar.querySelector("span");
    expect(box).not.toBeNull();
    if (box === null) throw new Error("expected quote box <span>");
    expectNoLeftBorder(box);
    expect(classTokens(box)).toEqual(
      expect.arrayContaining(["rounded-md", "bg-foreground/6"]),
    );
    expect(box.style.getPropertyValue("--qc")).toBe(EXPECTED_BOT_QC);

    const author = box.querySelector("b");
    expect(author).not.toBeNull();
    if (author === null) throw new Error("expected author <b>");
    expect(classTokens(author)).toContain("text-[var(--qc)]");
    expect(classTokens(author)).not.toContain("text-foreground");

    const excerpt = screen.getByText("The rollout plan looks right to me.");
    expect(excerpt.tagName).toBe("SPAN");
    expect(classTokens(excerpt)).toContain("text-foreground");
  });
});

describe("UserMessageBody plain markdown blockquote in courier skin", () => {
  it("keeps the inset rounded box with no left bar and no inline --qc", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "A quoted sentence." }],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "My reply below it." }],
        },
      ],
    };
    const message: ChatMessage = {
      ...makeMessage(0, "user"),
      id: "msg-quote-plain",
      content: "> A quoted sentence.\n\nMy reply below it.",
      structuredContent: content,
    };

    const { container } = render(
      <ChatExpansionTestProviders tileInstanceId="quote-no-bar-tile">
        <TabHostProvider hostId={HOST_ID}>
          <TooltipProvider>
            <CourierSkinContext value>
              <UserMessageBody actions={null} message={message} />
            </CourierSkinContext>
          </TooltipProvider>
        </TabHostProvider>
      </ChatExpansionTestProviders>,
    );

    const bubbleBox = container.querySelector<HTMLElement>(
      "[data-courier-bubble-box]",
    );
    expect(bubbleBox).not.toBeNull();
    if (bubbleBox === null) throw new Error("expected courier bubble box");

    const tokens = classTokens(bubbleBox);
    expect(tokens).toContain("[&_blockquote]:border-l-0");
    expect(
      tokens.some(
        (token) =>
          /^\[&_blockquote\]:border-l-/.test(token) &&
          token !== "[&_blockquote]:border-l-0",
      ),
    ).toBe(false);
    expect(tokens).not.toContain("[&_blockquote]:border-(--qc)");
    expect(tokens).toEqual(
      expect.arrayContaining([
        "[&_blockquote]:rounded-md",
        "[&_blockquote]:bg-background",
      ]),
    );
    expect(bubbleBox.style.getPropertyValue("--qc")).toBe("");
    expect(container.querySelector("blockquote")?.textContent).toContain(
      "A quoted sentence.",
    );
  });
});
