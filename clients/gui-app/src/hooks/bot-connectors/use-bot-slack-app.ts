import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import {
  useBotChatServicesQuery,
  type ChatServices,
} from "./use-bot-chat-services";
import type { BotChannelsRead } from "./use-bot-channels-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Mutation,
  type QueryClient,
  type QueryFilters,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { z } from "zod";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  slackAppRefusalSchema,
  type SlackAppRefusal,
  type SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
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
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
  type BotConnectorReadScope,
} from "@/lib/query-keys";
import { useRecentBotRename } from "@/stores/task-bots/bot-rename-store";

const SLACK_APP_CREATING_POLL_MS = 3_000;
const SLACK_APP_WAITING_POLL_MS = 15 * 60 * 1_000;
const SLACK_APP_STALE_MS = 60_000;

function awaitsSlackApp(state: SlackAppState | undefined): boolean {
  return (
    state?.state === "creating" ||
    state?.state === "waiting" ||
    state?.state === "install"
  );
}

/** In Slack under another name than `name`, which Slack may only not have yet. */
function namedOtherwise(
  state: SlackAppState | undefined,
  name: string,
): boolean {
  return state?.state === "connected" && state.name !== name;
}

type SlackAppHold = "connect" | "disconnect" | "sign_in";

interface SlackAppRead {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The name of a rename that Slack may not have yet. */
  readonly renamed: string | null;
  readonly enabled: boolean;
  readonly holder: SlackAppHold | null;
}

