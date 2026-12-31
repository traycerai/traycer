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
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { jiraAppWaits } from "@/hooks/bot-connectors/use-bot-jira-app";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

/** Traycer looks at a waiting bot by itself, so the list tells once it is in. */
const JIRA_BOTS_WATCH_MS = 15_000;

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

function countInJira(bots: readonly JiraAppBot[]): number {
  return bots.filter(({ jiraApp }) => jiraApp.state === "connected").length;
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
  const before = client.getQueryData<readonly JiraAppBot[]>(
    botConnectorQueryKeys.jiraAppBots(viewer, environmentId),
  );
  // The services count the bots in Jira.
  if (
    viewer.userId !== null &&
    before !== undefined &&
    countInJira(bots) > countInJira(before)
  ) {
    void refreshConnectorUsage(client);
    void client.invalidateQueries(connectorServicesViewerFilter(viewer.userId));
  }
  return bots;
}

function jiraAppBotsQueryOptions(
  viewer: BotConnectorViewer,
  environmentId: string | null,
) {
  return queryOptions<readonly JiraAppBot[]>({
    queryKey: botConnectorQueryKeys.jiraAppBots(viewer, environmentId),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ client }) =>
      environmentId === null
        ? []
        : readJiraAppBots(client, viewer, environmentId),
    enabled: viewer.ready && environmentId !== null,
    retry: retryBotConnectorRead,
    staleTime: 0,
  });
}

/**
 * `GET /api/connector-bindings/jira-apps`: an environment's bots, and where
 * each stands in Jira. Null reads nothing.
 */
export function useJiraAppBotsQuery(
  environmentId: string | null,
): UseQueryResult<readonly JiraAppBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery(jiraAppBotsQueryOptions(viewer, environmentId));
}

/**
 * The same, read again and again while one of the bots waits, or is in Jira: the
 * list is watched only while the services count none there.
 */
export function useJiraAppBotsWatch(
  environmentId: string | null,
  watching: boolean,
): UseQueryResult<readonly JiraAppBot[]> {
  const viewer = useBotConnectorViewer();
  const moves = (bots: readonly JiraAppBot[] | undefined): boolean =>
    watching &&
    bots?.some(
      ({ jiraApp }) => jiraApp.state === "connected" || jiraAppWaits(jiraApp),
    ) === true;
  return useQuery({
    ...jiraAppBotsQueryOptions(viewer, environmentId),
    refetchInterval: ({ state }) =>
      moves(state.data) ? JIRA_BOTS_WATCH_MS : false,
    refetchOnWindowFocus: ({ state }) => (moves(state.data) ? "always" : false),
  });
}

/** The same, read again and again only while one of the bots waits. */
export function useWaitingJiraAppBots(
  environmentId: string | null,
): UseQueryResult<readonly JiraAppBot[]> {
  const viewer = useBotConnectorViewer();
  return useQuery({
    ...jiraAppBotsQueryOptions(viewer, environmentId),
    refetchInterval: ({ state }) =>
      state.data?.some(({ jiraApp }) => jiraAppWaits(jiraApp)) === true
        ? JIRA_BOTS_WATCH_MS
        : false,
  });
}

/** Whether this computer's environment has bots in more than one Jira. */
export function useSeveralJiras(hostId: string, enabled: boolean): boolean {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, enabled);
  const { data } = useJiraAppBotsQuery(enabled ? environmentId : null);
  return data !== undefined && jiraAppsPages(data).length > 1;
}
