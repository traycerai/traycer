import type { ReactNode } from "react";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { DiscordRowInChat } from "./discord-service-row";
import type { ServiceRowProps } from "./service-row-view";
import { SlackRowInChat } from "./slack-service-row";

/**
 * Where a chat service hands over its own row, by its id in the catalogue: for
 * the card that adds a bot to it, and for the lines under the bot's messages.
 * A bot is added to any other service in its Channels.
 */
export function ServiceRowFor(
  props: ServiceRowProps & { readonly catalogueId: string },
): ReactNode {
  const { catalogueId, ...row } = props;
  switch (catalogueId) {
    case "slack":
      return <SlackRowInChat {...row} />;
    case "discord":
      return <DiscordRowInChat {...row} />;
    default:
      return <ChannelsServiceRow {...row} />;
  }
}

function ChannelsServiceRow({
  bot,
  locked,
  children,
}: ServiceRowProps): ReactNode {
  return children({
    added: null,
    standing: null,
    add: locked
      ? null
      : () => openBotTab(bot.key.taskId, bot.key.botChatId, "channels"),
    leave: null,
  });
}
