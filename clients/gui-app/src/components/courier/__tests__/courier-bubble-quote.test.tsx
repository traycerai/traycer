import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  ChatQuoteJumpContext,
  type ChatQuoteJump,
} from "@/components/chat/chat-quote-jump";
import { CourierBubbleQuote } from "@/components/courier/courier-bubble-quote";
import type { QuoteJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { MemberResolver } from "@/lib/identity/member-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";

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

/** The tile's quote jump (`chat-tile.tsx`), where a message is known to be there. */
const TILE_JUMP: ChatQuoteJump = {
  jump: (target) => {
    useChatTranscriptJumpStore
      .getState()
      .requestTileJump(HOST_ID, CHAT_ID, TILE_ID, target);
  },
  isGone: () => false,
};

function renderQuote(input: {
  readonly quote?: ToolCallQuotedPersonMessage;
  readonly quoteJump?: ChatQuoteJump | null;
  readonly resolveMember?: MemberResolver;
}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonMembersContext value={input.resolveMember ?? KNOWS_NO_ONE}>
        <ChatQuoteJumpContext
          value={input.quoteJump === undefined ? TILE_JUMP : input.quoteJump}
        >
          <CourierBubbleQuote quote={input.quote ?? QUOTE} />
        </ChatQuoteJumpContext>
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
  useAuthStore.setState({ status: "signed-out", profile: null });
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

describe("CourierBubbleQuote", () => {
  it("names the viewer 'You' beside the stored text of their own message", () => {
    renderQuote({});

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "YouCan you check the deploy?",
    );
  });

  it("names another person by their member name", () => {
    renderQuote({
      quote: { ...QUOTE, senderUserId: "user-teammate" },
      resolveMember: (userId) =>
        userId === "user-teammate"
          ? { displayName: "Tessa Teammate", avatarUrl: null }
          : null,
    });

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "Tessa TeammateCan you check the deploy?",
    );
  });

  it("leaves the author out when the person is unknown and still shows the text", () => {
    renderQuote({ quote: { ...QUOTE, senderUserId: "user-stranger" } });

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
});

describe("CourierBubbleQuote: a way to the message", () => {
  it("is a button with a name that says where it goes", () => {
    renderQuote({});

    expect(
      screen.getByRole("button", {
        name: "Go to the message this replies to",
      }),
    ).toBe(screen.getByTestId("courier-bubble-quote"));
  });

  it("is described by the author and the text it quotes", () => {
    renderQuote({});

    const button = screen.getByRole("button");
    const describedBy = button.getAttribute("aria-describedby");

    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      "YouCan you check the deploy?",
    );
    expect(
      screen.getByRole("button", {
        description: "YouCan you check the deploy?",
      }),
    ).toBe(button);
  });

  it("parks a jump to the quoted message for its own tile when pressed", async () => {
    renderQuote({});

    await userEvent.click(screen.getByRole("button"));

    expect(parkedJump()).toMatchObject({
      target: { kind: "message", messageId: "person-message-1" },
      tileInstanceId: TILE_ID,
    });
  });

  it("jumps on Enter and on Space with the strip focused", async () => {
    const targets: QuoteJumpTarget[] = [];
    renderQuote({
      quoteJump: {
        jump: (target) => {
          targets.push(target);
        },
        isGone: () => false,
      },
    });
    const user = userEvent.setup();

    await user.tab();
    expect(screen.getByRole("button")).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");

    expect(targets).toEqual([
      { kind: "message", messageId: "person-message-1" },
      { kind: "message", messageId: "person-message-1" },
    ]);
  });

  it("asks whether the message is gone about the message it quotes", () => {
    const asked: QuoteJumpTarget[] = [];
    renderQuote({
      quoteJump: {
        jump: () => undefined,
        isGone: (target) => {
          asked.push(target);
          return false;
        },
      },
    });

    expect(asked[0]).toEqual({
      kind: "message",
      messageId: "person-message-1",
    });
  });
});

describe("CourierBubbleQuote: only text", () => {
  it("is a plain element, not a button, when the message is known to be gone", async () => {
    renderQuote({ quoteJump: { jump: TILE_JUMP.jump, isGone: () => true } });

    const strip = screen.getByTestId("courier-bubble-quote");
    await userEvent.click(strip);

    expect(screen.queryByRole("button")).toBeNull();
    expect(strip.tagName).toBe("DIV");
    expect(strip.hasAttribute("aria-label")).toBe(false);
    expect(strip.textContent).toBe("YouCan you check the deploy?");
    expect(parkedJump()).toBeUndefined();
  });

  it("is a plain element, not a button, outside a chat tile", async () => {
    renderQuote({ quoteJump: null });

    const strip = screen.getByTestId("courier-bubble-quote");
    await userEvent.click(strip);

    expect(screen.queryByRole("button")).toBeNull();
    expect(strip.tagName).toBe("DIV");
    expect(strip.textContent).toBe("YouCan you check the deploy?");
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });
});
