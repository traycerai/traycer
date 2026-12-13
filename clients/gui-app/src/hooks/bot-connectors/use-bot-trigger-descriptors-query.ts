import { createContext, useContext } from "react";
import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/**
 * Whether traycer-server serves the trigger descriptors route. False until
 * the route and the install carrier it reads are deployed to production:
 * nothing is read. The client change that follows that deploy sets it
 * true, and a later one removes it and the context with it. It is never a
 * setting.
 */
const DESCRIPTORS_ROUTE_SERVED = false;

/** The descriptors route switch; tests turn it on beneath a provider. */
export const BotTriggerDescriptorsRouteContext = createContext(
  DESCRIPTORS_ROUTE_SERVED,
);

function botTriggerDescriptorsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  enabled: boolean,
) {
  const { userId } = viewer;
  return queryOptions<ConnectorTriggerDescriptors>({
    queryKey: botConnectorQueryKeys.descriptors(viewer, bot),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "descriptors.list", bot }))
        .descriptors,
    enabled: enabled && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * `GET /api/connector-bindings/descriptors`: each provider the deployment
 * serves, with its binding definition and the installs a new binding of
 * this bot may use, for the environment the server resolves from the bot.
 * A provider the answer leaves out is not offered; one listed with no
 * installs is offered with none connected. An install set the server
 * cannot prove fails the read; it is never answered as empty. Nothing is
 * read while the route is not served, and the query stays pending.
 */
export function useBotTriggerDescriptorsQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<ConnectorTriggerDescriptors> {
  const served = useContext(BotTriggerDescriptorsRouteContext);
  return useQuery(
    botTriggerDescriptorsQueryOptions(
      useBotConnectorViewer(),
      bot,
      served && enabled,
    ),
  );
}
