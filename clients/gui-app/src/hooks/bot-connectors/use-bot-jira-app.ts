import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Mutation,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { z } from "zod";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  jiraAppRefusalSchema,
  type JiraAppRefusal,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  liveSignIn,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  sendBotPicture,
  type SavedBotLook,
} from "@/hooks/bot-connectors/bot-picture-upload";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import {
  dismissJiraRemoval,
  forgetJiraRemoval,
  useJiraRemovalDismissed,
} from "@/stores/task-bots/jira-removals-dismissed-store";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { RunnerHostContext } from "@/providers/runner-host-context";

const JIRA_APP_LOOK_MS = 3_000;
/** How long a waiting row is looked at by itself. After it, only on focus. */
const JIRA_APP_WATCH_MS = 15 * 60_000;
const JIRA_APP_STALE_MS = 60_000;

type JiraAppWrite =
  | { readonly op: "connect" }
  | {
      readonly op: "confirm";
      readonly installKey: string;
      readonly siteUrl: string;
    }
  | { readonly op: "disconnect"; readonly installKey: string };

type JiraAppWriteRequest = Extract<
  BotConnectorSettingsRequest,
  {
    readonly op:
      | "jira-app.connect"
      | "jira-app.confirm"
      | "jira-app.disconnect";
  }
>;

/** Why the bot is not in Jira, or which other press failed. */
export type JiraAppTrouble = JiraAppRefusal | "not_confirmed" | "not_removed";

export interface BotJiraApp {
  readonly bot: ConnectorBotKey;
  /** `unavailable` on a server that can't put bots in Jira. */
  readonly query: UseQueryResult<JiraAppState>;
  /** The write on its way, whichever window of this app pressed for it. */
  readonly writing: JiraAppWrite["op"] | null;
  readonly trouble: JiraAppTrouble | null;
  /** Atlassian's page hasn't opened yet, and here only a press can open it. */
  readonly pageNeedsPress: boolean;
  /** Makes the bot's app, then opens Atlassian's page. */
  readonly connect: () => void;
  /** Says which of the Jira sites it was installed in is the person's. */
  readonly confirm: (installKey: string, siteUrl: string) => void;
  /** Ends it, or cancels. Null when another write already holds the row. */
  readonly disconnect: (installKey: string) => Promise<boolean> | null;
  readonly openPage: (url: string) => void;
  /**
   * Forgets the trouble in this app. The server keeps its own; a removal in
   * Jira stays forgotten on this device.
   */
  readonly dismiss: () => void;
}

/** Whether the bot is on its way into Jira. */
export function jiraAppWaits(state: JiraAppState | undefined): boolean {
  return (
    state?.state === "creating" ||
    state?.state === "install" ||
    state?.state === "confirm"
  );
}

/** Whether this bot can be, or is, in Jira under its own name. */
export function offersJiraApp({ query }: BotJiraApp): boolean {
  return query.data !== undefined && query.data.state !== "unavailable";
}

/** Whether Jira's own row has something to say beside an offer to add it. */
export function jiraAppStands({
  query,
  writing,
  trouble,
}: BotJiraApp): boolean {
  return (
    trouble !== null ||
    writing === "connect" ||
    (query.data !== undefined && "installKey" in query.data)
  );
}

