import type { ReactNode } from "react";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { DiscordChoiceDialog } from "@/components/task-bots/bot-channels/discord/discord-choice-dialog";
import type { DiscordListing } from "./discord-connection-model";
import { UsageBotMascot } from "./usage-bot-mascot";

/** "Add a bot to Discord": the environment's bots, and a new one. */
export function DiscordBotPicker(props: {
  readonly picker: DiscordListing["picker"];
}): ReactNode {
  const { picker } = props;
  return (
    <DiscordChoiceDialog
      open={picker.open}
      onOpenChange={picker.onOpenChange}
      title="Add a bot to Discord"
      choices={picker.bots.map((bot) => ({
        key: usageBotKey(bot),
        mark: <UsageBotMascot bot={bot} />,
        name: bot.title,
        onPick: () => picker.onPick(bot),
      }))}
      other={{ name: "New bot", external: false, onPick: picker.onNewBot }}
    />
  );
}
