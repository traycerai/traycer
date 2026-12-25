import type { ReactNode } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import type { ConnectorBots } from "./connector-list-model";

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
  readonly bot: Pick<
    ConnectorUsageBot,
    "taskId" | "botOwnerKey" | "botChatId" | "appearance"
  >;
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

/** The bots a Disconnect stops, by name, under its question's first line. */
export function StoppingBots(props: {
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  return (
    <ul className="flex min-w-0 flex-col gap-2 px-5 pb-5 text-ui-sm">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-w-0 items-center gap-2.5"
        >
          <UsageBotMascot bot={bot} />
          <span className="min-w-0 wrap-anywhere">{bot.title}</span>
        </li>
      ))}
    </ul>
  );
}

/** The bots that use a connector, each with the way to its settings. */
export function ConnectorBotList(props: {
  readonly bots: readonly ConnectorUsageBot[];
  readonly catalogueId: string | null;
}): ReactNode {
  const navigate = useNavigate();
  const router = useRouter();
  const busy = useBotSettingsDialogStore((state) => state.target !== null);
  const provider = connectorCatalogueProvider(props.catalogueId ?? "");
  const channels =
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    connectorMentionProviderSchema.safeParse(provider).success;
  function edit(bot: ConnectorUsageBot, opener: HTMLElement): void {
    if (!openUsageBotSettings(bot, channels ? "channels" : "triggers", opener))
      return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (!pending) return;
    const cancel = () => settleUsageBotSettings(pending, null);
    closeSystemOverlay();
    activateTabIntent(
      async (options) => {
        try {
          await navigate(options);
          const match = router.state.matches.at(-1);
          if (
            match?.routeId !== "/epics/$epicId/$tabId" ||
            match.params.epicId !== bot.taskId ||
            match.status !== "success"
          )
            cancel();
        } catch (error) {
          cancel();
          throw error;
        }
      },
      openEpicTabIntent({ epicId: bot.taskId, focus: undefined }),
      { onRejected: cancel },
    );
  }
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
            disabled={busy}
            onClick={(event) => edit(bot, event.currentTarget)}
          >
            Edit bot
          </Button>
        </li>
      ))}
    </ul>
  );
}