/** What else tells whether the bot is in Jira. */
async function refreshBesideJiraApp(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): Promise<void> {
  void refreshConnectorUsage(queryClient);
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

/** Tells what else shows the bot of a change that only this answer brought. */
function refreshAfterMove(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  move: {
    readonly before: JiraAppState | undefined;
    readonly after: JiraAppState;
  },
): void {
  const { before, after } = move;
  if (movedInOrOut(before, after))
    void refreshBesideJiraApp(queryClient, viewer, bot);
  else if (before !== undefined && jiraAppWaits(before) !== jiraAppWaits(after))
    void queryClient.invalidateQueries({
      queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
    });
}

function movedInOrOut(
  before: JiraAppState | undefined,
  after: JiraAppState,
): boolean {
  return (
    before !== undefined &&
    (before.state === "connected") !== (after.state === "connected")
  );
}

function botJiraAppQueryOptions(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
) {
  return queryOptions<JiraAppState>({
    queryKey: botConnectorQueryKeys.jiraApp(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ client, queryKey }) => {
      const { jiraApp } = await sendBotConnectorRead(viewer, {
        op: "jira-app.get",
        bot,
      });
      // An admin installs or removes the bot in Jira: only this read tells.
      refreshAfterMove(client, viewer, bot, {
        before: client.getQueryData<JiraAppState>(queryKey),
        after: jiraApp,
      });
      return jiraApp;
    },
    enabled: viewer.ready,
    retry: retryBotConnectorRead,
    staleTime: ({ state }) =>
      jiraAppWaits(state.data) ? 0 : JIRA_APP_STALE_MS,
  });
}

/**
 * The installation of the bot's own app in Jira, under the row's read. Null
 * while that loads, and for a bot that has none.
 */
export function useJiraAppInstallKey(bot: ConnectorBotKey): string | null {
  const viewer = useBotConnectorViewer();
  const { data } = useQuery(botJiraAppQueryOptions(viewer, bot));
  return data?.state === "connected" ? data.installKey : null;
}

/**
 * Looks again and again while the bot's row is on screen and waits:
 * Atlassian's page doesn't come back to Traycer.
 */
export function useJiraAppWatch({ bot, query, writing }: BotJiraApp): void {
  const viewer = useBotConnectorViewer();
  const watching =
    writing === null ? jiraAppWaits(query.data) : writing === "connect";
  const since = useRef<number | null>(null);
  const { refetch } = useQuery({
    ...botJiraAppQueryOptions(viewer, bot),
    refetchInterval: () => {
      if (!watching) {
        since.current = null;
        return false;
      }
      since.current ??= Date.now();
      return Date.now() - since.current < JIRA_APP_WATCH_MS
        ? JIRA_APP_LOOK_MS
        : false;
    },
    refetchOnWindowFocus: watching ? "always" : false,
  });
  // Query sees a window shown again, not one that was only behind the browser.
  useEffect(() => {
    if (!watching) return;
    const look = (): void => void refetch({ cancelRefetch: false });
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [watching, refetch]);
}

function requestOf(
  bot: ConnectorBotKey,
  write: JiraAppWrite,
): JiraAppWriteRequest {
  switch (write.op) {
    case "connect":
      return { op: "jira-app.connect", bot };
    case "confirm": {
      const { installKey, siteUrl } = write;
      return { op: "jira-app.confirm", write: { ...bot, installKey, siteUrl } };
    }
    case "disconnect":
      return {
        op: "jira-app.disconnect",
        write: { ...bot, installKey: write.installKey },
      };
  }
}

/**
 * `POST /api/connector-bindings/channels/jira-app/{connect,confirm,disconnect}`.
 * Answers null for a Connect whose place a Cancel took.
 */
function useBotJiraAppMutation(
  bot: ConnectorBotKey,
  saved: SavedBotLook,
  mayWrite: () => boolean,
): UseMutationResult<JiraAppState | null, Error, JiraAppWrite> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const mutationKey = botConnectorMutationKeys.writeJiraApp(viewer, bot);
  return usePressCapturedMutation<
    JiraAppState | null,
    Error,
    JiraAppWrite,
    BotConnectorSignIn | null
  >(() => viewer.signIn, {
    mutationKey,
    mutationFn: async (write, signIn) => {
      const refused = () =>
        new BotConnectorSettingsError({ kind: "unauthorized" });
      if (!mayWrite()) throw refused();
      const queryKey = botConnectorQueryKeys.jiraApp(viewer, bot);
      try {
        // The new app starts with the bot's picture.
        if (write.op === "connect") {
          await sendBotPicture({ viewer, bot, saved, wanted: mayWrite });
          if (!mayWrite()) throw refused();
        }
        const origin = liveSignIn(viewer.client, signIn);
        if (origin === null) throw refused();
        const { jiraApp } = await sendBotConnectorCall(
          viewer.client,
          requestOf(bot, write),
          origin,
        );
        if (lastWrite(queryClient, mutationKey)?.state.variables !== write) {
          await queryClient.invalidateQueries({ queryKey, exact: true });
          return null;
        }
        await queryClient.cancelQueries({ queryKey, exact: true });
        const before = queryClient.getQueryData<JiraAppState>(queryKey);
        queryClient.setQueryData<JiraAppState>(queryKey, jiraApp);
        refreshAfterMove(queryClient, viewer, bot, { before, after: jiraApp });
        return jiraApp;
      } catch (error: unknown) {
        // A request can fail here and still have landed: the read decides.
        await queryClient.invalidateQueries({ queryKey, exact: true });
        throw error;
      }
    },
  });
}

