import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import { openBotSession } from "@/components/courier/__tests__/courier-bot-session-fixture";
import { CourierBubbleQuote } from "@/components/courier/courier-bubble-quote";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { MemberResolver } from "@/lib/identity/member-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

const HOST_ID = "host-1";
const CHAT_ID = "bot-chat-1";
const TILE_ID = "tile-1";
const VIEWER_ID = "user-viewer";

const QUOTE: ToolCallQuotedPersonMessage = {
  messageId: "person-message-1",
  text: "Can you check the deploy?",
  senderUserId: VIEWER_ID,
};

const KNOWS_NO_ONE: MemberResolver = () => null;

/** The chat's rows, holding the message `QUOTE` answers. */
const ROWS: ReadonlyArray<ChatMessage> = [
  { ...makeMessage(0, "user"), id: QUOTE.messageId },
];

/** The tile's jump (`chat-tile.tsx`): a request parked for its own tile. */
function parkTileJump(target: ChatTranscriptJumpTarget): void {
  useChatTranscriptJumpStore
    .getState()
    .requestTileJump(HOST_ID, CHAT_ID, TILE_ID, target);
}

/** `chat: null` renders the quote outside a bot's chat. */
function renderQuote(input: {
  readonly quote?: ToolCallQuotedPersonMessage;
  readonly chat?: {
    readonly jump: (target: ChatTranscriptJumpTarget) => void;
    readonly messages: ReadonlyArray<ChatMessage>;
  } | null;
  readonly resolveMember?: MemberResolver;
}): void {
  const chat =
    input.chat === undefined
      ? { jump: parkTileJump, messages: ROWS }
      : input.chat;
  const quote = <CourierBubbleQuote quote={input.quote ?? QUOTE} />;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonMembersContext value={input.resolveMember ?? KNOWS_NO_ONE}>
        {chat === null ? (
          quote
        ) : (
          <BotChat
            session={openBotSession("Release helper")}
            botName="Release helper"
            jump={chat.jump}
            messages={chat.messages}
            transcriptWindow={null}
          >
            {quote}
          </BotChat>
        )}
      </PersonMembersContext>
    </QueryClientProvider>,
  );
}

function parkedJump() {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey(HOST_ID, CHAT_ID)
  ];
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: VIEWER_ID,
      userName: "Vera Viewer",
      email: "vera@example.com",
    },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ status: "signed-out", profile: null });
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

describe("CourierBubbleQuote", () => {
  it("names the viewer 'You' beside the stored text of their own message", () => {
    renderQuote({ chat: null });

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "You: Can you check the deploy?",
    );
  });

  it("names another person by their member name", () => {
    renderQuote({
      chat: null,
      quote: { ...QUOTE, senderUserId: "user-teammate" },
      resolveMember: (userId) =>
        userId === "user-teammate"
          ? { displayName: "Tessa Teammate", avatarUrl: null }
          : null,
    });

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "Tessa Teammate: Can you check the deploy?",
    );
  });

  it("leaves the author out when the person is unknown and still shows the text", () => {
    renderQuote({
      chat: null,
      quote: { ...QUOTE, senderUserId: "user-stranger" },
    });

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "Can you check the deploy?",
    );
  });

  it("draws nothing for an unknown author and no text", () => {
    renderQuote({
      quote: { ...QUOTE, senderUserId: "user-stranger", text: "" },
    });

    expect(screen.queryByTestId("courier-bubble-quote")).toBeNull();
  });

  it("keeps a person's literal markdown-like text unchanged", () => {
    renderQuote({
      chat: null,
      quote: { ...QUOTE, text: "1. first\n# 5\na * b" },
    });

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "You: 1. first\n# 5\na * b",
    );
  });
});

describe("CourierBubbleQuote: a way to the message", () => {
  it("is a button named by what it reads and then where it goes", () => {
    renderQuote({});

    expect(
      screen.getByRole("button", {
        name: /^You: ?Can you check the deploy\?, go to message$/,
      }),
    ).toBe(screen.getByTestId("courier-bubble-quote"));
  });

  it("is named by its text alone when the author is unknown", () => {
    renderQuote({ quote: { ...QUOTE, senderUserId: "user-stranger" } });

    expect(
      screen.getByRole("button", {
        name: /^Can you check the deploy\?, go to message$/,
      }),
    ).toBe(screen.getByTestId("courier-bubble-quote"));
  });

  it("parks a jump to the quoted message for its own tile when pressed", async () => {
    renderQuote({});

    await userEvent.click(screen.getByRole("button"));

    expect(parkedJump()).toMatchObject({
      target: { kind: "message", messageId: "person-message-1" },
      tileInstanceId: TILE_ID,
    });
  });

  it("jumps on Enter and on Space with the strip focused, and lets go of focus", async () => {
    const targets: ChatTranscriptJumpTarget[] = [];
    renderQuote({
      chat: {
        jump: (target) => {
          targets.push(target);
        },
        messages: ROWS,
      },
    });
    const user = userEvent.setup();

    const strip = screen.getByRole("button");

    await user.tab();
    expect(strip).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    expect(strip).not.toBe(document.activeElement);

    await user.tab();
    expect(strip).toBe(document.activeElement);
    await user.keyboard(" ");
    expect(strip).not.toBe(document.activeElement);

    expect(targets).toEqual([
      { kind: "message", messageId: "person-message-1" },
      { kind: "message", messageId: "person-message-1" },
    ]);
  });
});

describe("CourierBubbleQuote: only text", () => {
  it.each([
    {
      name: "when the message is gone from a chat held whole",
      chat: { jump: parkTileJump, messages: [] },
    },
    { name: "outside a bot's chat", chat: null },
  ])("is a plain element, not a button, $name", async ({ chat }) => {
    renderQuote({ chat });

    const strip = screen.getByTestId("courier-bubble-quote");
    await userEvent.click(strip);

    expect(screen.queryByRole("button")).toBeNull();
    expect(strip.tagName).toBe("DIV");
    expect(strip.textContent).toBe("You: Can you check the deploy?");
    expect(parkedJump()).toBeUndefined();
  });
});
