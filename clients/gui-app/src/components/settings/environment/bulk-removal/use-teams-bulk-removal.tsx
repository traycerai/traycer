import { useState } from "react";
import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type {
  TeamsAppResponse,
  TeamsAppState,
  TeamsConnection,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  allTeamsAdding,
  teamNames,
} from "@/components/task-bots/bot-channels/teams-row";
import { TEAMS_ROW_COPY as COPY } from "@/components/task-bots/bot-channels/teams-row-copy";
import { teamsAppStays } from "@/components/task-bots/bot-channels/use-teams-row";
import {
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  landed,
  pressTeamsWrite,
  runTeamsWrite,
  teamsAppQueryOptions,
  type TeamsAppWrite,
} from "@/hooks/bot-connectors/use-bot-teams-app";
import { useTeamsConnectionQuery } from "@/hooks/environment/use-teams-connection";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import { endTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import { setFailedTeamsWrite } from "@/stores/task-bots/teams-failed-writes-store";
import { botCount } from "../connector-list-model";
import type { UseServiceBulkRemoval } from "./types";

function botKey({ taskId, botOwnerKey, botChatId }: ConnectorUsageBot) {
  return { taskId, botOwnerKey, botChatId };
}

interface Selection {
  readonly bot: ConnectorUsageBot;
  readonly app: TeamsAppState;
}

function groupTeams(group: readonly Selection[]): string {
  const teams = new Map<string, string>();
  for (const { app } of group) {
    if (app.state !== "connected") continue;
    for (const team of app.teams) {
      if (team.state !== "failed") teams.set(team.teamId, team.name);
    }
  }
  return teamNames([...teams.values()]);
}

function line(
  group: readonly Selection[],
  stays: boolean,
  named: boolean,
): string {
  const names = groupTeams(group);
  const titles = group.slice(0, 3).map(({ bot }) => bot.title);
  if (group.length > titles.length)
    titles.push(botCount(group.length - titles.length, true));
  const who = named ? teamNames(titles) : "They";
  if (group.length === 1) {
    if (!names) {
      if (!stays) return "";
      return named
        ? `${who}'s app stays in Teams until an admin deletes it.`
        : COPY.removeAppStays;
    }
    const text = stays ? COPY.removeStops(names) : COPY.removeAll(names);
    return named ? text.replace(/^It /, () => who + " ") : text;
  }
  if (!names) {
    if (!stays) return "";
    return named
      ? `${who}'s apps stay in Teams until an admin deletes them.`
      : "Their apps stay in Teams until an admin deletes them.";
  }
  return stays
    ? `${who} stop answering in ${names}. Their apps stay there until an admin deletes them.`
    : `${who} leave ${names}. Added again, they start with no teams.`;
}

function removalBody(
  selected: readonly Selection[],
  connection: TeamsConnection | undefined,
  named: boolean,
) {
  const { stay = [], leave = [] } = Object.groupBy(selected, ({ app }) =>
    teamsAppStays(app, connection) ? "stay" : "leave",
  );
  if (!stay.length) return line(leave, false, named);
  if (!leave.length) return line(stay, true, named);
  const first = line(leave, false, true);
  return (
    <>
      {first ? <p>{first}</p> : null}
      <p>{line(stay, true, true)}</p>
    </>
  );
}

function cancelsSetup(app: TeamsAppState): boolean {
  switch (app.state) {
    case "creating":
      return true;
    case "submitted":
      return app.request !== null && app.answer === "waiting";
    case "connected":
      return (
        allTeamsAdding(app) ||
        (app.teams.length === 0 && app.access === "full" && !app.removedInTeams)
      );
    default:
      return false;
  }
}

async function disconnect(
  viewer: BotConnectorViewer,
  client: QueryClient,
  environmentId: string,
  { bot, app }: Selection,
) {
  if (bot.canEdit === false || !("installKey" in app))
    throw new Error(COPY.changeFailed);
  const key = botKey(bot);
  const queryKey = botConnectorQueryKeys.teamsApp(viewer, key);
  const current = () => {
    const read = client.getQueryData<TeamsAppResponse>(queryKey);
    if (read?.environmentId !== environmentId)
      throw new Error(COPY.changeFailed);
    return read.teamsApp;
  };
  const latest = current();
  if (!("installKey" in latest)) return;
  if (latest.installKey !== app.installKey) throw new Error(COPY.changeFailed);
  const write: TeamsAppWrite = {
    op: "disconnect",
    installKey: app.installKey,
    cancelSetup: cancelsSetup(app),
  };
  const mutationKey = botConnectorMutationKeys.writeTeamsApp(viewer, key);
  const scope = mutationKey.join(" ");
  endTeamsAdding(environmentId, key);
  setFailedTeamsWrite(scope, null);
  try {
    const pressed = pressTeamsWrite(viewer, client, key);
    await client
      .getMutationCache()
      .build<void, Error, TeamsAppWrite, unknown>(client, {
        mutationKey,
        scope: { id: scope },
        mutationFn: (wanted) => {
          const now = current();
          if (!("installKey" in now)) return Promise.resolve();
          if (now.installKey !== app.installKey)
            throw new Error(COPY.changeFailed);
          return runTeamsWrite(wanted, pressed, () => Promise.resolve());
        },
        onError: () => {
          const left = client.getQueryData<TeamsAppResponse>(queryKey);
          if (left && !landed(write, left.teamsApp))
            setFailedTeamsWrite(scope, { write, left });
        },
      })
      .execute(write);
    // The server answers with the current app if it changed during the write.
    const after = current();
    if ("installKey" in after && after.installKey !== app.installKey)
      throw new Error(COPY.changeFailed);
  } catch {
    const left = client.getQueryData<TeamsAppResponse>(queryKey);
    if (left?.environmentId !== environmentId || !landed(write, left.teamsApp))
      throw new Error(COPY.changeFailed);
  }
}

function readFailure(
  reads: readonly UseQueryResult[],
  connection: UseQueryResult | null,
) {
  const failed = reads.filter((read) => read.isError && !read.isFetching);
  if (connection?.isError && !connection.isFetching) failed.push(connection);
  if (failed.length === 0) return null;
  return {
    message: COPY.loadFailed,
    retry: () => {
      for (const read of failed) void read.refetch();
    },
  };
}

interface Question {
  readonly selected: readonly Selection[];
  readonly connection: TeamsConnection | undefined;
}

/** A poll or a failed write's reread must not change or block the other removals. */
function useShownApps(open: boolean, ready: Question | null) {
  const [shown, setShown] = useState<Question | null>(null);
  if (!open && shown !== null) setShown(null);
  if (open && ready && shown === null) setShown(ready);
  return open ? shown : null;
}

export const useTeamsBulkRemoval: UseServiceBulkRemoval = ({
  bots,
  usedBy,
  open,
}) => {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const reads = useQueries({
    queries: open
      ? bots.map((bot) => teamsAppQueryOptions(viewer, botKey(bot)))
      : [],
  });
  const selected = reads.flatMap(({ data }, i) =>
    data?.environmentId === usedBy.environmentId &&
    "installKey" in data.teamsApp
      ? [{ bot: bots[i], app: data.teamsApp }]
      : [],
  );
  const held = selected.length > 0;
  const connection = useTeamsConnectionQuery(
    held ? usedBy.environmentId : null,
  );
  const waiting =
    !open ||
    reads.some((read) => !read.data || read.isFetching) ||
    (held && (!connection.data || connection.isFetching));
  const failure = readFailure(reads, held ? connection : null);
  const shown = useShownApps(
    open,
    waiting || failure ? null : { selected, connection: connection.data },
  );
  return {
    body:
      shown === null
        ? null
        : removalBody(
            shown.selected,
            shown.connection,
            shown.selected.length !== bots.length,
          ),
    failed: shown ? null : failure,
    remove: async (bot) => {
      const entry = shown?.selected.find(
        (item) => usageBotKey(item.bot) === usageBotKey(bot),
      );
      if (!entry || bot.canEdit === false) throw new Error(COPY.changeFailed);
      await disconnect(viewer, client, usedBy.environmentId, entry);
    },
  };
};