export function botSlackAppQueryOptions(
  args: SlackAppRead & { readonly viewer: BotConnectorViewer },
) {
  const { viewer, bot, botName, renamed, enabled, holder } = args;
  return queryOptions<SlackAppState>({
    queryKey: botConnectorQueryKeys.slackApp(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (await sendBotConnectorRead(viewer, { op: "slack-app.get", bot }))
        .slackApp,
    enabled: viewer.ready && enabled,
    retry: retryBotConnectorRead,
    staleTime: (query) =>
      awaitsSlackApp(query.state.data) ||
      namedOtherwise(query.state.data, botName)
        ? SLACK_APP_CREATING_POLL_MS
        : SLACK_APP_STALE_MS,
    refetchOnWindowFocus: (query) =>
      holder === null && awaitsSlackApp(query.state.data) ? "always" : false,
    refetchInterval: (query) => {
      // A Connect answers once the app exists. Until then the read is what
      // names the install that Cancel ends.
      if (holder === "connect") return SLACK_APP_CREATING_POLL_MS;
      if (holder !== null) return false;
      const state = query.state.data?.state;
      if (state === "creating") return SLACK_APP_CREATING_POLL_MS;
      if (state === "waiting") return SLACK_APP_WAITING_POLL_MS;
      return renamed !== null && namedOtherwise(query.state.data, renamed)
        ? SLACK_APP_CREATING_POLL_MS
        : false;
    },
  });
}

/**
 * `GET /api/connector-bindings/channels/slack-app`: this bot's own Slack app.
 * A 404 from an older server answers `unavailable`, keeping today's handle row.
 */
function useBotSlackAppQuery(
  read: SlackAppRead,
): UseQueryResult<SlackAppState> {
  const { enabled, holder } = read;
  const viewer = useBotConnectorViewer();
  const query = useQuery(botSlackAppQueryOptions({ ...read, viewer }));
  useReadOnFocus(
    query,
    viewer.ready && enabled && holder === null && awaitsSlackApp(query.data),
  );
  return query;
}

/**
 * Reads again once, as the row is drawn, while the app waits on Slack, unless
 * the answer it holds has only just come.
 */
export function useSlackAppArrivalRefresh(slackApp: BotSlackApp): void {
  const { query, holder } = slackApp;
  const [arrival] = useState(() =>
    awaitsSlackApp(query.data) &&
    query.isStale &&
    !query.isFetching &&
    holder === null
      ? query.refetch
      : null,
  );
  useEffect(() => {
    void arrival?.();
  }, [arrival]);
}

/** A press that failed, and the read it left the row on. */
interface FailedSlackAppWrite {
  readonly op: SlackAppWrite["op"];
  readonly left: SlackAppState;
}

interface HeldWrite {
  readonly scope: string;
  readonly kind: SlackAppHold;
  superseded: boolean;
}

interface WriteHold {
  readonly release: () => void;
  /** No Cancel took this write's place. */
  readonly stands: () => boolean;
  /** It stands, unreleased, and the editor still shows its bot. */
  readonly holds: () => boolean;
}

/**
 * One Slack app write at a time for a bot and viewer; only a Cancel may take
 * the place of the Connect, or of the trip to Slack's page, that it ends.
 * Another bot starts free, and the earlier bot's settling cannot release a
 * write begun on it.
 */
function useSlackAppSlot(scope: string): {
  readonly holder: SlackAppHold | null;
  readonly take: (kind: SlackAppHold) => WriteHold | null;
  /** Lets go of a trip to Slack's page. Its return adds no bot any more. */
  readonly endTrip: () => void;
} {
  const held = useRef<HeldWrite | null>(null);
  const liveScope = useRef(scope);
  useLayoutEffect(() => {
    liveScope.current = scope;
    if (held.current !== null && held.current.scope !== scope) {
      held.current = null;
    }
  }, [scope]);
  const [drawn, setDrawn] = useState<HeldWrite | null>(null);
  const take = (kind: SlackAppHold): WriteHold | null => {
    const before = held.current;
    if (before !== null) {
      if (before.kind === "disconnect" || kind !== "disconnect") return null;
      before.superseded = true;
    }
    const entry: HeldWrite = {
      scope: liveScope.current,
      kind,
      superseded: false,
    };
    held.current = entry;
    setDrawn(entry);
    return {
      stands: () => !entry.superseded,
      holds: () => held.current === entry,
      release: () => {
        if (held.current === entry) held.current = null;
        setDrawn((current) => (current === entry ? null : current));
      },
    };
  };
  const endTrip = (): void => {
    const trip = held.current;
    if (trip?.kind !== "sign_in") return;
    trip.superseded = true;
    held.current = null;
    setDrawn(null);
  };
  return { holder: drawn?.scope === scope ? drawn.kind : null, take, endTrip };
}

interface PressedSlackAppWrite {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
  readonly lifetime: object;
}

function useBotLifetime(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
): RefObject<object | null> {
  const lifetime = useRef<object | null>(null);
  useLayoutEffect(() => {
    const active = {};
    lifetime.current = active;
    return () => {
      lifetime.current = null;
    };
  }, [viewer.client, bot.taskId, bot.botOwnerKey, bot.botChatId]);
  return lifetime;
}

function capturePressedSlackAppWrite(
  viewer: BotConnectorViewer,
  queryClient: QueryClient,
  bot: ConnectorBotKey,
  lifetime: RefObject<object | null>,
): PressedSlackAppWrite {
  const drawn = viewer.signIn;
  const active = lifetime.current;
  if (
    drawn === null ||
    active === null ||
    liveSignIn(viewer.client, drawn) === null
  ) {
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  }
  return {
    queryClient,
    client: viewer.client,
    drawn,
    bot,
    lifetime: active,
  };
}

function otherBotReads(
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): QueryFilters {
  return {
    predicate: (query) =>
      isBotConnectorRead(query.queryKey, scope, bot) &&
      query.queryKey[1] !== "slack-app",
  };
}

interface SlackAppAnswer {
  readonly slackApp: SlackAppState;
  /** The window that pressed still shows this bot, and nothing replaced it. */
  readonly current: boolean;
}

async function runSlackAppWrite(input: {
  readonly pressed: PressedSlackAppWrite;
  readonly lifetime: RefObject<object | null>;
  readonly mayWrite: () => boolean;
  readonly stands: () => boolean;
  readonly send: () => Promise<SlackAppState>;
}): Promise<SlackAppAnswer> {
  const { pressed, lifetime, mayWrite, stands, send } = input;
  if (!mayWrite() || lifetime.current !== pressed.lifetime) {
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  }
  const scope: BotConnectorReadScope = {
    client: pressed.client,
    signIn: pressed.drawn,
  };
  try {
    const slackApp = await send();
    void refreshConnectorUsage(pressed.queryClient);
    // A press made since, by a Cancel or in an editor opened anew, may already
    // have changed the app: the read decides.
    if (!stands() || lifetime.current !== pressed.lifetime) {
      await refreshBotConnectorReads(
        pressed.queryClient,
        botConnectorReadsOf(scope, pressed.bot),
      );
      return { slackApp, current: false };
    }
    const queryKey = botConnectorQueryKeys.slackApp(scope, pressed.bot);
    await pressed.queryClient.cancelQueries({ queryKey, exact: true });
    // A refusal stays with the press alone (`useConnectRefusal`), which a rename
    // ends; the stored read would keep showing it.
    const stored: SlackAppState =
      slackApp.state === "none" ? { state: "none", refusal: null } : slackApp;
    pressed.queryClient.setQueryData<SlackAppState>(queryKey, stored);
    await refreshBotConnectorReads(
      pressed.queryClient,
      otherBotReads(scope, pressed.bot),
    );
    return {
      slackApp,
      current:
        lifetime.current === pressed.lifetime &&
        liveSignIn(pressed.client, pressed.drawn) !== null,
    };
  } catch (error: unknown) {
    await refreshBotConnectorReads(
      pressed.queryClient,
      botConnectorReadsOf(scope, pressed.bot),
    );
    throw error;
  }
}

type SlackAppWrite =
  | {
      readonly op: "connect";
      readonly botName: string;
      readonly connectPicture: () => Promise<void>;
      readonly stands: () => boolean;
    }
  | {
      readonly op: "disconnect";
      readonly installKey: string;
      readonly stands: () => boolean;
    };

function slackAddUnread({
  queryClient,
  bot,
  client,
  drawn,
}: PressedSlackAppWrite): boolean {
  const scope = { client, signIn: drawn };
  const status = queryClient.getQueryState<ChatServices>(
    botConnectorQueryKeys.chatServices(scope, bot),
  );
  const channels = queryClient.getQueryData<BotChannelsRead>(
    botConnectorQueryKeys.channels(scope, bot),
  );
  return (
    status?.status === "error" ||
    serviceUnread(status?.data, "slack") ||
    serviceUnread(channels, "slack")
  );
}

/** `POST /api/connector-bindings/channels/slack-app/{connect,disconnect}`. */
function useBotSlackAppMutation(
  bot: ConnectorBotKey,
  mayWrite: () => boolean,
): UseMutationResult<SlackAppAnswer, Error, SlackAppWrite> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const lifetime = useBotLifetime(viewer, bot);
  return usePressCapturedMutation<
    SlackAppAnswer,
    Error,
    SlackAppWrite,
    PressedSlackAppWrite
  >(() => capturePressedSlackAppWrite(viewer, queryClient, bot, lifetime), {
    mutationKey: botConnectorMutationKeys.writeSlackApp(viewer, bot),
    mutationFn: (write, pressed) =>
      runSlackAppWrite({
        pressed,
        lifetime,
        mayWrite,
        stands: write.stands,
        send: async () => {
          if (write.op === "connect") {
            if (slackAddUnread(pressed))
              throw new BotConnectorSettingsError({ kind: "unavailable" });
            await write.connectPicture();
            if (slackAddUnread(pressed))
              throw new BotConnectorSettingsError({ kind: "unavailable" });
            // The right to edit can go while the picture is sent. An editor
            // that closed meanwhile does not take the press back.
            if (lifetime.current === pressed.lifetime && !mayWrite()) {
              throw new BotConnectorSettingsError({ kind: "unauthorized" });
            }
          }
          // The same sign-in's token may have been replaced meanwhile.
          const origin = liveSignIn(pressed.client, pressed.drawn);
          if (origin === null) {
            throw new BotConnectorSettingsError({ kind: "unauthorized" });
          }
          const answer = await sendBotConnectorCall(
            pressed.client,
            write.op === "connect"
              ? { op: "slack-app.connect", bot: pressed.bot }
              : {
                  op: "slack-app.disconnect",
                  write: { ...pressed.bot, installKey: write.installKey },
                },
            origin,
          );
          return answer.slackApp;
        },
      }),
  });
}

