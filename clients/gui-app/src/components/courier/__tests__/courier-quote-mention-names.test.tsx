import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
  openBotSession,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import {
  clearCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const TOKEN = `@chat:${EPIC_ID}/${BOT_CHAT_ID}`;
const TEXT = `ask ${TOKEN} to retry`;
const TILE_ID = "tile-1";
const MESSAGE_ID = "person-message-1";

function renameChat(session: OpenEpicStoreHandle, title: string): void {
  act(() => {
    session.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT_CHAT_ID]: { ...state.chats.byId[BOT_CHAT_ID], title },
        },
      },
    }));
  });
}

function renderStrip(session: OpenEpicStoreHandle, text: string): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BotChat
        session={session}
        botName="Release helper"
        jump={(target) => {
          useChatTranscriptJumpStore
            .getState()
            .requestTileJump(HOST_ID, BOT_CHAT_ID, TILE_ID, target);
        }}
        messages={[{ ...makeMessage(0, "user"), id: MESSAGE_ID }]}
        transcriptWindow={null}
      >
        <CourierQuoteStrip
          findUnitId={null}
          side="bot"
          author="You"
          text={text}
          target={{ kind: "message", messageId: MESSAGE_ID }}
        />
      </BotChat>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  clearCourierReply({ hostId: HOST_ID, chatId: BOT_CHAT_ID });
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
});

describe("a mention in a reply's quote", () => {
  it("reads as the open chat's title, follows a rename, and still jumps", async () => {
    const session = openBotSession("Release helper");
    renderStrip(session, TEXT);
    const strip = screen.getByTestId("courier-bubble-quote");

    expect(strip.textContent).toContain("ask @Release helper to retry");
    expect(strip.textContent).not.toContain(BOT_CHAT_ID);

    renameChat(session, "Deploy helper");
    expect(strip.textContent).toContain("ask @Deploy helper to retry");

    await userEvent.click(screen.getByRole("button"));
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_ID, BOT_CHAT_ID)
      ],
    ).toMatchObject({
      target: { kind: "message", messageId: MESSAGE_ID },
      tileInstanceId: TILE_ID,
    });
  });

  it("reads an untitled bot, thread and spec by their own untitled names", () => {
    const session = openBotSession("");
    act(() => {
      session.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, "thread-9"],
          byId: {
            ...state.chats.byId,
            "thread-9": chatProjection("thread-9", {
              title: "",
              hostId: HOST_ID,
              chatKind: "thread",
              threadOf: BOT_CHAT_ID,
            }),
          },
        },
        artifacts: {
          allIds: ["spec-9"],
          byId: {
            "spec-9": {
              id: "spec-9",
              kind: "spec",
              title: "",
              folderName: "",
              parentId: null,
              artifactRoomId: null,
              createdAt: 0,
              updatedAt: 0,
              status: null,
              createdManually: false,
            },
          },
        },
      }));
    });
    renderStrip(
      session,
      `ask @chat:${EPIC_ID}/${BOT_CHAT_ID} and @chat:${EPIC_ID}/thread-9 and @spec:${EPIC_ID}/spec-9`,
    );

    expect(screen.getByTestId("courier-bubble-quote").textContent).toContain(
      "ask @New bot and @New thread and @Untitled spec",
    );
  });

  it("reads as @agent where no open task holds the chat", () => {
    render(
      <CourierQuoteStrip
        findUnitId={null}
        side="person"
        author={null}
        text={TEXT}
        target={null}
      />,
    );

    expect(screen.getByTestId("courier-bubble-quote").textContent).toBe(
      "ask @agent to retry",
    );
  });
});

describe("CourierReplyBar", () => {
  it("shows a mention in the replied-to message as its name", () => {
    openBotSession("Release helper");
    setCourierReply(
      { hostId: HOST_ID, chatId: BOT_CHAT_ID },
      {
        author: "Release helper",
        text: TEXT,
        quoted: { kind: "message", messageId: MESSAGE_ID },
      },
    );

    render(<CourierReplyBar hostId={HOST_ID} chatId={BOT_CHAT_ID} />);

    expect(screen.getByTestId("courier-reply-bar").textContent).toContain(
      "ask @Release helper to retry",
    );
  });
});
