import { useState } from "react";
import type { BotConnectorSettingsAnswer } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Keys the read a bot without an owner never sends. */
export const UNKEYED_BOT: ConnectorBotKey = {
  taskId: "unkeyed",
  botOwnerKey: "unkeyed",
  botChatId: "unkeyed",
};

export type BotBindingsList = Extract<
  BotConnectorSettingsAnswer,
  { op: "bindings.list" }
>;

export function botBindingsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  return queryOptions<BotBindingsList>({
    queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: () => sendBotConnectorRead(viewer, { op: "bindings.list", bot }),
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * The bot's whole binding list, under the key Channels shares. A view filters
 * with its own `select`; this one keeps every row.
 */
export function useBotConnectorBindings(
  bot: ConnectorBotKey | null,
): UseQueryResult<BotBindingsList> {
  const keyed = bot ?? UNKEYED_BOT;
  return useQuery(
    botBindingsQueryOptions(
      useBotConnectorViewer(),
      keyed,
      bot !== null && isBotKey(bot),
    ),
  );
}

/**
 * Reads the bot's list once for a trigger or version it lacks. Only a
 * successful read confirms that a missing trigger is gone.
 */
export function useBindingsReadFor(
  bot: ConnectorBotKey,
  { isFetching, refetch }: UseQueryResult<BotBindingsList>,
  originRef: string | null,
): boolean {
  const viewer = useBotConnectorViewer();
  const read = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.bindingsReadFor(viewer, bot, originRef),
      meta: signInReadMeta(viewer.userId, null),
      // Settles after a failed read too, or it would ask again without end.
      queryFn: async () => {
        const result = await refetch({ cancelRefetch: false });
        return result.isSuccess;
      },
      // A read under way can have begun before the bot set the trigger.
      enabled: originRef !== null && !isFetching,
      staleTime: Number.POSITIVE_INFINITY,
    }),
  );
  return read.data === true;
}

/**
 * Reads the bot's list again for a line in the chat about a trigger the bot
 * set or gave to another chat. A list that nobody had asked for before the
 * line was drawn is left alone, since its first read comes after the change.
 */
export function useBindingsReadAfterLine(
  bot: ConnectorBotKey | null,
  lineId: string,
): void {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const keyed = bot ?? UNKEYED_BOT;
  const [askedBefore] = useState(() => {
    const state = queryClient.getQueryState(
      botConnectorQueryKeys.bindings(viewer, keyed),
    );
    return state?.data !== undefined || state?.fetchStatus === "fetching";
  });
  useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.bindingsReadFor(viewer, keyed, lineId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () => {
        const list = {
          queryKey: botConnectorQueryKeys.bindings(viewer, keyed),
          exact: true,
        };
        // A save can be waiting for a read under way, so that one goes on. It
        // can have begun before the change, so the list is read after it too.
        await queryClient
          .getQueryCache()
          .find(list)
          ?.promise?.catch(() => undefined);
        await queryClient.invalidateQueries(list, { cancelRefetch: false });
        return true;
      },
      enabled: askedBefore && bot !== null && isBotKey(bot) && viewer.ready,
      staleTime: Number.POSITIVE_INFINITY,
    }),
  );
}
