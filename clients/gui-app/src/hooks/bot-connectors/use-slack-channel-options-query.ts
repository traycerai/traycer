import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBindingOptionsQuery,
  ConnectorBindingOptionsResponse,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  retryBotConnectorRead,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { BotConnectorSettingsClient } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Enough pages for any workspace a person can pick from in one list. */
const MAX_CHANNEL_PAGES = 10;

export type SlackChannelOptions = ConnectorBindingOptionsResponse["options"];

function slackChannelOptionsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  installKey: string | null,
) {
  const { client, userId } = viewer;
  return queryOptions<SlackChannelOptions>({
    queryKey: botConnectorQueryKeys.options(client, userId, bot, {
      provider: "slack",
      installKey: installKey ?? "",
      scopeKind: "channel",
    }),
    meta: signInReadMeta(userId, null),
    queryFn: () => readAllChannelPages(client, bot, installKey ?? ""),
    enabled: installKey !== null && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

/**
 * The Slack channels the bot's install can see, every page read in turn, so
 * the picker and the bound rows' names come from one answer.
 */
export function useSlackChannelOptionsQuery(
  bot: ConnectorBotKey,
  installKey: string | null,
): UseQueryResult<SlackChannelOptions> {
  return useQuery(
    slackChannelOptionsQueryOptions(useBotConnectorViewer(), bot, installKey),
  );
}

async function readAllChannelPages(
  client: BotConnectorSettingsClient,
  bot: ConnectorBotKey,
  installKey: string,
): Promise<SlackChannelOptions> {
  const options: SlackChannelOptions = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
    const query: ConnectorBindingOptionsQuery = {
      ...bot,
      provider: "slack",
      installKey,
      scopeKind: "channel",
    };
    if (cursor !== null) query.cursor = cursor;
    const answer = await sendBotConnectorCall(
      client,
      { op: "options.list", query },
      null,
    );
    for (const option of answer.page.options) {
      if (seen.has(option.key)) continue;
      seen.add(option.key);
      options.push(option);
    }
    cursor = answer.page.nextCursor;
    if (cursor === null) break;
  }
  return options;
}
