import { useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { useTaskTitles } from "@/components/settings/panels/use-worktree-task-titles";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { useHostClient } from "@/lib/host";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { botCount, type ConnectorBots } from "./connector-list-model";
import { useOpenConnectorBot } from "./use-open-connector-bot";

/**
 * How many bots use a connector, in its row's line. Pressed, it says which
 * ones. Somebody who may only look at the connectors reads the number.
 */
export function ConnectorBotsCount(props: {
  readonly bots: Exclude<ConnectorBots, null>;
  readonly opens: boolean;
}): ReactNode {
  const { bots, opens } = props;
  const insets = useSafeAreaCollisionPadding();
  if (bots === "unread") return "Bots unknown";
  const count = bots.length === 1 ? "1 bot" : `${bots.length} bots`;
  if (!opens) return count;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="underlined"
          size="inline-xs"
          // A finger's 44px: over the row's name, and short of what is below.
          className="pointer-coarse:relative pointer-coarse:before:absolute pointer-coarse:before:-inset-x-2 pointer-coarse:before:-top-5 pointer-coarse:before:-bottom-2"
        >
          {count}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // On a phone the list would end at the window's side.
        collisionPadding={{
          ...insets,
          left: Math.max(insets.left, 8),
          right: Math.max(insets.right, 8),
        }}
        className="w-max min-w-58"
      >
        <BotItems bots={bots} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Each bot with the name of its task. Mounted, and so read, once it is open. */
function BotItems(props: {
  readonly bots: readonly ConnectorUsageBot[];
}): ReactNode {
  const { bots } = props;
  const openBot = useOpenBot();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const tasks = useTaskTitles(
    useTaskRecordRequester(useHostClient()),
    useMemo(() => bots.map(({ taskId }) => taskId), [bots]),
    cloudAuthorized,
  );
  return bots.map((bot) => (
    <DropdownMenuItem
      key={usageBotKey(bot)}
      className="gap-2"
      onSelect={() => openBot(bot)}
    >
      <UsageBotMascot bot={bot} />
      <span className="min-w-0 flex-1 truncate">{bot.title}</span>
      <span className="max-w-40 min-w-0 truncate text-ui-xs text-muted-foreground">
        {tasks.get(bot.taskId)}
      </span>
    </DropdownMenuItem>
  ));
}

/** Leaves Settings for the bot's own tab in its task. */
function useOpenBot(): (bot: ConnectorUsageBot) => void {
  const navigate = useNavigate();
  return ({ taskId, botChatId }) => {
    closeSystemOverlay();
    activateTabIntent(
      navigate,
      openEpicTabIntent({
        epicId: taskId,
        focus: {
          focusedAt: Date.now(),
          focusArtifactId: botChatId,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          migrationSource: undefined,
        },
      }),
      undefined,
    );
  };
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