function lastWrite(
  queryClient: QueryClient,
  mutationKey: readonly unknown[],
): Mutation | undefined {
  return queryClient.getMutationCache().findAll({ mutationKey }).at(-1);
}

const writeStateSchema = lazySchema(() =>
  z.object({
    status: z.string(),
    variables: z.object({ op: z.enum(["connect", "confirm", "disconnect"]) }),
    data: z
      .object({ refusal: jiraAppRefusalSchema.nullable().optional() })
      .nullish(),
  }),
);
type WriteState = z.infer<typeof writeStateSchema>;

function writeStateOf(mutation: Mutation | undefined): WriteState | null {
  return writeStateSchema.safeParse(mutation?.state).data ?? null;
}

/** A failed confirm or disconnect, anchored to the snapshot it failed on. */
interface FailedJiraAppWrite {
  readonly op: "confirm" | "disconnect";
  readonly snapshot: string;
}

function writeSnapshot(
  botKey: string,
  state: JiraAppState["state"],
  installKey: string,
): string {
  return `${botKey}:${state}:${installKey}`;
}

function troubleOf(
  state: JiraAppState | undefined,
  last: WriteState | null,
  failed: FailedJiraAppWrite | null,
  botKey: string,
): JiraAppTrouble | null {
  if (state === undefined || last?.status === "pending") return null;
  if ("installKey" in state) {
    if (
      failed?.snapshot !== writeSnapshot(botKey, state.state, state.installKey)
    )
      return null;
    return failed.op === "disconnect" ? "not_removed" : "not_confirmed";
  }
  if (state.state === "unavailable") return null;
  if (state.refusal !== null) return state.refusal;
  if (last?.status === "error" && last.variables.op === "connect")
    return "not_added";
  // Only a Connect that made nothing answers with a refusal.
  return last?.data?.refusal ?? null;
}

/**
 * The answer with a removal the person dismissed taken out, so that what fails
 * afterwards is still said. An answer of another kind ends the dismissal.
 */
function useAnswerWithoutDismissedRemoval(
  bot: ConnectorBotKey,
  data: JiraAppState | undefined,
): JiraAppState | undefined {
  const dismissed = useJiraRemovalDismissed(bot);
  const removed = data?.state === "none" && data.refusal === "removed_in_jira";
  const other = data !== undefined && data.state !== "unavailable" && !removed;
  const { taskId, botOwnerKey, botChatId } = bot;
  useEffect(() => {
    if (other) forgetJiraRemoval({ taskId, botOwnerKey, botChatId });
  }, [other, taskId, botOwnerKey, botChatId]);
  return removed && dismissed ? { state: "none", refusal: null } : data;
}

/** Outside the installed apps a browser blocks a page that opens after a wait. */
function useOpensAfterWait(): boolean {
  const runnerHost = use(RunnerHostContext);
  return (
    isMobileApp() ||
    (runnerHost !== null && resolveDesktopPlatform(runnerHost) !== null)
  );
}

