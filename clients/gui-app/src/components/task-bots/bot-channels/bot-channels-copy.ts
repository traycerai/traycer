import type { SlackChannelRefusal } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorBotWhoCanMessage } from "@traycer/protocol/environment/connector-bot-audience";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";

/** Visible words of a bot's Channels section. */
export const BOT_CHANNELS_COPY = {
  section: BOT_CONNECTION_COPY.channels,
  connect: "Connect",
  handle: "Handle",
  channels: "Channels",
  remove: "Remove",
  mention: "Mention",
  everyMessage: "Every message",
  emoji: "Emoji",
  emojiPlaceholder: ":eyes:",
  addChannel: "Add channel",
  audience: BOT_CONNECTION_COPY.audience,
  loadFailed: "Couldn't load Channels.",
  retry: "Retry",
} as const;

export const AUDIENCE_LABELS: Readonly<
  Record<ConnectorBotWhoCanMessage, string>
> = {
  bot_access: BOT_CONNECTION_COPY.botAccess,
  environment: BOT_CONNECTION_COPY.environmentAccess,
  anyone: BOT_CONNECTION_COPY.anyoneAccess,
};

/** One line for each reason Slack refused a handle. */
export const SLACK_REFUSAL_COPY: Readonly<Record<SlackChannelRefusal, string>> =
  {
    paid_plan_required: "A paid Slack plan is required.",
    admin_usergroups_required:
      "Ask a Slack admin to allow managing user groups.",
    handle_taken: "That handle is taken in Slack.",
  };
