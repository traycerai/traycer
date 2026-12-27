import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import type { HostNotificationFeedEntry } from "@/stores/notifications/host-notifications-store";

/** The open `bot.service` row of the bot Reviewer in `chatId`, filed at `updatedAt`. */
export function botServiceEntry(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly updatedAt: number;
  readonly stop: Pick<
    HostNotificationBotServicePayload,
    "cause" | "account" | "providerId" | "profileId"
  > &
    Partial<Pick<HostNotificationBotServicePayload, "service">>;
}): HostNotificationFeedEntry {
  const { epicId, chatId, updatedAt, stop } = input;
  const id = `bot-service-${chatId}-${stop.cause}`;
  return {
    id,
    updatedAt,
    readAt: null,
    kind: "bot.service",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId,
    chatId,
    payload: {
      kind: "bot_service",
      epicId,
      chatId,
      chatTitle: "Reviewer",
      taskTitle: "Deploy checkout fix",
      service: "slack",
      ...stop,
    },
  };
}
