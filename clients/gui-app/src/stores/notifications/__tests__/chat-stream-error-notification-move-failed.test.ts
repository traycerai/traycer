import { describe, expect, it } from "vitest";
import { chatStreamErrorNotification } from "@/stores/notifications/app-local-notifications-store";

describe("the chat stream-error notification for a move that failed", () => {
  it("says the agent couldn't move, with the computer's own sentence", () => {
    const reason = "The move did not finish.";

    const notification = chatStreamErrorNotification({
      hostId: "host-1",
      epicId: "epic-1",
      chatId: "chat-1",
      details: {
        code: "CHAT_MOVE_FAILED",
        reason,
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });

    expect(notification.message).toBe("Couldn’t move to another computer.");
    expect(notification.detail).toBe(reason);
  });
});
