import { useLayoutEffect, useRef } from "react";
import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  useBotConnectorViewer,
} from "./bot-connector-settings-read";
import { botBindingsQueryOptions } from "@/hooks/bot-triggers/use-bot-connector-bindings";

/**
 * The bot's Slack channel bindings, read while Slack is connected. The query
 * holds the bot's whole binding list under the key Triggers shares, so a
 * write on either section refreshes both; this view selects the Slack rows.
 * The channels read can switch workspaces before the shared binding list
 * refreshes. Do not offer the old workspace's rows under the new install.
 */
export function useSlackChannelBindingsQuery(
  bot: ConnectorBotKey,
  installKey: string | null,
): UseQueryResult<ReadonlyArray<ConnectorBindingDetails>> {
  const client = useQueryClient();
  const options = botBindingsQueryOptions(
    useBotConnectorViewer(),
    bot,
    installKey !== null,
  );
  const { queryKey } = options;
  const previous = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (installKey === null) return;
    const last = previous.current;
    previous.current = installKey;
    // An empty list has no install key to compare. Cancel any read started
    // under the old workspace before requesting the new workspace's rules.
    if (last !== null && last !== installKey)
      void refreshBotConnectorReads(client, { queryKey, exact: true });
  }, [client, installKey, queryKey]);
  return useQuery({
    ...options,
    select: ({ bindings }) => {
      if (installKey === null) return [];
      const rows = bindings.filter((binding) => binding.provider === "slack");
      if (rows.some((binding) => binding.installKey !== installKey))
        throw new BotConnectorSettingsError({ kind: "unavailable" });
      return rows;
    },
  });
}
