import { useEffect, useEffectEvent } from "react";
import {
  takeBotAdding,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { BotChannelsForm } from "./use-bot-channels-form";
import type { SlackRow } from "./use-slack-row";

/**
 * Starts the add that Settings opened these Channels for, once it is known how
 * the bot stands with Slack. One that is there, waits or was refused is left as
 * its row shows it.
 */
export function useAskedSlackAdd(
  slack: SlackRow,
  { slackApp, channels }: Pick<BotChannelsForm, "slackApp" | "channels">,
  editable: boolean,
): void {
  const asked = useBotSettingsDialogStore(
    (state) => state.target?.adding === "slack",
  );
  const known =
    slackApp.query.data !== undefined && !slack.reading && !slack.busy;
  const start = useEffectEvent(() => {
    if (
      takeBotAdding() &&
      slackApp.own &&
      !serviceUnread(channels.data, "slack") &&
      !slack.statusUnread &&
      slack.state === null
    )
      slack.press("add");
  });
  const ready = asked && editable && known;
  useEffect(() => {
    if (ready) start();
  }, [ready]);
}
