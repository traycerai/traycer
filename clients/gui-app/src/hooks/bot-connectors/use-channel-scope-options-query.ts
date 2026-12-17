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
  BotConnectorSettingsError,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Enough pages for any server a person can pick from in one list. */
const MAX_CHANNEL_PAGES = 10;

type ChannelOption = ConnectorBindingOptionsResponse["options"][number];

/**
 * The channels a Connect may name, under the team they belong to: a Teams
 * team, or null on Discord, whose install is one server.
 */
export interface ChannelScopeGroup {
  readonly team: ChannelOption | null;
  readonly channels: ReadonlyArray<ChannelOption>;
  readonly failed: boolean;
  readonly selectedScopeKey: string | null;
}

function channelScopeOptionsQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  scope: ChannelScopeOptionsScope,
) {
  const { userId } = viewer;
  const { provider, installKey } = scope;
  return queryOptions<ReadonlyArray<ChannelScopeGroup>>({
    queryKey: botConnectorQueryKeys.options(viewer, bot, {
      provider,
      installKey,
      scopeKind: "channel",
    }),
    meta: signInReadMeta(userId, null),
    queryFn: async () => {
      const base: ConnectorBindingOptionsQuery = {
        ...bot,
        provider,
        installKey,
        scopeKind: "channel",
      };
      if (provider === "discord") {
        return [
          {
            team: null,
            ...(await readPages(viewer, base)),
            failed: false,
          },
        ];
      }
      // Teams answers its teams first; a team's key, sent as the cursor,
      // answers that team's channels.
      const teams = await readPage(viewer, base, null);
      return Promise.all(
        teams.options.map(async (team) => {
          try {
            const page = await readPage(viewer, base, team.key);
            return {
              team,
              channels: page.options,
              selectedScopeKey: page.selectedScopeKey ?? null,
              failed: false,
            };
          } catch (error: unknown) {
            if (
              !(error instanceof BotConnectorSettingsError) ||
              error.failure.kind === "unauthorized"
            )
              throw error;
            return { team, channels: [], selectedScopeKey: null, failed: true };
          }
        }),
      );
    },
    enabled: scope.open && viewer.ready,
    retry: retryBotConnectorRead,
  });
}

interface ChannelScopeOptionsScope {
  readonly provider: "discord" | "teams";
  readonly installKey: string;
  /** The picker or its saved destination is visible. */
  readonly open: boolean;
}

/** `GET /api/connector-bindings/options` for a Discord or Teams Connect. */
export function useChannelScopeOptionsQuery(
  bot: ConnectorBotKey,
  scope: ChannelScopeOptionsScope,
): UseQueryResult<ReadonlyArray<ChannelScopeGroup>> {
  return useQuery(
    channelScopeOptionsQueryOptions(useBotConnectorViewer(), bot, scope),
  );
}

async function readPage(
  viewer: BotConnectorViewer,
  base: ConnectorBindingOptionsQuery,
  cursor: string | null,
): Promise<ConnectorBindingOptionsResponse> {
  const query: ConnectorBindingOptionsQuery =
    cursor === null ? base : { ...base, cursor };
  // Each page is asked only while the session the key names is current.
  return (await sendBotConnectorRead(viewer, { op: "options.list", query }))
    .page;
}

/** Every page of a flat list, in turn. */
async function readPages(
  viewer: BotConnectorViewer,
  base: ConnectorBindingOptionsQuery,
): Promise<Pick<ChannelScopeGroup, "channels" | "selectedScopeKey">> {
  let selectedScopeKey: string | null = null;
  const options: ChannelOption[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
    const answer = await readPage(viewer, base, cursor);
    for (const option of answer.options) {
      if (answer.selectedScopeKey === option.key) selectedScopeKey = option.key;
      if (seen.has(option.key)) continue;
      seen.add(option.key);
      options.push(option);
    }
    cursor = answer.nextCursor;
    if (cursor === null) break;
  }
  return { channels: options, selectedScopeKey };
}
