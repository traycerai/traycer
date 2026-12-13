import { afterEach, describe, expect, it } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  notificationSenderMark,
  type NotificationChat,
} from "@/components/notifications/notification-chat";

const EPIC_ID = "epic-sender-marks";

function chatOf(
  chatId: string,
  sender: HostNotificationChatSender | null,
): NotificationChat {
  return { epicId: EPIC_ID, chatId, hostId: "host-a", sender };
}

const DOCS_BOT_SENDER: HostNotificationChatSender = {
  chatKind: "bot",
  hostId: "host-a",
  bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
};

afterEach(() => {
  coolAllEpics();
});

describe("notificationSenderMark", () => {
  const appearance: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#ff0000",
  };

  it("takes an open task's record over the row's sender", () => {
    warmEpic(EPIC_ID, [
      chatProjection("bot", { chatKind: "bot", appearance }),
      chatProjection("worker", { chatKind: "agent" }),
      chatProjection("thread", { chatKind: "thread", parentId: "bot" }),
    ]);

    expect(notificationSenderMark(chatOf("bot", DOCS_BOT_SENDER))).toEqual({
      kind: "bot",
      botChatId: "bot",
      appearance,
    });
    expect(notificationSenderMark(chatOf("worker", DOCS_BOT_SENDER))).toEqual({
      kind: "agent",
    });
    expect(notificationSenderMark(chatOf("thread", DOCS_BOT_SENDER))).toEqual({
      kind: "thread",
    });
  });

  it("gives an open bot with no saved look a null appearance", () => {
    warmEpic(EPIC_ID, [chatProjection("bot", { chatKind: "bot" })]);

    expect(notificationSenderMark(chatOf("bot", null))).toEqual({
      kind: "bot",
      botChatId: "bot",
      appearance: null,
    });
  });

  it("falls back to the sender when the task is not open", () => {
    expect(notificationSenderMark(chatOf("bot", DOCS_BOT_SENDER))).toEqual({
      kind: "bot",
      botChatId: "docs-bot",
      appearance: null,
    });
    expect(
      notificationSenderMark(
        chatOf("x", { chatKind: "thread", hostId: "host-a", bot: null }),
      ),
    ).toEqual({ kind: "thread" });
    expect(
      notificationSenderMark(
        chatOf("x", { chatKind: "agent", hostId: "host-a", bot: null }),
      ),
    ).toEqual({ kind: "agent" });
  });

  it("falls back to the sender when the open task does not hold the chat", () => {
    warmEpic(EPIC_ID, [chatProjection("other", { chatKind: "agent" })]);

    expect(notificationSenderMark(chatOf("bot", DOCS_BOT_SENDER))).toEqual({
      kind: "bot",
      botChatId: "docs-bot",
      appearance: null,
    });
  });

  it("has no mark for a bot sender without its face, or no sender at all", () => {
    expect(
      notificationSenderMark(
        chatOf("bot", { chatKind: "bot", hostId: "host-a", bot: null }),
      ),
    ).toBeNull();
    expect(notificationSenderMark(chatOf("bot", null))).toBeNull();
  });
});
