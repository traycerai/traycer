import type { ChatMessage } from "@/stores/composer/chat-store";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";

type SlackMessage = NonNullable<ChatMessage["slackMessage"]>;

/** The name a Slack message's row shows. */
export function slackSenderName({ author }: SlackMessage): string {
  const displayName = author.displayName?.trim() ?? "";
  return displayName.length > 0 ? displayName : "Slack user";
}

/** The files a Slack message's row says were left behind. */
export function omittedSlackFileNames({ omitted }: SlackMessage): string {
  return omitted.map((file) => file.fileName).join(", ");
}

/**
 * The name an external row shows: the sender's sanitized display name, or
 * "<Provider> · Event" when that name is blank.
 */
export function externalSenderName(
  sender: NonNullable<ChatMessage["externalMessage"]>["sender"],
): string {
  const displayName = connectorHeaderLabel(sender.displayName ?? "");
  if (displayName.length > 0) return displayName;
  const provider = connectorHeaderLabel(
    connectorProviderLabel(sender.provider),
  );
  return `${provider} · ${BOT_CONNECTION_COPY.event}`;
}
