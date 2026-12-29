import type { ReactNode } from "react";
import { openBotTab } from "@/components/task-bots/bot-settings-dialog-store";
import { JiraRowInChat } from "./jira-service-row";
import { DiscordRowInChat } from "./discord-service-row";
import type {
  ServiceRequestReaderProps,
  ServiceRowProps,
} from "./service-row-view";
import { ChatServiceRequestReader } from "./chat-service-request-reader";
import { SlackRowInChat } from "./slack-service-row";
import { TeamsRowInChat } from "./teams-service-row";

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
    case "atlassian":
      return <JiraRowInChat {...row} />;
    case "discord":
      return <DiscordRowInChat {...row} />;
    case "teams":
      return <TeamsRowInChat {...row} />;
    default:
      return <ChannelsServiceRow {...row} />;
  }
}

/** What a request to add the bot says to somebody who can't change the bot. */
export function ServiceRequestReader(
  props: ServiceRequestReaderProps & { readonly catalogueId: string },
): ReactNode {
  const { catalogueId, ...reader } = props;
  switch (catalogueId) {
    case "slack":
    case "teams":
      return <ChatServiceRequestReader {...reader} provider={catalogueId} />;
    default:
      return reader.children(null);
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
