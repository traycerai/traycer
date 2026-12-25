import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorInUseItem,
  ConnectorInUseRemove,
} from "@traycer/protocol/environment/connector-in-use";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/**
 * `GET /api/connector-bindings/in-use`: what services keep in this bot, which
 * goes with it when it is archived or deleted. Asked anew each time a window
 * that lists it opens.
 */
export function useBotInUseQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ReadonlyArray<ConnectorInUseItem>> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<ReadonlyArray<ConnectorInUseItem>>({
      queryKey: botConnectorQueryKeys.inUse(viewer, bot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (await sendBotConnectorRead(viewer, { op: "in-use.list", query: bot }))
          .items,
      enabled: viewer.ready && enabled,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
}

/**
 * `POST /api/connector-bindings/in-use/remove`: takes the items a window listed
 * out of the bot, once it is archived. A failed call can be sent again as is.
 */
export function useRemoveBotInUseMutation(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, ConnectorInUseRemove["items"]> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation(
    () => {
      const drawn = viewer.signIn;
      const origin = liveSignIn(viewer.client, drawn);
      if (drawn === null || origin === null) {
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      }
      return { client: viewer.client, drawn, origin, bot };
    },
    {
      mutationKey: botConnectorMutationKeys.removeInUse(viewer, bot),
      mutationFn: async (items: ConnectorInUseRemove["items"], pressed) => {
        try {
          await sendBotConnectorCall(
            pressed.client,
            { op: "in-use.remove", write: { ...pressed.bot, items } },
            pressed.origin,
          );
        } finally {
          void refreshConnectorUsage(queryClient);
          void refreshBotConnectorReads(
            queryClient,
            botConnectorReadsOf(
              { client: pressed.client, signIn: pressed.drawn },
              pressed.bot,
            ),
          );
        }
      },
    },
  );
}
