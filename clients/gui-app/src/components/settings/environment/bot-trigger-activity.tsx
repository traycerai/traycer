import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  CONNECTOR_COUNT_LIMIT,
  CONNECTOR_COUNT_SCOPES,
  type ConnectorBindingDetails,
  type ConnectorBotKey,
  type ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import {
  useConnectorCountsList,
  type ConnectorCountsAsked,
} from "@/hooks/bot-connectors/use-connector-counts-query";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useMessageTime } from "@/lib/relative-time";
import { ConnectorLine } from "./connector-list-row";
import { BotStanding } from "./pagerduty-bot";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Every project of a Sentry organization, which the others are part of. */
const ALL_PROJECTS = "all";
const MAX_COUNT_LEVELS = 10;
const MAX_IDENTIFIER_LENGTH = 255;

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
  if (bot.paused)
    return (
      <BotStanding>
        <ConnectorLine tone="plain">Paused</ConnectorLine>
      </BotStanding>
    );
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
  const requests = countRequests(bindings, bindingIds, installKey);
  const results = useConnectorCountsList(bot, requests, requests.length > 0);
  const open = openTotal(results, requests);
  return open === null ? null : (
    <ChatLink taskId={bot.taskId} chatId={bot.botChatId}>
      {`${open.toLocaleString()}${open >= CONNECTOR_COUNT_LIMIT ? "+" : ""} open now`}
    </ChatLink>
  );
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function triggerLevels(
  trigger: ConnectorBindingDetails["triggers"][number],
): readonly string[] | null {
  const raw = trigger.parameters.levels;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const valid = raw.filter(
    (item): item is string =>
      typeof item === "string" &&
      item.length > 0 &&
      item.length <= MAX_IDENTIFIER_LENGTH,
  );
  return valid.length > 0 ? valid : null;
}

function bindingLevels(
  binding: ConnectorBindingDetails,
): ReadonlySet<string> | null {
  if (binding.triggers.length === 0) return null;
  const levels = new Set<string>();
  for (const trigger of binding.triggers) {
    const only = triggerLevels(trigger);
    if (only === null) return null;
    for (const level of only) levels.add(level);
  }
  return levels;
}

function scopeLevelsMap(
  bindings: readonly ConnectorBindingDetails[],
  bindingIds: readonly string[],
): Map<string, ReadonlySet<string> | null> {
  const wanted = new Set(bindingIds);
  const byScope = new Map<string, ReadonlySet<string> | null>();
  for (const binding of bindings) {
    if (!wanted.delete(binding.id)) continue;
    const next = bindingLevels(binding);
    const current = byScope.get(binding.scopeKey);
    if (current === undefined) {
      byScope.set(binding.scopeKey, next);
      continue;
    }
    if (current === null || next === null) {
      byScope.set(binding.scopeKey, null);
      continue;
    }
    byScope.set(binding.scopeKey, new Set([...current, ...next]));
  }
  if (wanted.size > 0) byScope.clear();
  return byScope;
}

function resolveAllScopeOverlap(
  byScope: Map<string, ReadonlySet<string> | null>,
): boolean {
  if (!byScope.has(ALL_PROJECTS)) return true;
  const allLevels = byScope.get(ALL_PROJECTS) ?? null;
  if (allLevels === null) {
    byScope.clear();
    byScope.set(ALL_PROJECTS, null);
    return true;
  }
  for (const [scopeKey, levels] of [...byScope.entries()]) {
    if (scopeKey === ALL_PROJECTS) continue;
    // Cannot subtract `all`'s levels from an unfiltered project scope without knowing every server level.
    if (levels === null) return false;
    const extra = new Set([...levels].filter((level) => !allLevels.has(level)));
    if (extra.size === 0) byScope.delete(scopeKey);
    else byScope.set(scopeKey, extra);
  }
  return true;
}

function countRequests(
  bindings: readonly ConnectorBindingDetails[],
  bindingIds: readonly string[],
  installKey: string,
): readonly ConnectorCountsAsked[] {
  const byScope = scopeLevelsMap(bindings, bindingIds);
  if (
    !resolveAllScopeOverlap(byScope) ||
    byScope.size === 0 ||
    byScope.size > CONNECTOR_COUNT_SCOPES
  ) {
    return [];
  }
  const groups = new Map<
    string,
    { readonly levels: string[] | null; readonly scopeKeys: string[] }
  >();
  for (const [scopeKey, levelSet] of byScope.entries()) {
    const levels = levelSet === null ? null : [...levelSet].sort(compareText);
    if (levels !== null && levels.length > MAX_COUNT_LEVELS) return [];
    const key = levels === null ? "" : JSON.stringify(levels);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { levels, scopeKeys: [scopeKey] });
    } else {
      group.scopeKeys.push(scopeKey);
    }
  }
  return [...groups.values()].map(
    ({ levels, scopeKeys }): ConnectorCountsAsked =>
      levels === null
        ? { provider: "sentry", installKey, scopeKeys, want: "open" }
        : { provider: "sentry", installKey, scopeKeys, want: "open", levels },
  );
}

/** Null while any part of it isn't known. A count stops at the limit. */
function openTotal(
  results: readonly UseQueryResult<readonly ConnectorScopeCounts[]>[],
  requests: readonly ConnectorCountsAsked[],
): number | null {
  if (requests.length === 0 || results.length !== requests.length) {
    return null;
  }
  let total = 0;
  for (let index = 0; index < results.length; index += 1) {
    const counts = results[index].data;
    if (
      counts === undefined ||
      counts.length !== requests[index].scopeKeys.length
    ) {
      return null;
    }
    for (const { open } of counts) {
      if (open === null) return null;
      total += open;
    }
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
      className="max-sm:-ms-px max-sm:max-w-full max-sm:whitespace-normal"
      onClick={() => openChat(props.taskId, props.chatId)}
    >
      {props.children}
    </Button>
  );
}