/** A bot in Jira under its own name: where it stands, and every way on. */
export function useBotJiraApp(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's look as saved, whose picture its app in Jira starts with. */
  readonly saved: SavedBotLook;
  readonly canEdit: boolean;
}): BotJiraApp {
  const { bot } = args;
  const botKey = `${bot.taskId}:${bot.botOwnerKey}:${bot.botChatId}`;
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const query = useQuery(botJiraAppQueryOptions(viewer, bot));
  const mounted = useLiveFlag(true);
  const mayWrite = useLiveFlag(args.canEdit);
  const liveBot = useRef(botKey);
  useLayoutEffect(() => {
    liveBot.current = botKey;
  }, [botKey]);
  const { mutateAsync } = useBotJiraAppMutation(bot, args.saved, mayWrite);
  const mutationKey = botConnectorMutationKeys.writeJiraApp(viewer, bot);
  const last = useMutationStateOf({ mutationKey }, writeStateOf).at(-1) ?? null;
  const openLink = useOpenLink();
  const opensAfterWait = useOpensAfterWait();
  const [openedUrl, setOpenedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<FailedJiraAppWrite | null>(null);
  const openPage = (url: string): void => {
    setOpenedUrl(url);
    void openLink(url, "auth", null);
  };
  /** One write at a time. Only a Cancel may overtake another: its Connect. */
  const free = (op: JiraAppWrite["op"]): boolean => {
    const running = writeStateOf(lastWrite(queryClient, mutationKey));
    return (
      mayWrite() &&
      (running?.status !== "pending" ||
        (op === "disconnect" && running.variables.op === "connect"))
    );
  };
  const { data } = query;
  const answer = useAnswerWithoutDismissedRemoval(bot, data);
  return {
    bot,
    query,
    writing: last?.status === "pending" ? last.variables.op : null,
    trouble: troubleOf(answer, last, failed, botKey),
    pageNeedsPress:
      !opensAfterWait && data?.state === "install" && data.url !== openedUrl,
    connect: () => {
      if (!free("connect")) return;
      setFailed(null);
      const { client, signIn } = viewer;
      void mutateAsync({ op: "connect" })
        .then((jiraApp) => {
          if (
            jiraApp?.state === "install" &&
            opensAfterWait &&
            mounted() &&
            mayWrite() &&
            liveBot.current === botKey &&
            liveSignIn(client, signIn) !== null
          )
            openPage(jiraApp.url);
        })
        .catch(() => undefined);
    },
    confirm: (installKey, siteUrl) => {
      if (!free("confirm")) return;
      setFailed(null);
      void mutateAsync({ op: "confirm", installKey, siteUrl }).catch(() => {
        if (mounted() && liveBot.current === botKey)
          setFailed({
            op: "confirm",
            snapshot: writeSnapshot(botKey, "confirm", installKey),
          });
      });
    },
    disconnect: (installKey) => {
      if (!free("disconnect")) return null;
      const state = data?.state;
      setFailed(null);
      return mutateAsync({ op: "disconnect", installKey }).then(
        () => true,
        () => {
          if (mounted() && liveBot.current === botKey && state !== undefined)
            setFailed({
              op: "disconnect",
              snapshot: writeSnapshot(botKey, state, installKey),
            });
          return false;
        },
      );
    },
    openPage,
    dismiss: () => {
      setFailed(null);
      const cache = queryClient.getMutationCache();
      for (const mutation of cache.findAll({ mutationKey }))
        if (mutation.state.status !== "pending") cache.remove(mutation);
      if (data?.state === "none" && data.refusal === "removed_in_jira") {
        dismissJiraRemoval(bot);
        return;
      }
      queryClient.setQueryData<JiraAppState>(
        botConnectorQueryKeys.jiraApp(viewer, bot),
        (state) =>
          state?.state === "none" ? { state: "none", refusal: null } : state,
      );
    },
  };
}
