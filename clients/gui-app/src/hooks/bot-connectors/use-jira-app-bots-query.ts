import {
  queryOptions,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  JIRA_APP_COPY,
  type JiraAppBotsResponse,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import { jiraSiteName } from "@traycer/protocol/environment/connector-list";
import {
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type JiraAppBot = JiraAppBotsResponse["bots"][number];

/** Atlassian's page with a site's installed apps, by what its link says. */
export interface JiraAppsPage {
  readonly label: string;
  readonly url: string;
}

/** Those pages for every site these bots are in, named where there are several. */
export function jiraAppsPages(
  bots: readonly JiraAppBot[],
): readonly JiraAppsPage[] {
  const pages = new Map(
    bots.flatMap(({ jiraApp }) =>
      jiraApp.state === "connected"
        ? [[jiraApp.siteUrl, jiraApp.manageUrl] as const]
        : [],
    ),
  );
  return [...pages].map(([siteUrl, url]) => ({
    label:
      pages.size === 1
        ? JIRA_APP_COPY.openApps
        : `${JIRA_APP_COPY.openApps} · ${jiraSiteName(siteUrl)}`,
    url,
  }));
}

async function readJiraAppBots(
  client: QueryClient,
  viewer: BotConnectorViewer,
  environmentId: string,
): Promise<readonly JiraAppBot[]> {
  const asked = Date.now();
  const { bots } = await sendBotConnectorRead(viewer, {
    op: "jira-apps.list",
    environmentId,
  });
  // Spares each bot a read of its own, unless that one is newer.
  for (const bot of bots) {
    const queryKey = botConnectorQueryKeys.jiraApp(viewer, bot);
    if ((client.getQueryState(queryKey)?.dataUpdatedAt ?? 0) < asked)
      client.setQueryData<JiraAppState>(queryKey, bot.jiraApp);
  }
  return bots;
}

/**
 * `GET /api/connector-bindings/jira-apps`: an environment's bots, and where
 * each stands in Jira. Null reads nothing.
 */
export function useJiraAppBotsQuery(
  environmentId: string | null,
): UseQueryResult<readonly JiraAppBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<readonly JiraAppBot[]>({
      queryKey: botConnectorQueryKeys.jiraAppBots(viewer, environmentId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async ({ client }) =>
        environmentId === null
          ? []
          : readJiraAppBots(client, viewer, environmentId),
      enabled: viewer.ready && environmentId !== null,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
}

/** Whether this computer's environment has bots in more than one Jira. */
export function useSeveralJiras(hostId: string, enabled: boolean): boolean {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, enabled);
  const { data } = useJiraAppBotsQuery(enabled ? environmentId : null);
  return data !== undefined && jiraAppsPages(data).length > 1;
}
