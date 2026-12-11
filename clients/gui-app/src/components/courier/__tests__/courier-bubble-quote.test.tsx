import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import { CourierBubbleQuote } from "@/components/courier/courier-bubble-quote";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { MemberResolver } from "@/lib/identity/member-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";

const HOST_ID = "host-1";
const CHAT_ID = "bot-chat-1";
const TILE_ID = "tile-1";
const VIEWER_ID = "user-viewer";

const SCOPE: CourierChatScope = {
  taskId: "task-1",
  chatId: CHAT_ID,
  hostId: HOST_ID,
  botChatId: CHAT_ID,
  botName: "Deploy bot",
  canCreateThread: false,
};

const QUOTE: ToolCallQuotedPersonMessage = {
  messageId: "person-message-1",
  text: "Can you check the deploy?",
  senderUserId: VIEWER_ID,
};

const KNOWS_NO_ONE: MemberResolver = () => null;

function renderQuote(input: {
  readonly quote: ToolCallQuotedPersonMessage;
  readonly scope: CourierChatScope | null;
  readonly tileInstanceId: string | null;
  readonly resolveMember: MemberResolver;
}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonMembersContext value={input.resolveMember}>
        <CourierChatScopeContext value={input.scope}>
          <ChatFindForceTileInstanceIdContext value={input.tileInstanceId}>
            <CourierBubbleQuote quote={input.quote} />
          </ChatFindForceTileInstanceIdContext>
        </CourierChatScopeContext>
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
    renderQuote({
      quote: QUOTE,
      scope: SCOPE,
      tileInstanceId: TILE_ID,
      resolveMember: KNOWS_NO_ONE,
    });

    expect(screen.getByRole("button").textContent).toBe(
      "YouCan you check the deploy?",
    );
  });

  it("names another person by their member name", () => {
    renderQuote({
      quote: { ...QUOTE, senderUserId: "user-teammate" },
      scope: SCOPE,
      tileInstanceId: TILE_ID,
      resolveMember: (userId) =>
        userId === "user-teammate"
          ? { displayName: "Tessa Teammate", avatarUrl: null }
          : null,
    });

    expect(screen.getByRole("button").textContent).toBe(
      "Tessa TeammateCan you check the deploy?",
    );
  });

  it("leaves the author out when the person is unknown and still shows the text", () => {
    renderQuote({
      quote: { ...QUOTE, senderUserId: "user-stranger" },
      scope: SCOPE,
      tileInstanceId: TILE_ID,
      resolveMember: KNOWS_NO_ONE,
    });

    expect(screen.getByRole("button").textContent).toBe(
      "Can you check the deploy?",
    );
  });

  it("parks a jump to the quoted message for its own tile when pressed", async () => {
    renderQuote({
      quote: QUOTE,
      scope: SCOPE,
      tileInstanceId: TILE_ID,
      resolveMember: KNOWS_NO_ONE,
    });

    await userEvent.click(screen.getByRole("button"));

    expect(parkedJump()).toMatchObject({
      target: { kind: "message", messageId: "person-message-1" },
      tileInstanceId: TILE_ID,
    });
  });

  it.each([
    { name: "no tile", scope: SCOPE, tileInstanceId: null },
    {
      name: "a scope with no host",
      scope: { ...SCOPE, hostId: null },
      tileInstanceId: TILE_ID,
    },
  ])(
    "is disabled and parks nothing with $name",
    async ({ scope, tileInstanceId }) => {
      renderQuote({
        quote: QUOTE,
        scope,
        tileInstanceId,
        resolveMember: KNOWS_NO_ONE,
      });

      const button = screen.getByRole("button");
      await userEvent.click(button);

      expect(button).toHaveProperty("disabled", true);
      expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual(
        {},
      );
    },
  );
});
