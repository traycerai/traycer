import type {
  SlackChannelRefusal,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";

/** Visible words of a bot's Channels section. */
export const BOT_CHANNELS_COPY = {
  section: BOT_CONNECTION_COPY.channels,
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
      "A Slack admin can allow user groups in Workspace settings, under Roles & permissions.",
    handle_taken: "That handle is taken in Slack.",
  };

export interface SlackFallback {
  readonly address: string;
  readonly reason: string;
}

/** Only a saved, enabled bot can be reached through Traycer without its own mention. */
export function slackFallback(
  slack: SlackConnectedChannel | null,
): SlackFallback | null {
  if (!slack?.enabled || slack.handle === null) return null;
  const { handle, refusal } = slack;
  if (
    refusal !== "admin_usergroups_required" &&
    refusal !== "paid_plan_required"
  )
    return null;
  const guidance =
    refusal === "paid_plan_required"
      ? "It needs a paid Slack plan."
      : SLACK_REFUSAL_COPY[refusal];
  return {
    address: `@Traycer ${handle}`,
    reason: `Slack didn't allow @${handle}. ${guidance}`,
  };
}
