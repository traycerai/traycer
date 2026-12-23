import { parseNotificationPayload } from "../payload";
import { describe, expect, it } from "vitest";
import type { HostNotificationCloudEntryV212 } from "@traycer/protocol/host/notifications/contracts";
import {
  notificationEntityFromHostEntry,
  notificationEntityFromPayload,
  notificationPayloadBelongsToEntity,
} from "@/lib/notifications/notification-entity";

const PHASE_CHAT_ID = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
const PHASE_CLOUD_CHAT_ID = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
const ORDINARY_CHAT_ID = "4b3d6e4a-3cc1-4f32-8ef3-8ed5b1666fc7";

function hostEntry(chatId: string): HostNotificationCloudEntryV212 {
  return {
    id: "notification-1",
    updatedAt: 1,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: "source-1",
    severity: "done",
    outcome: "completed",
    epicId: "epic-1",
    chatId,
    payload: { outcome: "completed", epicId: "epic-1", chatId },
  };
}

describe("notification entity chat ids", () => {
  it.each([
    [PHASE_CHAT_ID, PHASE_CLOUD_CHAT_ID],
    [ORDINARY_CHAT_ID, ORDINARY_CHAT_ID],
  ] as const)(
    "uses cloud chat id %s for host rows and app-local payloads",
    (sourceChatId, cloudChatId) => {
      const hostEntity = notificationEntityFromHostEntry(
        hostEntry(sourceChatId),
      );
      const localPayload = parseNotificationPayload({
        kind: "chat",
        epicId: "epic-1",
        chatId: sourceChatId,
      });
      const localEntity = notificationEntityFromPayload(localPayload);
      const expected = { epicId: "epic-1", chatId: cloudChatId };

      expect(hostEntity).toEqual(expected);
      expect(localEntity).toEqual(expected);
      expect(notificationPayloadBelongsToEntity(localPayload, expected)).toBe(
        true,
      );
    },
  );

  it("keeps terminal ids unchanged in both terminal payload shapes", () => {
    expect(
      notificationEntityFromPayload({
        kind: "terminal",
        epicId: "epic-1",
        terminalId: PHASE_CHAT_ID,
      }),
    ).toEqual({ epicId: "epic-1", chatId: PHASE_CHAT_ID });
    expect(
      notificationEntityFromPayload({
        kind: "chat",
        surface: "terminal",
        epicId: "epic-1",
        chatId: PHASE_CHAT_ID,
      }),
    ).toEqual({ epicId: "epic-1", chatId: PHASE_CHAT_ID });
  });
});
