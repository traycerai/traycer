import type { ReactNode } from "react";
import {
  CONNECTOR_COUNT_LIMIT,
  CONNECTOR_COUNT_SCOPES,
  type ConnectorBotKey,
  type ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { useConnectorCounts } from "@/hooks/bot-connectors/use-connector-counts-query";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useMessageTime } from "@/lib/relative-time";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Every project of a Sentry organization, which the others are part of. */
const ALL_PROJECTS = "all";

/**
 * What a connector last sent a bot. Before the first event, how much of what
 * the bot listens to is open in Sentry, the one service that counts it.
 */
export function BotTriggerActivity(props: {
  readonly bot: ConnectorUsageBot;
  readonly catalogueId: string | null;
  readonly installKey: string | null;
}): ReactNode {
  const { bot, catalogueId, installKey } = props;
  const { lastEvent, triggers } = bot;
  const sentry = catalogueId === "sentry";
  if (lastEvent)
    return (
      <LastEvent
        noun={sentry ? "issue" : "event"}
        at={Date.parse(lastEvent.at)}
        taskId={bot.taskId}
        chatId={lastEvent.chatId ?? null}
      />
    );
  // An older server says nothing of the last event, not that there was none.
  return lastEvent === null && sentry && installKey !== null && triggers ? (
    <OpenNow
      bot={{
        taskId: bot.taskId,
        botOwnerKey: bot.botOwnerKey,
        botChatId: bot.botChatId,
      }}
      installKey={installKey}
      bindingIds={triggers.map(({ bindingId }) => bindingId)}
    />
  ) : null;
}

function LastEvent(props: {
  readonly noun: "issue" | "event";
  readonly at: number;
  readonly taskId: string;
  /** Null where this person can't open the chat it went to. */
  readonly chatId: string | null;
}): ReactNode {
  const { taskId, chatId } = props;
  const words = `Last ${props.noun} ${useMessageTime(props.at)}`;
  return chatId === null ? (
    <span className="shrink-0 text-ui-sm text-muted-foreground">{words}</span>
  ) : (
    <ChatLink taskId={taskId} chatId={chatId}>
      {words}
    </ChatLink>
  );
}

function OpenNow(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly bindingIds: readonly string[];
}): ReactNode {
  const { bot, installKey, bindingIds } = props;
  const bindings = useBotConnectorBindings(bot).data?.bindings ?? [];
  const scopeKeys = countedScopes(
    bindings
      .filter(({ id }) => bindingIds.includes(id))
      .map(({ scopeKey }) => scopeKey),
  );
  const { data: counts } = useConnectorCounts(
    bot,
    { provider: "sentry", installKey, scopeKeys, want: "open" },
    scopeKeys.length <= CONNECTOR_COUNT_SCOPES,
  );
  const open = counts === undefined ? null : openTotal(counts);
  return open === null ? null : (
    <ChatLink taskId={bot.taskId} chatId={bot.botChatId}>
      {`${open.toLocaleString()}${open >= CONNECTOR_COUNT_LIMIT ? "+" : ""} open now`}
    </ChatLink>
  );
}

/** The scopes to add up: each project once, or all of them as one. */
function countedScopes(scopeKeys: readonly string[]): string[] {
  return scopeKeys.includes(ALL_PROJECTS)
    ? [ALL_PROJECTS]
    : [...new Set(scopeKeys)];
}

/** Null while any part of it isn't known. A count stops at the limit. */
function openTotal(counts: readonly ConnectorScopeCounts[]): number | null {
  if (counts.length === 0) return null;
  let total = 0;
  for (const { open } of counts) {
    if (open === null) return null;
    total += open;
  }
  return Math.min(total, CONNECTOR_COUNT_LIMIT);
}

function ChatLink(props: {
  readonly taskId: string;
  readonly chatId: string;
  readonly children: string;
}): ReactNode {
  const { openChat } = useUsageBotLinks();
  return (
    <Button
      type="button"
      variant="link"
      size="inline"
      onClick={() => openChat(props.taskId, props.chatId)}
    >
      {props.children}
    </Button>
  );
}
