import type { ReactNode } from "react";
import type { ConnectorServiceAudienceQuery } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";

/** What the bot answers in one service, and whom. */
export function BotListeningPanel(props: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly provider: ConnectorServiceAudienceQuery["provider"];
}): ReactNode {
  const { bot, provider } = props;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1 text-ui-sm">
        <span className="text-foreground">
          Mentions, direct messages, replies
        </span>
        <span className="truncate text-muted-foreground">{props.botName}</span>
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-col border-t",
          useBotEditorSheet() ? "-mx-4" : "-mx-3",
        )}
      >
        <h3 className="px-3.5 pt-2.5 pb-1 text-ui-xs font-semibold text-muted-foreground">
          {BOT_CONNECTION_COPY.audience}
        </h3>
        <BotServiceAudience bot={bot} provider={provider} />
        <BotKnownPeople bot={bot} provider={provider} />
      </div>
    </>
  );
}
