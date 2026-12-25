import { useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Mutation,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { z } from "zod";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  TeamsAppChoices,
  TeamsAppResponse,
  TeamsAppState,
} from "@traycer/protocol/environment/connector-teams-app";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";

/** While Traycer itself is at work. */
const WORKING_POLL_MS = 3_000;
/** While an administrator, a teammate or Teams has the next step. */
const WAITING_POLL_MS = 60_000;

function pollOf(
  app: TeamsAppState | undefined,
  botName: string,
): number | false {
  switch (app?.state) {
    case "creating":
      return WORKING_POLL_MS;
    case "not_connected":
    case "asked":
    case "sign_in":
    case "submitted":
      return WAITING_POLL_MS;
    case "connected":
      if (app.teams.some((team) => team.state === "adding"))
        return WORKING_POLL_MS;
      return app.teams.length === 0 ||
        !app.reached ||
        app.change !== null ||
        app.name !== botName
        ? WAITING_POLL_MS
        : false;
    case undefined:
    case "unavailable":
    case "none":
      return false;
  }
}

const teamsWriteSchema = lazySchema(() =>
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("submit") }),
    z.object({
      op: z.literal("teams"),
      /** The app the person saw; null when the bot had none. */
      installKey: z.string().nullable(),
      add: z.array(z.string()),
      remove: z.array(z.string()),
    }),
    z.object({
      op: z.literal("disconnect"),
      installKey: z.string().nullable(),
    }),
  ]),
);
export type TeamsAppWrite = z.infer<typeof teamsWriteSchema>;

