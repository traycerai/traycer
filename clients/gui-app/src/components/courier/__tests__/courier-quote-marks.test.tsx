/**
 * The bot's mascot on a reply: in the bar above the message box while the
 * person replies to the bot, and on the quote strip of a person's bubble that
 * quotes the bot. A person's own message is never drawn with one.
 */
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  clearCourierReply,
  setCourierReply,
  type CourierQuotedMessage,
} from "@/stores/courier/courier-reply-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const THREAD_ID = "thread-chat-1";
const ORPHAN_THREAD_ID = "thread-orphan";
const SAVED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};
const MASCOT = 'svg[data-slot="bot-mascot"]';

function openSession(): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_CHAT_ID, {
      title: "Release helper",
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "bot",
      appearance: SAVED_LOOK,
    }),
    chatProjection(THREAD_ID, {
      title: "Changelog thread",
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_CHAT_ID,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  return handle;
}

/** The markup the bot's own mascot draws in its saved look. */
function savedLookMarkup(): string {
  const { container, unmount } = render(
    <BotMascot
      chatId={BOT_CHAT_ID}
      appearance={SAVED_LOOK}
      taskId={null}
      size={14}
    />,
  );
  const markup = container.querySelector(MASCOT)?.outerHTML;
  unmount();
  if (markup === undefined) throw new Error("the mascot drew no figure");
  return markup;
}

function inSession(session: OpenEpicStoreHandle, children: ReactNode) {
  return render(
    <EpicSessionContext value={session}>{children}</EpicSessionContext>,
  );
}

function replyTo(chatId: string, quoted: CourierQuotedMessage): void {
  setCourierReply(
    { hostId: HOST_ID, chatId },
    { author: "Someone", text: "the quoted text", quoted },
  );
}

beforeEach(() => {
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
  clearCourierReply({ hostId: HOST_ID, chatId: THREAD_ID });
  clearCourierReply({ hostId: HOST_ID, chatId: ORPHAN_THREAD_ID });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  coolAllEpics();
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
  clearCourierReply({ hostId: HOST_ID, chatId: THREAD_ID });
  clearCourierReply({ hostId: HOST_ID, chatId: ORPHAN_THREAD_ID });
});

describe("CourierReplyBar marks", () => {
  it("draws the bot's mascot in its saved look when replying to the bot in its own chat", () => {
    const session = openSession();
    const reference = savedLookMarkup();
    replyTo(BOT_CHAT_ID, { kind: "block", blockId: "block-1" });
    inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />,
    );
    const bar = screen.getByTestId("courier-reply-bar");
    expect(
      bar.querySelector(`[data-testid="bot-mascot-${BOT_CHAT_ID}"]`),
    ).not.toBeNull();
    expect(bar.querySelector(MASCOT)?.outerHTML).toBe(reference);
  });

  it("draws the thread's bot mascot in its saved look when replying to the bot in a thread", () => {
    const session = openSession();
    const reference = savedLookMarkup();
    replyTo(THREAD_ID, { kind: "block", blockId: "block-1" });
    inSession(session, <CourierReplyBar hostId={HOST_ID} chatId={THREAD_ID} />);
    const bar = screen.getByTestId("courier-reply-bar");
    expect(
      bar.querySelector(`[data-testid="bot-mascot-${BOT_CHAT_ID}"]`),
    ).not.toBeNull();
    expect(bar.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(bar.querySelector(MASCOT)?.outerHTML).toBe(reference);
  });

  it.each([BOT_CHAT_ID, THREAD_ID])(
    "draws no mascot when replying to a person's message in %s",
    (chatId) => {
      const session = openSession();
      replyTo(chatId, { kind: "message", messageId: "message-1" });
      inSession(session, <CourierReplyBar hostId={HOST_ID} chatId={chatId} />);
      const bar = screen.getByTestId("courier-reply-bar");
      expect(bar.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
      expect(bar.querySelector(MASCOT)).toBeNull();
      expect(bar.textContent).toContain("Someone");
    },
  );

  it("draws no mark when replying to a bot in a thread whose parent bot record is missing", () => {
    warmEpic(EPIC_ID, [
      chatProjection(ORPHAN_THREAD_ID, {
        title: "Orphan thread",
        userId: "owner-1",
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: "bot-missing",
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(session, HOST_ID);
    replyTo(ORPHAN_THREAD_ID, { kind: "block", blockId: "block-1" });
    inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={ORPHAN_THREAD_ID} />,
    );
    const bar = screen.getByTestId("courier-reply-bar");
    expect(bar.textContent).toContain("Someone");
    expect(bar.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(bar.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(bar.querySelector('[data-testid="worker-mark"]')).toBeNull();
    expect(bar.querySelector(MASCOT)).toBeNull();
  });

  it("keeps a single store listener when no reply is pending and releases it on unmount", () => {
    const session = openSession();
    const originalSubscribe = session.store.subscribe.bind(session.store);
    let listeners = 0;
    vi.spyOn(session.store, "subscribe").mockImplementation((listener) => {
      listeners += 1;
      const stop = originalSubscribe(listener);
      return () => {
        listeners -= 1;
        stop();
      };
    });
    const { unmount } = inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />,
    );
    expect(screen.queryByTestId("courier-reply-bar")).toBeNull();
    expect(listeners).toBe(1);
    unmount();
    expect(listeners).toBe(0);
  });

  it("shows clean text with no markdown asterisks in the excerpt", () => {
    const session = openSession();
    setCourierReply(
      { hostId: HOST_ID, chatId: BOT_CHAT_ID },
      {
        author: "Release helper",
        text: "**The database change** (cloud, staging first): check *every* [step](https://example.com/steps).",
        quoted: { kind: "block", blockId: "block-1" },
      },
    );
    inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />,
    );
    const bar = screen.getByTestId("courier-reply-bar");
    expect(bar.textContent).not.toContain("*");
    expect(bar.textContent).toContain(
      "The database change (cloud, staging first): check every step.",
    );
  });

  it("keeps a literal middle dot in a bot reply excerpt", () => {
    const session = openSession();
    setCourierReply(
      { hostId: HOST_ID, chatId: BOT_CHAT_ID },
      {
        author: "Release helper",
        text: "API · deploy failed",
        quoted: { kind: "block", blockId: "block-1" },
      },
    );
    inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />,
    );
    expect(screen.getByTestId("courier-reply-bar").textContent).toContain(
      "API · deploy failed",
    );
  });

  it("keeps a person's literal markdown-like text unchanged in the reply bar", () => {
    const session = openSession();
    setCourierReply(
      { hostId: HOST_ID, chatId: BOT_CHAT_ID },
      {
        author: "You",
        text: "1. first",
        quoted: { kind: "message", messageId: "message-1" },
      },
    );
    inSession(
      session,
      <CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />,
    );
    expect(screen.getByTestId("courier-reply-bar").textContent).toContain(
      "1. first",
    );
  });
});

describe("CourierQuoteStrip marks", () => {
  function renderStrip(
    props: Pick<Parameters<typeof CourierQuoteStrip>[0], "side" | "target">,
  ): HTMLElement {
    const session = openSession();
    render(
      <BotChat
        session={session}
        botName="Release helper"
        jump={() => undefined}
        messages={[]}
        transcriptWindow={null}
      >
        <CourierQuoteStrip
          findUnitId={null}
          side={props.side}
          author="Release helper"
          text="the quoted text"
          target={props.target}
        />
      </BotChat>,
    );
    return screen.getByTestId("courier-bubble-quote");
  }

  it("draws the owning bot's mascot on a person's reply that quotes a bot block", () => {
    const reference = savedLookMarkup();
    const strip = renderStrip({
      side: "person",
      target: { kind: "block", blockId: "block-1" },
    });
    expect(
      strip.querySelector(`[data-testid="bot-mascot-${BOT_CHAT_ID}"]`),
    ).not.toBeNull();
    expect(strip.querySelector(MASCOT)?.outerHTML).toBe(reference);
  });

  it("draws the owning bot's mascot on a person's reply that quotes text the person sent to an agent", () => {
    const strip = renderStrip({
      side: "person",
      target: {
        kind: "sent-text",
        receiverAgentId: "agent-1",
        messageText: "the quoted text",
        repliedAt: 1,
      },
    });
    expect(
      strip.querySelector(`[data-testid="bot-mascot-${BOT_CHAT_ID}"]`),
    ).not.toBeNull();
  });

  it.each([
    ["a person's message", "person", { kind: "message", messageId: "m-1" }],
    ["no target", "person", null],
    ["a bot's own bubble", "bot", { kind: "block", blockId: "block-1" }],
  ] as const)("draws no mascot for %s", (_name, side, target) => {
    const strip = renderStrip({ side, target });
    expect(strip.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(strip.querySelector(MASCOT)).toBeNull();
  });

  it("draws no mascot outside a bot's chat", () => {
    render(
      <CourierQuoteStrip
        findUnitId={null}
        side="person"
        author="Release helper"
        text="the quoted text"
        target={{ kind: "block", blockId: "block-1" }}
      />,
    );
    expect(
      screen
        .getByTestId("courier-bubble-quote")
        .querySelector('[data-testid^="bot-mascot-"]'),
    ).toBeNull();
  });
});