const refusedConnectSchema = lazySchema(() =>
  z.object({
    variables: z.object({ botName: z.string() }),
    data: z.object({
      slackApp: z.object({
        state: z.literal("none"),
        refusal: slackAppRefusalSchema,
      }),
    }),
  }),
);

interface RefusedConnect {
  readonly botName: string;
  readonly refusal: SlackAppRefusal;
}

function selectRefusedConnect(mutation: Mutation): RefusedConnect | null {
  const parsed = refusedConnectSchema.safeParse(mutation.state);
  if (!parsed.success) return null;
  const { variables, data } = parsed.data;
  return { botName: variables.botName, refusal: data.slackApp.refusal };
}

/**
 * Why the last press made no app, while the bot keeps the name it was pressed
 * under. The server tells most reasons only in Connect's answer, so they are
 * taken from there and not from the reads that follow.
 */
function useConnectRefusal(
  bot: ConnectorBotKey,
  botName: string,
): {
  readonly refusal: SlackAppRefusal | null;
  readonly forget: () => void;
} {
  const viewer = useBotConnectorViewer();
  const cache = useQueryClient().getMutationCache();
  const mutationKey = botConnectorMutationKeys.writeSlackApp(viewer, bot);
  const lastPress = useMutationStateOf(
    { mutationKey },
    selectRefusedConnect,
  ).at(-1);
  return {
    refusal: lastPress?.botName === botName ? lastPress.refusal : null,
    forget: () => {
      for (const press of cache.findAll({ mutationKey, status: "success" }))
        cache.remove(press);
    },
  };
}

