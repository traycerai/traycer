import { useState } from "react";
import {
  MutationObserver as QueryMutationObserver,
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isJiraTriggerKind,
  JIRA_APP_COPY,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { JiraAppsLeft } from "@/components/task-bots/bot-channels/jira-app-channel";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  jiraAppsPages,
  useJiraAppBotsQuery,
  type JiraAppBot,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { useJiraTriggerProjects } from "@/hooks/bot-connectors/use-jira-app-triggers";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  botBindingsQueryOptions,
  UNKEYED_BOT,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";
import type { ServiceBulkRemoval, UseServiceBulkRemoval } from "./types";

const NOT_REMOVED = "Couldn't remove it. Try again.";
const TRIGGERS_UNREAD = "Couldn't load Triggers.";

type LeavingBot = Omit<JiraAppBot, "jiraApp"> & {
  readonly jiraApp: Extract<JiraAppState, { readonly state: "connected" }>;
};

/** In Jira under its own name, and this person may take it out. */
function canLeave(bot: JiraAppBot): bot is LeavingBot {
  return bot.canEdit && bot.jiraApp.state === "connected";
}

function botKeyOf(bot: ConnectorBotKey): ConnectorBotKey {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/** How many running triggers the bot has through its own app in Jira. */
function runningTriggers(
  bot: LeavingBot,
  list: BotBindingsList | undefined,
): number {
  return (list?.bindings ?? []).filter(
    ({ provider, installKey, paused, triggers }) =>
      provider === "jira" &&
      installKey === bot.jiraApp.installKey &&
      !paused &&
      triggers.some(({ kind }) => isJiraTriggerKind(kind)),
  ).length;
}

/** The reads that a bot's own settings refresh after its removal from Jira. */
async function refreshAfterRemoval(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): Promise<void> {
  void queryClient.invalidateQueries({
    queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
  });
  if (viewer.userId !== null)
    void queryClient.invalidateQueries(
      connectorServicesViewerFilter(viewer.userId),
    );
  await refreshBotConnectorReads(queryClient, {
    predicate: ({ queryKey }) =>
      isBotConnectorRead(queryKey, viewer, bot) && queryKey[1] !== "jira-app",
  });
}

/**
 * The removal from a bot's own settings, for one that isn't open there. It
 * goes under the same mutation key, so an open editor sees it on its way and
 * neither starts a second write.
 */
async function removeFromJira(input: {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly environmentId: string;
  readonly bot: ConnectorBotKey;
  /** The installation that the question showed; none for a bot it didn't name. */
  readonly installKey: string | undefined;
}): Promise<void> {
  const { queryClient, viewer, environmentId, bot, installKey } = input;
  const origin = liveSignIn(viewer.client, viewer.signIn);
  const mutationKey = botConnectorMutationKeys.writeJiraApp(viewer, bot);
  if (
    origin === null ||
    installKey === undefined ||
    queryClient.isMutating({ mutationKey }) > 0
  )
    throw new Error(NOT_REMOVED);
  const queryKey = botConnectorQueryKeys.jiraApp(viewer, bot);
  const observer = new QueryMutationObserver(queryClient, {
    mutationKey,
    mutationFn: async (write: {
      readonly op: "disconnect";
      readonly installKey: string;
    }) => {
      // The bot can have moved with its app to another environment, or been
      // added again: nobody was asked about either.
      const { bots } = await sendBotConnectorCall(
        viewer.client,
        { op: "jira-apps.list", environmentId },
        origin,
      );
      const app = bots.find((one) => usageBotKey(one) === usageBotKey(bot));
      if (
        app === undefined ||
        !canLeave(app) ||
        app.jiraApp.installKey !== write.installKey
      )
        throw new Error(NOT_REMOVED);
      const { jiraApp } = await sendBotConnectorCall(
        viewer.client,
        {
          op: "jira-app.disconnect",
          write: { ...botKeyOf(bot), installKey: write.installKey },
        },
        origin,
      );
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<JiraAppState>(queryKey, jiraApp);
      void refreshAfterRemoval(queryClient, viewer, bot);
      return jiraApp;
    },
  });
  try {
    const left = await observer.mutate({ op: "disconnect", installKey });
    // The server too keeps an installation that isn't the one shown.
    if ("installKey" in left) throw new Error(NOT_REMOVED);
  } catch {
    // A request can fail here and still have landed: the reads decide.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey, exact: true }),
      queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      }),
    ]);
    throw new Error(NOT_REMOVED);
  }
}

