import type { ReactNode } from "react";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { DiscordChoiceDialog } from "@/components/task-bots/bot-channels/discord/discord-choice-dialog";
import { Button } from "@/components/ui/button";
import { ConnectorLine } from "./connector-list-row";
import type { DiscordListing } from "./discord-connection-model";
import { UsageBotMascot } from "./usage-bot-mascot";

/** "Add a bot to Discord": the environment's bots, and a new one. */
export function DiscordBotPicker(props: {
  readonly picker: DiscordListing["picker"];
  readonly locked: boolean;
}): ReactNode {
  const { picker } = props;
  const { bots, retry } = picker;
  return (
    <DiscordChoiceDialog
      open={picker.open}
      onOpenChange={picker.onOpenChange}
      returnFocusTo={picker.opener}
      title="Add a bot to Discord"
      unread={bots === null ? <BotsUnread retry={retry} /> : null}
      locked={props.locked}
      choices={(bots ?? []).map((bot) => ({
        key: usageBotKey(bot),
        mark: <UsageBotMascot bot={bot} />,
        name: bot.title,
        onPick: () => picker.onPick(bot),
      }))}
      other={{
        name: "New bot",
        external: false,
        locked: false,
        onPick: picker.onNewBot,
      }}
    />
  );
}

function BotsUnread(props: { readonly retry: (() => void) | null }): ReactNode {
  const { retry } = props;
  return (
    <div role="status" className="flex min-h-11 items-center gap-3 px-3 py-2.5">
      {retry === null ? (
        <ConnectorLine tone="busy">Loading bots</ConnectorLine>
      ) : (
        <>
          <ConnectorLine tone="failed">Couldn't load bots.</ConnectorLine>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={retry}
          >
            Retry
          </Button>
        </>
      )}
    </div>
  );
}
