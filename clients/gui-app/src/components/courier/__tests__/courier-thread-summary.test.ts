import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  WEBHOOK_REQUEST,
  webhookRow,
} from "@/components/chat/__tests__/webhook-chat-fixtures";
import { setupRow } from "@/components/courier/__tests__/courier-setup-row-fixture";
import { courierThreadSummary } from "@/components/courier/courier-thread-summary";
import type { CourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

/**
 * What a thread's chip says about its conversation: how many messages it
 * holds and the newest. A person's reaction is a mark, not a message, so it is
 * neither counted nor ever the newest.
 */

function sendToPerson(id: string, message: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

const PERSON: ChatMessage = {
  ...makeMessage(1, "user"),
  content: "Is it done?",
  createdAt: 10,
};
const BOT: ChatMessage = {
  ...makeMessage(2, "assistant"),
  segments: [sendToPerson("send-1", "Yes, it is done.")],
  completedAt: 20,
  createdAt: 20,
};
const REACTION: ChatMessage = {
  ...makeMessage(3, "user"),
  structuredContent: personReactionContent({
    onMessageId: "record-2",
    onBlockId: "send-1",
    emoji: "🎉",
  }),
  createdAt: 30,
};

function summary(messages: ReadonlyArray<ChatMessage>): CourierThreadSummary {
  return courierThreadSummary(messages, new Set(), true);
}

describe("browser cards in thread summaries", () => {
  const card: ChatMessage = {
    ...makeMessage(4, "assistant"),
    completedAt: 100,
    segments: [
      {
        id: "browser",
        kind: "text",
        markdown: "Browser · Primary",
        isStreaming: false,
        browserSession: {
          hostId: "studio",
          sessionId: "trail",
          tabId: "map",
          profile: "primary",
        },
      },
    ],
  };

  it("leaves the person's message count, preview and time intact when the bot only opened a browser", () => {
    expect(summary([card])).toEqual({
      count: 0,
      newest: null,
      hasHistory: true,
    });
    expect(summary([PERSON, card])).toEqual(summary([PERSON]));
  });

  it("keeps a real reply as the latest message after a browser card", () => {
    expect(summary([PERSON, BOT, card])).toEqual(summary([PERSON, BOT]));
  });
});

describe("courierThreadSummary and a person's reaction", () => {
  it("does not count a reaction", () => {
    expect(summary([PERSON, BOT]).count).toBe(2);
    expect(summary([PERSON, BOT, REACTION]).count).toBe(2);
  });

  it("does not make a reaction the newest message", () => {
    const withReaction = summary([PERSON, BOT, REACTION]);

    expect(withReaction.newest).toEqual(summary([PERSON, BOT]).newest);
    expect(withReaction.newest?.author).toBe("bot");
    expect(withReaction.newest?.text).toBe("Yes, it is done.");
  });

  it("counts nothing and has no newest for a conversation of reactions alone", () => {
    const only = summary([REACTION]);

    expect(only.count).toBe(0);
    expect(only.newest).toBeNull();
  });

  it("keeps a person's later typed message as the newest after a reaction", () => {
    const typed: ChatMessage = {
      ...makeMessage(4, "user"),
      content: "Thanks!",
      createdAt: 40,
    };

    const result = summary([PERSON, BOT, REACTION, typed]);

    expect(result.count).toBe(3);
    expect(result.newest?.text).toBe("Thanks!");
  });
});

describe("courierThreadSummary and a failed worktree setup", () => {
  it("neither counts the setup line nor makes it the newest message", () => {
    const withSetup = summary([PERSON, setupRow(true, ["failed"])]);

    expect(withSetup.count).toBe(1);
    expect(withSetup.newest).toEqual(summary([PERSON]).newest);
  });
});

describe("courierThreadSummary and a webhook's request", () => {
  it("reads as the webhook's name and the request's title", () => {
    const { newest } = summary([webhookRow(WEBHOOK_REQUEST, 50)]);

    expect(newest).toMatchObject({
      author: "external",
      sender: { name: "Alerts" },
      text: "Checkout errors",
    });
  });
});
