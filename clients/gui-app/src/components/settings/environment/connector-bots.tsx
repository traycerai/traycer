import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { botCount, type ConnectorBots } from "./connector-list-model";
import { useOpenConnectorBot } from "./use-open-connector-bot";

/** Opens the list of the bots that use a connector. */
export function ConnectorBotsButton(props: {
  readonly bots: ConnectorBots;
  /** Bots that `bots` doesn't name. */
  readonly more: number;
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
      {botCount(bots.length + props.more, false)}
      <Chevron aria-hidden />
    </Button>
  );
}

/** An open task's own row is newer than the picture the usage read carried. */
function UsageBotMascot(props: { readonly bot: ConnectorUsageBot }): ReactNode {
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
  /** Bots that `bots` doesn't name. */
  readonly more: number;
  readonly catalogueId: string | null;
}): ReactNode {
  const { bots, more } = props;
  const busy = useBotSettingsDialogStore((state) => state.target !== null);
  const edit = useOpenConnectorBot(props.catalogueId);
  return (
    <ul className="min-w-0 divide-y border-t">
      {bots.map((bot) => (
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
            disabled={busy}
            onClick={(event) => edit(bot, event.currentTarget)}
          >
            Edit bot
          </Button>
        </li>
      ))}
      {more === 0 ? null : (
        <li className="py-2 text-ui-sm text-muted-foreground">
          {botCount(more, bots.length > 0)}
        </li>
      )}
    </ul>
  );
}