type Impact =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "ready"; readonly text: string };

/**
 * What the bots' leaving costs, as one bot's settings and Disconnect say it.
 * `fresh` waits for a read on its way, also where an older answer is there.
 */
function useLeavingImpact(
  leaving: readonly LeavingBot[],
  fresh: boolean,
): Impact {
  const viewer = useBotConnectorViewer();
  const lists = useQueries({
    queries: leaving.map((bot) =>
      botBindingsQueryOptions(viewer, botKeyOf(bot), true),
    ),
  });
  // Only one bot's triggers are told by their projects. Several are counted.
  const [first] = leaving;
  const only = leaving.length === 1 ? first : null;
  const { own, projects } = useJiraTriggerProjects(
    only === null ? UNKEYED_BOT : botKeyOf(only),
    only?.jiraApp.installKey ?? null,
    only === null ? undefined : lists[0].data,
  );
  if (
    lists.some(
      ({ isPending, isFetching }) => isPending || (fresh && isFetching),
    ) ||
    (fresh && projects.refreshing) ||
    projects.status === "loading"
  )
    return { kind: "reading" };
  if (
    lists.some(({ isError }) => isError) ||
    projects.status === "unavailable" ||
    projects.status === "not_connected"
  )
    return {
      kind: "failed",
      retry: () => {
        for (const list of lists) if (list.isError) void list.refetch();
        if (projects.status !== "closed" && projects.status !== "ready")
          projects.refresh();
      },
    };
  if (only !== null)
    return {
      kind: "ready",
      text: JIRA_APP_COPY.removing(
        only.jiraApp.name,
        own
          .filter(({ binding }) => !binding.paused)
          .map(({ binding: { scopeKey }, kinds }) => ({
            kinds,
            place:
              scopeKey === ALL_SCOPE
                ? JIRA_APP_COPY.allProjects
                : (projects.options.find(({ key }) => key === scopeKey)
                    ?.label ?? null),
          })),
      ),
    };
  return {
    kind: "ready",
    text: JIRA_APP_COPY.leaving(
      leaving.map(({ jiraApp }) => jiraApp.name),
      leaving.length,
      leaving.reduce(
        (total, bot, index) => total + runningTriggers(bot, lists[index].data),
        0,
      ),
    ),
  };
}

const UNREAD = { body: null, failed: null };

function questionOf(
  apps: UseQueryResult<readonly JiraAppBot[]>,
  leaving: readonly LeavingBot[],
  impact: Impact,
): Pick<ServiceBulkRemoval, "body" | "failed"> {
  if (apps.isError)
    return {
      body: null,
      failed: {
        message: JIRA_APP_COPY.botsFailed,
        retry: () => void apps.refetch(),
      },
    };
  if (impact.kind === "failed")
    return {
      body: null,
      failed: { message: TRIGGERS_UNREAD, retry: impact.retry },
    };
  if (impact.kind === "reading") return UNREAD;
  return {
    body:
      leaving.length === 0 ? (
        ""
      ) : (
        <JiraAppsLeft text={impact.text} pages={jiraAppsPages(leaving)} />
      ),
    failed: null,
  };
}

/**
 * Takes several bots out of Jira. Only one there under its own name can leave
 * alone: the others work through the connection that they share.
 */
export const useJiraBulkRemoval: UseServiceBulkRemoval = ({
  usedBy: { environmentId },
  bots,
  open,
}) => {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const apps = useJiraAppBotsQuery(open ? environmentId : null);
  const asked = new Set(bots.map(usageBotKey));
  const leaving = open
    ? (apps.data ?? [])
        .filter(canLeave)
        .filter((bot) => asked.has(usageBotKey(bot)))
    : [];
  // The question opens on fresh answers. Once it is on screen, reading them
  // again, as each removal does, leaves its text there.
  const [shown, setShown] = useState<ReadonlyMap<string, string> | null>(null);
  const impact = useLeavingImpact(leaving, shown === null);
  const read = open && !apps.isPending && (shown !== null || !apps.isFetching);
  const question = read ? questionOf(apps, leaving, impact) : UNREAD;
  if (shown !== null && !open) setShown(null);
  if (shown === null && question.body !== null)
    setShown(
      new Map(leaving.map((bot) => [usageBotKey(bot), bot.jiraApp.installKey])),
    );
  return {
    ...question,
    remove: (bot) =>
      removeFromJira({
        queryClient,
        viewer,
        environmentId,
        bot,
        installKey: shown?.get(usageBotKey(bot)),
      }),
  };
};