/** A Connect answered, with no app and nothing that says why. */
function endedWithoutReason(slackApp: SlackAppState): boolean {
  return (
    slackApp.state === "sign_in" ||
    (slackApp.state === "none" && slackApp.refusal === null)
  );
}

export interface SlackAppConnectPress {
  /** Opens Slack's own page, then calls back on the return or any other end. */
  readonly signIn: (onSignedIn: () => void, onEnded: () => void) => void;
  /** The bot turned out to answer with its handle here. */
  readonly onHandle: () => void;
}

export interface BotSlackApp {
  /**
   * False once the bot is known to answer in Slack with its handle. Until the
   * first read answers, the row is the app's and shows that it loads.
   */
  readonly own: boolean;
  readonly query: UseQueryResult<SlackAppState>;
  readonly status: UseQueryResult<ChatServices>;
  /** What the read says, already under the name of a rename just saved. */
  readonly app: SlackAppState | undefined;
  readonly holder: SlackAppHold | null;
  /** Why the bot has no app, where the server said so. */
  readonly refusal: SlackAppRefusal | null;
  /** The last press that failed, until the next one or until the app changes. */
  readonly failed: SlackAppWrite["op"] | null;
  readonly connect: (press: SlackAppConnectPress) => void;
  /** Opens Slack's page first, where the server already awaits its answer. */
  readonly finish: (press: SlackAppConnectPress) => void;
  /** Lets go of a trip to Slack's page. Its return adds no bot any more. */
  readonly endTrip: () => void;
  /** Clears what the last press left on the row. */
  readonly dismiss: () => void;
  /** Disconnect, and Cancel while a Connect waits. Tells whether the app is gone. */
  readonly disconnect: (installKey: string) => Promise<boolean>;
}

