import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import {
  openBotOverSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorBots } from "./connector-list-model";
import { returnToConnector } from "./use-connector-focus";

/** Opens the list of the bots that use a connector. */
export function ConnectorBotsButton(props: {
  readonly bots: ConnectorBots;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  const { bots, expanded } = props;
  if (bots === null) return null;
  if (bots === "unread")
    return <span className="text-ui-sm text-muted-foreground">Unknown</span>;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="row-count"
      aria-expanded={expanded}
      onClick={props.onToggle}
    >
      {bots.length === 1 ? "1 bot" : `${bots.length} bots`}
      <Chevron aria-hidden />
    </Button>
  );
}

/** An open task's own row is newer than the picture the usage read carried. */
export function UsageBotMascot(props: {
  readonly bot: ConnectorUsageBot;
}): ReactNode {
  const { bot } = props;
  return (
    <OpenTaskChatMark
      epicId={bot.taskId}
      chat={{
        chatId: bot.botChatId,
        ownerUserId: bot.botOwnerKey,
        hostId: null,
      }}
      className="size-3.5"
      mascotSize="sm"
      fallback={
        <BotMascot
          chatId={bot.botChatId}
          appearance={bot.appearance ?? null}
          size="sm"
        />
      }
    />
  );
}

/** The bots that use a connector, each with the way to its settings. */
export function ConnectorBotList(props: {
  readonly bots: readonly ConnectorUsageBot[];
  readonly catalogueId: string | null;
}): ReactNode {
  const opened = useBotSettingsDialogStore((state) => state.target);
  const provider = connectorCatalogueProvider(props.catalogueId ?? "");
  const channels =
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    connectorMentionProviderSchema.safeParse(provider).success;
  return (
    <ul className="min-w-0 divide-y border-t">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-w-0 items-center gap-2 py-2"
        >
          <UsageBotMascot bot={bot} />
          <span className="min-w-0 flex-1 truncate text-ui-sm">
            {bot.title}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={opened !== null}
            onClick={(event) =>
              openBotOverSettings({
                bot,
                initialTab: channels ? "channels" : "triggers",
                triggersOn: null,
                opener: event.currentTarget,
                releaseAnchor: returnToConnector(event.currentTarget),
              })
            }
          >
            Edit bot
            {opened?.taskId === bot.taskId &&
            opened.botChatId === bot.botChatId ? (
              <MutedAgentSpinner />
            ) : null}
          </Button>
        </li>
      ))}
    </ul>
  );
}
