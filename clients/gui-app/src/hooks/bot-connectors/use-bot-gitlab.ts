import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  GitlabBotResponse,
  GitlabBotScopes,
} from "@traycer/protocol/environment/gitlab-bots";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import type { ConnectorForBot } from "@/components/chat/segments/connector-proposal-connect";
import {
  liveSignIn,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  useReadOnFocus,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { sendRecordedPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import { triggerServiceUnread } from "@/hooks/bot-triggers/bindings-cache";
import {
  UNKEYED_BOT,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

const GITLAB_ADDING_POLL_MS = 2_000;

/** The server is still putting the bot on GitLab. */
export function isGitlabAdding(bot: GitlabBotResponse["bot"]): boolean {
  return bot?.state === "adding" || bot?.state === "waiting-for-projects";
}

/**
 * `GET /api/connector-bindings/gitlab`: this bot on GitLab. An older server
 * answers `not_found`.
 */
export function botGitlabRead(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  return queryOptions<GitlabBotResponse>({
    queryKey: botConnectorQueryKeys.gitlab(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "gitlab.get", bot })).gitlab,
    retry: retryBotConnectorRead,
  });
}

/** GitLab is connected again in Connectors, or on the website. */
function awaitsReconnect(answer: GitlabBotResponse | undefined): boolean {
  return answer?.connection?.state === "ended";
}

export function useBotGitlabQuery(
  bot: ConnectorBotKey,
  enabled: boolean,
): UseQueryResult<GitlabBotResponse> {
  const viewer = useBotConnectorViewer();
  const query = useQuery({
    ...botGitlabRead(viewer, bot),
    enabled: enabled && viewer.ready,
    refetchOnWindowFocus: ({ state }) =>
      awaitsReconnect(state.data) ? "always" : false,
    refetchInterval: ({ state }) =>
      isGitlabAdding(state.data?.bot ?? null) ? GITLAB_ADDING_POLL_MS : false,
  });
  useReadOnFocus(query, enabled && viewer.ready && awaitsReconnect(query.data));
  return query;
}

/** Whether GitLab's last answer has the bot on it. */
function isKnownOnGitlab(
  client: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): boolean {
  const known = client.getQueryData<GitlabBotResponse>(
    botConnectorQueryKeys.gitlab(viewer, bot),
  );
  return known !== undefined && known.bot !== null;
}

export type GitlabWrite =
  /** A follow-up to Connect is bound to the install that was approved. */
  | { readonly op: "add"; readonly approvedInstallKey?: string }
  | { readonly op: "rename"; readonly base: string; readonly version: string }
  | { readonly op: "mentions"; readonly scopes: GitlabBotScopes }
  | {
      readonly op: "pause";
      readonly bindingId: string;
      readonly updatedAt: string;
      readonly paused: boolean;
    }
  | { readonly op: "remove" };

interface PressedGitlabWrite {
  readonly viewer: BotConnectorViewer;
  readonly client: QueryClient;
  readonly origin: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
  /** The bot's saved look where a list of bots gave it. */
  readonly listed: ChatAppearance | null | undefined;
}

function pressGitlabWrite(
  viewer: BotConnectorViewer,
  client: QueryClient,
  bot: ConnectorBotKey,
  listed: ChatAppearance | null | undefined,
): PressedGitlabWrite {
  return { viewer, client, origin: liveOrigin(viewer), bot, listed };
}

function liveOrigin(viewer: BotConnectorViewer): BotConnectorSignIn {
  const origin = liveSignIn(viewer.client, viewer.signIn);
  if (origin === null)
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  return origin;
}

async function sendGitlabWrite(
  { viewer, origin, bot, listed }: PressedGitlabWrite,
  write: GitlabWrite,
): Promise<GitlabBotResponse | null> {
  const send = viewer.client;
  switch (write.op) {
    case "add": {
      const read = await sendBotConnectorCall(
        send,
        { op: "gitlab.get", bot },
        origin,
      );
      const { connection } = read.gitlab;
      if (
        write.approvedInstallKey !== undefined &&
        (connection?.installKey !== write.approvedInstallKey ||
          connection.state === "ended")
      )
        throw new BotConnectorSettingsError({ kind: "stale" });
      if (connection === null || connection.state === "ended")
        return read.gitlab;
      const installKey = write.approvedInstallKey ?? connection.installKey;
      await sendRecordedPicture({
        viewer,
        bot,
        listedLook: listed,
        wanted: () => true,
      });
      const added = await sendBotConnectorCall(
        send,
        { op: "gitlab.add", write: { ...bot, installKey } },
        // The same sign-in's token may have been replaced meanwhile.
        liveOrigin(viewer),
      );
      return added.gitlab;
    }
    case "rename": {
      const { base, version } = write;
      const renamed = await sendBotConnectorCall(
        send,
        { op: "gitlab.rename", write: { ...bot, base, version } },
        origin,
      );
      return renamed.gitlab;
    }
    case "mentions": {
      const { scopes } = write;
      const kept = await sendBotConnectorCall(
        send,
        { op: "gitlab.mentions", write: { ...bot, scopes } },
        origin,
      );
      return kept.gitlab;
    }
    case "pause": {
      const { op: _op, ...state } = write;
      await sendBotConnectorCall(
        send,
        { op: "bindings.state", write: { ...bot, ...state } },
        origin,
      );
      return null;
    }
    case "remove": {
      const removed = await sendBotConnectorCall(
        send,
        { op: "gitlab.remove", bot },
        origin,
      );
      return removed.gitlab;
    }
  }
}

/** The name was judged and nothing changed, so there is nothing to read again. */
function isNameRefusal(error: unknown): boolean {
  return (
    error instanceof BotConnectorSettingsError &&
    (error.failure.kind === "gitlab_name_taken" ||
      error.failure.kind === "gitlab_name_invalid")
  );
}

/** Asks GitLab's state anew, also while nothing shows it. Null: no answer. */
async function readGitlabAnew({
  viewer,
  client,
  bot,
}: PressedGitlabWrite): Promise<GitlabBotResponse | null> {
  const read = botGitlabRead(viewer, bot);
  // An answer already on its way can predate the write.
  await client.cancelQueries({ queryKey: read.queryKey, exact: true });
  return client.fetchQuery({ ...read, staleTime: 0 }).catch(() => null);
}

/**
 * Whether `read` shows done what a write that failed was for. An add for a bot
 * that `wasOn` GitLab tries again the places it misses, so finding the bot
 * there says nothing of it.
 */
function isDoneAnyway(
  write: GitlabWrite,
  wasOn: boolean,
  read: GitlabBotResponse,
): boolean {
  if (write.op === "add")
    return (
      !wasOn &&
      read.bot !== null &&
      (write.approvedInstallKey === undefined ||
        read.connection?.installKey === write.approvedInstallKey)
    );
  return write.op === "remove" && read.bot === null;
}

async function runGitlabWrite(
  pressed: PressedGitlabWrite,
  write: GitlabWrite,
): Promise<GitlabBotResponse | null> {
  const { viewer, client, bot } = pressed;
  const queryKey = botConnectorQueryKeys.gitlab(viewer, bot);
  const bindings = { queryKey: botConnectorQueryKeys.bindings(viewer, bot) };
  if (
    (write.op === "pause" || write.op === "remove") &&
    triggerServiceUnread(client, viewer, bot, "gitlab")
  )
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  const wasOn = isKnownOnGitlab(client, viewer, bot);
  try {
    const answer = await sendGitlabWrite(pressed, write);
    if (answer !== null) {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<GitlabBotResponse>(queryKey, answer);
    }
    // A removal takes the bot's triggers with it.
    if (write.op === "pause" || write.op === "remove")
      await refreshBotConnectorReads(client, bindings);
    else void refreshConnectorUsage(client);
    return answer;
  } catch (error: unknown) {
    if (isNameRefusal(error)) throw error;
    // Any other failure can have landed all the same: the reads decide.
    const [read] = await Promise.all([
      readGitlabAnew(pressed),
      refreshBotConnectorReads(client, bindings),
    ]);
    if (read !== null && isDoneAnyway(write, wasOn, read)) return read;
    throw error;
  }
}

/** What every write to a bot on GitLab shares, wherever it was pressed. */
function gitlabWriteLane(viewer: BotConnectorViewer, bot: ConnectorBotKey) {
  return {
    mutationKey: botConnectorMutationKeys.writeGitlab(viewer, bot),
    // A write from an editor opened anew waits its turn, so answers land in order.
    scope: { id: hashAppQueryKey(botConnectorQueryKeys.gitlab(viewer, bot)) },
  };
}

/** What the person was told a bot has on GitLab, before removing it. */
export interface ShownOnGitlab {
  readonly answer: GitlabBotResponse;
  readonly triggerIds: readonly string[];
}

export function gitlabTriggerIds({ bindings }: BotBindingsList): string[] {
  return bindings.flatMap(({ id, provider }) =>
    provider === "gitlab" ? [id] : [],
  );
}

/**
 * Whether the bot on GitLab is still the one `shown`. A bot put back there
 * keeps its account, and so its version: only its new triggers tell.
 */
async function isStillShown(
  { viewer, bot, origin }: PressedGitlabWrite,
  shown: ShownOnGitlab,
): Promise<boolean> {
  const [{ gitlab }, list] = await Promise.all([
    sendBotConnectorCall(viewer.client, { op: "gitlab.get", bot }, origin),
    sendBotConnectorCall(viewer.client, { op: "bindings.list", bot }, origin),
  ]);
  const { bot: known, connection } = shown.answer;
  return (
    (gitlab.bot === null ||
      (gitlab.bot.version === known?.version &&
        gitlab.connection?.installKey === connection?.installKey)) &&
    gitlabTriggerIds(list).every((id) => shown.triggerIds.includes(id))
  );
}

/**
 * Removes a bot whose editor isn't open, with the write its editor sends.
 * Rejects when the bot stays on GitLab, and sends nothing once it isn't the
 * one in `shown`, which the person was asked about.
 */
export async function removeBotFromGitlab(
  viewer: BotConnectorViewer,
  client: QueryClient,
  bot: ConnectorBotKey,
  shown: ShownOnGitlab,
): Promise<void> {
  const pressed = pressGitlabWrite(viewer, client, bot, undefined);
  const removal = client
    .getMutationCache()
    .build<GitlabBotResponse | null, Error, GitlabWrite, unknown>(client, {
      ...gitlabWriteLane(viewer, bot),
      mutationFn: async (write) => {
        if (!(await isStillShown(pressed, shown))) {
          void client.invalidateQueries(botConnectorReadsOf(viewer, bot));
          throw new BotConnectorSettingsError({ kind: "stale" });
        }
        return runGitlabWrite(pressed, write);
      },
    });
  await removal.execute({ op: "remove" });
}

export interface BotGitlabWrites {
  /** The write under way, from its press to its settling. */
  readonly holder: GitlabWrite["op"] | null;
  /** Settles with why it failed, or null. A press during another sends nothing. */
  readonly write: (
    write: GitlabWrite,
  ) => Promise<BotConnectorSettingsFailure | null>;
  /**
   * Adds the bot once a Connect pressed for it has ended. The editor may be
   * closed by then, and the server may have added the bot already.
   */
  readonly addConnected: (
    installKey: string,
  ) => Promise<BotConnectorSettingsFailure | null>;
}

/** One write at a time for a bot on GitLab, each acting at once. */
export function useBotGitlabWrites(
  bot: ConnectorBotKey,
  canEdit: boolean,
): BotGitlabWrites {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const mayWrite = useLiveFlag(canEdit);
  const { holder, take } = useWriteSlot<GitlabWrite["op"]>();
  const { mutateAsync } = usePressCapturedMutation<
    GitlabBotResponse | null,
    Error,
    GitlabWrite,
    PressedGitlabWrite
  >(() => pressGitlabWrite(viewer, client, bot, undefined), {
    ...gitlabWriteLane(viewer, bot),
    mutationFn: (write, pressed) => runGitlabWrite(pressed, write),
  });
  const send = (
    write: GitlabWrite,
  ): Promise<BotConnectorSettingsFailure | null> => {
    const release = take(write.op);
    if (release === null) return Promise.resolve(null);
    return mutateAsync(write)
      .then(
        () => null,
        (error: unknown) =>
          error instanceof BotConnectorSettingsError
            ? error.failure
            : { kind: "unavailable" as const },
      )
      .finally(release);
  };
  return {
    holder,
    write: (write) => (mayWrite() ? send(write) : Promise.resolve(null)),
    addConnected: (approvedInstallKey) =>
      send({ op: "add", approvedInstallKey }),
  };
}

/** Adds a bot picked in Connectors to the environment's GitLab. */
export function useGitlabBotAddMutation(
  environmentId: string,
): UseMutationResult<void, Error, ConnectorUsageBot> {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  return usePressCapturedMutation<
    void,
    Error,
    ConnectorUsageBot,
    PressedGitlabWrite
  >(
    ({ taskId, botOwnerKey, botChatId, appearance }) =>
      pressGitlabWrite(
        viewer,
        client,
        { taskId, botOwnerKey, botChatId },
        appearance ?? null,
      ),
    {
      mutationKey: botConnectorMutationKeys.addToGitlab(),
      mutationFn: async (_bot, pressed) => {
        const answer = await runGitlabWrite(pressed, { op: "add" });
        if (answer !== null && answer.bot !== null) return;
        // The connection ended after the row was read, so nothing was sent.
        void client.invalidateQueries({
          queryKey: connectorServicesEnvironmentKey(environmentId),
        });
        throw new BotConnectorSettingsError({ kind: "not_found" });
      },
    },
  );
}

/** What a Connect from a bot's chat carries, so that this bot goes on GitLab. */
export function useGitlabForBot(
  bot: ConnectorBotKey | null,
): ConnectorForBot | null {
  const { addConnected } = useBotGitlabWrites(bot ?? UNKEYED_BOT, false);
  if (bot === null) return null;
  return {
    bot,
    approvedInstall: (installKey) => void addConnected(installKey),
  };
}