function offersSlack(read: BotChannelsRead | undefined): boolean {
  return (
    serviceUnread(read, "slack") ||
    read?.channels.some(({ provider }) => provider === "slack") === true
  );
}

export function useBotSlackApp(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly stamp: string;
  readonly canEdit: boolean;
  /** The channels read. The app is asked for beside it, unless it has no Slack. */
  readonly channels: BotChannelsRead | undefined;
  /** Stores the bot's picture, which the new app starts with. Never fails. */
  readonly connectPicture: () => Promise<void>;
}): BotSlackApp {
  const { bot, botName, stamp, canEdit, channels, connectPicture } = args;
  const offered = offersSlack(channels);
  const slot = useSlackAppSlot(stamp);
  const renamed = useRecentBotRename(bot.taskId, bot.botChatId)?.title ?? null;
  const query = useBotSlackAppQuery({
    bot,
    botName,
    renamed,
    enabled: channels === undefined || offered,
    holder: slot.holder,
  });
  const mayWrite = useLiveFlag(canEdit && offered);
  const { mutateAsync } = useBotSlackAppMutation(bot, mayWrite);
  const { refusal: connectRefusal, forget } = useConnectRefusal(bot, botName);
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState<FailedSlackAppWrite | null>(null);

  /** A request can fail here and still have landed: the read decides. */
  const fail = (op: SlackAppWrite["op"]): boolean => {
    const left = queryClient.getQueryData<SlackAppState>(
      botConnectorQueryKeys.slackApp(viewer, bot),
    );
    if (left === undefined) return true;
    const landed =
      op === "connect" ? left.state === "connected" : !("installKey" in left);
    if (landed) return false;
    setFailed({ op, left });
    return true;
  };
  const send = async (
    press: SlackAppConnectPress,
    signedIn: boolean,
  ): Promise<void> => {
    if (!mayWrite()) return;
    const hold = slot.take("connect");
    if (hold === null) return;
    setFailed(null);
    const answer = await mutateAsync({
      op: "connect",
      botName,
      connectPicture,
      stands: hold.stands,
    }).catch(() => null);
    const holds = hold.holds();
    hold.release();
    if (answer === null) {
      if (holds) fail("connect");
      return;
    }
    if (!answer.current) return;
    const { slackApp } = answer;
    if (slackApp.state === "unavailable") press.onHandle();
    else if (slackApp.state === "sign_in" && !signedIn) openSignIn(press);
    else if (endedWithoutReason(slackApp)) fail("connect");
  };
  const openSignIn = (press: SlackAppConnectPress): void => {
    if (!mayWrite()) return;
    const hold = slot.take("sign_in");
    if (hold === null) return;
    setFailed(null);
    press.signIn(() => {
      const stands = hold.stands();
      hold.release();
      if (stands) void send(press, true);
    }, hold.release);
  };
  const state = query.data?.state;
  const own = offered && state !== "unavailable";
  const status = useBotChatServicesQuery(bot, own);
  return {
    own,
    status,
    query,
    app:
      query.data?.state === "connected" && renamed !== null
        ? { ...query.data, name: renamed }
        : query.data,
    holder: slot.holder,
    refusal:
      query.data?.state === "none"
        ? (query.data.refusal ?? connectRefusal)
        : null,
    failed: failed !== null && failed.left === query.data ? failed.op : null,
    connect: (press) => {
      if (state === "sign_in" || state === "none" || state === "waiting")
        void send(press, false);
    },
    finish: openSignIn,
    endTrip: slot.endTrip,
    dismiss: () => {
      setFailed(null);
      forget();
    },
    disconnect: async (installKey) => {
      if (!mayWrite()) return false;
      const hold = slot.take("disconnect");
      if (hold === null) return false;
      setFailed(null);
      const answer = await mutateAsync({
        op: "disconnect",
        installKey,
        stands: hold.stands,
      }).catch(() => null);
      const holds = hold.holds();
      hold.release();
      if (answer !== null) return true;
      if (!holds) return false;
      return !fail("disconnect");
    },
  };
}
