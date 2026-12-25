import type { SlackChannelRefusal } from "@traycer/protocol/environment/connector-bot-settings";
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
  loadFailed: "Couldn't load Channels.",
  retry: "Retry",
} as const;

/** One line for each reason Slack refused a handle. */
export const SLACK_REFUSAL_COPY: Readonly<Record<SlackChannelRefusal, string>> =
  {
    paid_plan_required: "A paid Slack plan is required.",
    admin_usergroups_required:
      "Ask a Slack admin to allow managing user groups.",
    handle_taken: "That handle is taken in Slack.",
  };
