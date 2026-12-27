import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { Query, QueryClient } from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsClient,
  BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorCall,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  botConnectorQueryKeys,
  type BotConnectorReadScope,
} from "@/lib/query-keys";

/** What a write to a bot's triggers goes through, and the read it settles in. */
export interface BindingsWrite {
  readonly client: BotConnectorSettingsClient;
  readonly origin: BotConnectorSignIn;
  readonly scope: BotConnectorReadScope;
  readonly bot: ConnectorBotKey;
  readonly queryClient: QueryClient;
  /**
   * Set when the server took a write the bindings cache may not show: the
   * cache refused its answer, or a read already in flight may replace it.
   */
  readonly cacheBehind: { current: boolean };
}

/** A press can outlive the render that offered it, including a preceding write. */
export function triggerServiceUnread(
  queryClient: QueryClient,
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
  provider: string,
): boolean {
  return serviceUnread(
    queryClient.getQueryData<ConnectorTriggerDescriptors>(
      botConnectorQueryKeys.descriptors(scope, bot),
    ),
    provider,
  );
}

/** The bindings read this write may send against. Null once it is not a settled list. */
export function settledBindingList(
  io: BindingsWrite,
): readonly ConnectorBindingDetails[] | null {
  const state = io.queryClient.getQueryState<BotBindingsList>(
    botConnectorQueryKeys.bindings(io.scope, io.bot),
  );
  if (state === undefined) return null;
  if (state.status !== "success" || state.fetchStatus !== "idle") return null;
  if (state.isInvalidated || state.data === undefined) return null;
  return state.data.bindings;
}

export function refreshBindings(io: BindingsWrite): Promise<void> {
  return refreshBotConnectorReads(io.queryClient, {
    // Pausing, editing or removing a rule can change a chat receipt too.
    queryKey: botConnectorQueryKeys.bindings(io.scope, io.bot),
  });
}

/** A stale or refused write rereads every connector query for this session. */
export function refreshBotReads(io: BindingsWrite): Promise<void> {
  return refreshBotConnectorReads(
    io.queryClient,
    botConnectorReadsOf(io.scope, io.bot),
  );
}

export function withAnswer(
  list: readonly ConnectorBindingDetails[],
  binding: ConnectorBindingDetails,
): readonly ConnectorBindingDetails[] {
  if (!list.some((row) => row.id === binding.id)) return [...list, binding];
  return list.map((row) => (row.id === binding.id ? binding : row));
}

/**
 * The bindings query as a write saw it before sending. Its answer settles the
 * cache only while that exact query still holds that data: any newer read or
 * write, even within the same millisecond, bumps the count or swaps the data.
 */
type BindingsSnapshot = {
  readonly query: Query | undefined;
  readonly count: number;
  readonly data: unknown;
};

export function bindingsSnapshot(io: BindingsWrite): BindingsSnapshot {
  const query = io.queryClient.getQueryCache().find({
    queryKey: botConnectorQueryKeys.bindings(io.scope, io.bot),
    exact: true,
  });
  if (query === undefined) return { query, count: 0, data: undefined };
  return { query, count: query.state.dataUpdateCount, data: query.state.data };
}

function bindingsUnchangedSince(
  io: BindingsWrite,
  seen: BindingsSnapshot,
): boolean {
  if (seen.query === undefined) return false;
  const now = bindingsSnapshot(io);
  return (
    now.query === seen.query &&
    now.count === seen.count &&
    now.data === seen.data
  );
}

export function holdBindings(
  io: BindingsWrite,
  seen: BindingsSnapshot,
  change: (
    list: readonly ConnectorBindingDetails[],
  ) => readonly ConnectorBindingDetails[],
): void {
  const key = botConnectorQueryKeys.bindings(io.scope, io.bot);
  const state = io.queryClient.getQueryState(key);
  // A failed refresh can leave the same data and revision. Patching it would
  // clear the error and invalidation, allowing later writes on a stale list.
  if (
    state?.status !== "success" ||
    state.isInvalidated ||
    !bindingsUnchangedSince(io, seen)
  ) {
    io.cacheBehind.current = true;
    return;
  }
  // A read still in flight began after this write was sent, so its answer may
  // predate the write and would replace the row patched here.
  if (state.fetchStatus !== "idle") {
    io.cacheBehind.current = true;
  }
  io.queryClient.setQueryData<BotBindingsList>(key, (current) =>
    current === undefined
      ? current
      : { ...current, bindings: change(current.bindings) },
  );
}

export async function sendPause(
  io: BindingsWrite,
  bindingId: string,
  paused: boolean,
  updatedAt: string,
): Promise<string> {
  const seen = bindingsSnapshot(io);
  const answer = await sendBotConnectorCall(
    io.client,
    {
      op: "bindings.state",
      write: { ...io.bot, bindingId, paused, updatedAt },
    },
    io.origin,
  );
  holdBindings(io, seen, (rows) => withAnswer(rows, answer.binding));
  return answer.binding.updatedAt;
}