interface PressedTeamsWrite {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly signIn: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

function pressTeamsWrite(
  viewer: BotConnectorViewer,
  queryClient: QueryClient,
  bot: ConnectorBotKey,
): PressedTeamsWrite {
  const { client, signIn } = viewer;
  if (signIn === null || liveSignIn(client, signIn) === null)
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  return { queryClient, client, signIn, bot };
}

/** What the cache keeps of an answer. */
function kept({
  teamsApp,
  environmentId,
  botAddress,
}: TeamsAppResponse): TeamsAppResponse {
  return { teamsApp, environmentId, botAddress };
}

function installKeyOf(app: TeamsAppState | undefined): string | null {
  return app !== undefined && "installKey" in app ? app.installKey : null;
}

/**
 * Sends one write. The app a waiting write is about can be the one the write
 * before it made, so a press that saw none takes it from the last answer.
 */
async function sendTeamsWrite(
  write: TeamsAppWrite,
  pressed: PressedTeamsWrite,
  connectPicture: () => Promise<void>,
): Promise<TeamsAppResponse | null> {
  const { queryClient, client, signIn, bot } = pressed;
  const known = queryClient.getQueryData<TeamsAppResponse>(
    botConnectorQueryKeys.teamsApp({ client, signIn }, bot),
  )?.teamsApp;
  const installKey =
    (write.op === "submit" ? null : write.installKey) ?? installKeyOf(known);
  if (write.op === "disconnect" && installKey === null) return null;
  if (installKey === null) await connectPicture();
  const origin = liveSignIn(client, signIn);
  if (origin === null)
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  switch (write.op) {
    case "submit":
      return kept(
        await sendBotConnectorCall(
          client,
          { op: "teams-app.submit", bot },
          origin,
        ),
      );
    case "teams": {
      const { add, remove } = write;
      return kept(
        await sendBotConnectorCall(
          client,
          {
            op: "teams-app.teams",
            write: { ...bot, installKey, add, remove },
          },
          origin,
        ),
      );
    }
    case "disconnect":
      return installKey === null
        ? null
        : kept(
            await sendBotConnectorCall(
              client,
              { op: "teams-app.disconnect", write: { ...bot, installKey } },
              origin,
            ),
          );
  }
}

/** Keeps a write's answer, or reads everything again when it had none. */
async function runTeamsWrite(
  write: TeamsAppWrite,
  pressed: PressedTeamsWrite,
  connectPicture: () => Promise<void>,
): Promise<void> {
  const { queryClient, client, signIn, bot } = pressed;
  const scope = { client, signIn };
  try {
    const answer = await sendTeamsWrite(write, pressed, connectPicture);
    if (answer === null) return;
    const queryKey = botConnectorQueryKeys.teamsApp(scope, bot);
    // A read sent before this write would put the old state back.
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<TeamsAppResponse>(queryKey, answer);
    void refreshConnectorUsage(queryClient);
    await refreshBotConnectorReads(queryClient, {
      predicate: (query) =>
        isBotConnectorRead(query.queryKey, scope, bot) &&
        query.queryKey[1] !== "teams-app" &&
        query.queryKey[1] !== "teams-app-choices",
    });
  } catch (error: unknown) {
    await refreshBotConnectorReads(
      queryClient,
      botConnectorReadsOf(scope, bot),
    );
    throw error;
  }
}

/** Whether what a write asked for is so, though its answer was lost. */
function landed(write: TeamsAppWrite, app: TeamsAppState): boolean {
  switch (write.op) {
    case "submit":
      return "installKey" in app;
    case "disconnect":
      return !("installKey" in app);
    case "teams": {
      if (app.state !== "connected") return app.state === "creating";
      const inTeams = new Set(
        app.teams.flatMap((team) =>
          team.state === "failed" ? [] : [team.teamId],
        ),
      );
      return (
        write.add.every((teamId) => inTeams.has(teamId)) &&
        !write.remove.some((teamId) => inTeams.has(teamId))
      );
    }
  }
}

function selectTeamsWrite(mutation: Mutation): TeamsAppWrite | null {
  const parsed = teamsWriteSchema.safeParse(mutation.state.variables);
  return parsed.success ? parsed.data : null;
}

interface FailedTeamsWrite {
  readonly write: TeamsAppWrite;
  /** What the row shows since, which ends the failure once it changes. */
  readonly left: TeamsAppResponse;
}

export interface BotTeamsApp {
  /**
   * False once the server is known to have no apps for single bots.
   */
  readonly own: boolean;
  readonly query: UseQueryResult<TeamsAppResponse>;
  /** Writes under way or waiting for the one before them, oldest first. */
  readonly pending: readonly TeamsAppWrite[];
  /** The last write that failed, until the next one or until the app changes. */
  readonly failed: TeamsAppWrite | null;
  readonly forgetFailed: () => void;
  /** Reads the app again after Profile saved a name, picture or description. */
  readonly refresh: () => Promise<void>;
  /** Writes go out one after another. Answers whether this one went through. */
  readonly send: (write: TeamsAppWrite) => Promise<boolean>;
}

/** `GET` and `POST /api/connector-bindings/channels/teams-app`. */
export function useBotTeamsApp(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's name as saved, to poll while Teams still shows an older one. */
  readonly botName: string;
  readonly canEdit: boolean;
  /** Stores the bot's picture, which a new app starts with. Never fails. */
  readonly connectPicture: () => Promise<void>;
}): BotTeamsApp {
  const { bot, botName, canEdit, connectPicture } = args;
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const queryKey = botConnectorQueryKeys.teamsApp(viewer, bot);
  const query = useQuery(
    queryOptions<TeamsAppResponse>({
      queryKey,
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        kept(await sendBotConnectorRead(viewer, { op: "teams-app.get", bot })),
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
      refetchInterval: (read) => pollOf(read.state.data?.teamsApp, botName),
      refetchOnWindowFocus: (read) =>
        pollOf(read.state.data?.teamsApp, botName) === false ? false : "always",
    }),
  );
  // An administrator answers in a browser that can stand beside this window.
  useRefetchOnWindowFocus(async () => {
    if (pollOf(query.data?.teamsApp, botName) !== false)
      await query.refetch({ cancelRefetch: false });
  });
  const mutationKey = botConnectorMutationKeys.writeTeamsApp(viewer, bot);
  const { mutateAsync } = usePressCapturedMutation<
    void,
    Error,
    TeamsAppWrite,
    PressedTeamsWrite
  >(() => pressTeamsWrite(viewer, queryClient, bot), {
    mutationKey,
    scope: { id: mutationKey.join(" ") },
    mutationFn: (write, pressed) =>
      runTeamsWrite(write, pressed, connectPicture),
  });
  const pending = useMutationStateOf(
    { mutationKey, status: "pending" },
    selectTeamsWrite,
  ).filter((write) => write !== null);
  const [failed, setFailed] = useState<FailedTeamsWrite | null>(null);
  return {
    own: query.data?.teamsApp.state !== "unavailable",
    query,
    pending,
    failed: failed !== null && failed.left === query.data ? failed.write : null,
    forgetFailed: () => setFailed(null),
    refresh: async () => {
      const current = queryClient.getQueryData<TeamsAppResponse>(queryKey);
      if (current === undefined || "installKey" in current.teamsApp)
        await refreshBotConnectorReads(queryClient, { queryKey, exact: true });
    },
    send: async (write) => {
      if (!canEdit) return false;
      setFailed(null);
      try {
        await mutateAsync(write);
        return true;
      } catch {
        const left = queryClient.getQueryData<TeamsAppResponse>(queryKey);
        if (left !== undefined && landed(write, left.teamsApp)) return true;
        if (left !== undefined) setFailed({ write, left });
        return false;
      }
    },
  };
}

/** The teams a person can tick, read anew for each opening of the list. */
export function useBotTeamsChoicesQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<TeamsAppChoices> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<TeamsAppChoices>({
      queryKey: botConnectorQueryKeys.teamsAppChoices(viewer, bot),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: async () =>
        (await sendBotConnectorRead(viewer, { op: "teams-app.choices", bot }))
          .choices,
      enabled: viewer.ready && enabled,
      retry: retryBotConnectorRead,
      staleTime: 0,
    }),
  );
}
