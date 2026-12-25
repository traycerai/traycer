import { useEffect, useEffectEvent } from "react";
import {
  takeBotAdding,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import type { BotChannelsForm } from "./use-bot-channels-form";
import type { SlackRow } from "./use-slack-row";

/**
 * Starts the add that Settings opened these Channels for, once it is known how
 * the bot stands with Slack. One that is there, waits or was refused is left as
 * its row shows it.
 */
export function useAskedSlackAdd(
  slack: SlackRow,
  { bot, slackApp }: Pick<BotChannelsForm, "bot" | "slackApp">,
  editable: boolean,
): void {
  const asked = useBotSettingsDialogStore(
    (state) => state.target?.adding === "slack",
  );
  const services = useBotChatServicesQuery(bot, asked && slackApp.own);
  const known =
    slackApp.query.data !== undefined && !services.isLoading && !slack.busy;
  const start = useEffectEvent(() => {
    if (takeBotAdding() && slackApp.own && slack.state === null)
      slack.press("add");
  });
  const ready = asked && editable && known;
  useEffect(() => {
    if (ready) start();
  }, [ready]);
}
