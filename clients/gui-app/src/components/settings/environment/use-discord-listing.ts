import { useEffect, useState } from "react";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  DiscordBot,
  DiscordServer,
  DiscordServersResponse,
} from "@traycer/protocol/environment/connector-discord-bots";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import {
  botInServer,
  discordRowState,
} from "@/components/task-bots/bot-channels/discord/discord-row-model";
import { discordRowsRead } from "@/components/task-bots/bot-channels/discord/use-discord-rows";
import { useDiscordServersQuery } from "@/hooks/bot-connectors/use-bot-discord";
import {
  useDiscordAccountQuery,
  useDiscordAccountUnlink,
} from "@/hooks/bot-connectors/use-discord-account";
import {
  useDiscordConnect,
  type DiscordAddEnded,
  type DiscordConnect,
} from "@/hooks/bot-connectors/use-discord-connect";
import { useDiscordDisconnect } from "@/hooks/bot-connectors/use-discord-disconnect";
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { newBotMessage } from "@/lib/new-bot-message";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { returnActions, type ReturnView } from "./connector-return-broker";
import type { ConnectorListPage } from "./connector-settled-row";
import {
  botAnswersIn,
  discordStandsConnected,
  type DiscordListing,
  type DiscordPickedBot,
  type DiscordShown,
} from "./discord-connection-model";

const NOTHING_READ: Pick<DiscordServersResponse, "servers" | "waiting"> = {
  servers: [],
  waiting: [],
};
const ADD_FAILED = "Couldn't add it. Try again.";

/** The bot this visit added last, and where that add ended. */
interface LastAdd {
  readonly bot: DiscordPickedBot;
  /** Null until the server has said. */
  readonly ended: DiscordAddEnded | null;
}

function entryOf(
  { bots }: DiscordServer,
  bot: DiscordPickedBot,
): DiscordBot | undefined {
  const key = usageBotKey(bot);
  return bots.find((entry) => usageBotKey(entry) === key);
}

function answersIn(server: DiscordServer, bot: DiscordPickedBot): boolean {
  const entry = entryOf(server, bot);
  return entry !== undefined && botAnswersIn(entry);
}

/** Why Discord did not take a bot, in the words of the bot's own row. */
function discordRefusal(server: DiscordServer, bot: DiscordBot): string {
  return discordRowState({
    entry: botInServer(server, bot),
    canEdit: true,
    pending: null,
    failed: null,
    attempt: null,
    askedName: null,
    newName: null,
  }).status.text;
}

/** The server that the last add ended in, whether or not Discord took the bot. */
function joinedServer(
  servers: readonly DiscordServer[],
  last: LastAdd | null,
): DiscordListing["joined"] {
  if (last === null || last.ended === null) return null;
  const { bot, ended } = last;
  for (const server of servers) {
    const { serverId } = server;
    const entry = entryOf(server, bot);
    const there =
      ended.serverId === null
        ? server.name === ended.serverName
        : serverId === ended.serverId;
    if (entry === undefined || !there) continue;
    if (entry.state === "adding" && entry.refusal !== null)
      return { serverId, bot, refused: discordRefusal(server, entry) };
    if (botAnswersIn(entry)) return { serverId, bot, refused: null };
  }
  return null;
}

/** Asks which bot to add. `close` drops the question. */
function useBotPicker(args: {
  readonly page: ConnectorListPage;
  /** Null until they are read. */
  readonly servers: readonly DiscordServer[] | null;
  /** `server` is null for one that the person picks on Discord's page. */
  readonly onPick: (
    bot: ConnectorEditableBot,
    server: DiscordServer | null,
  ) => void;
}): Pick<DiscordListing, "addBot" | "picker"> & { readonly close: () => void } {
  const { page, servers, onPick } = args;
  const bots = useEditableBots(
    page.environmentId ?? "",
    page.canEdit && servers !== null,
  );
  const [open, setOpen] = useState(false);
  /** Stays as it was asked while the picker closes. */
  const [asked, setAsked] = useState<{
    readonly serverId: string | null;
    readonly opener: HTMLElement;
  } | null>(null);
  const target =
    servers?.find(({ serverId }) => serverId === asked?.serverId) ?? null;
  // The server it was asked about is gone, and no bot picked now may go to a
  // new one in its place.
  if (
    open &&
    servers !== null &&
    asked !== null &&
    asked.serverId !== null &&
    target === null
  )
    setOpen(false);
  const readAgain = (): void => void bots.refetch();
  return {
    addBot: (serverId, opener) => {
      page.onIssue(null);
      if (bots.isError) readAgain();
      setAsked({ serverId, opener });
      setOpen(true);
    },
    picker: {
      open,
      onOpenChange: setOpen,
      opener: asked?.opener ?? null,
      bots:
        bots.data?.filter(
          (bot) => target === null || !answersIn(target, bot),
        ) ?? null,
      retry: bots.data === undefined && bots.isError ? readAgain : null,
      onPick: (bot) => onPick(bot, target),
      onNewBot: () => {
        closeSystemOverlay();
        startNewTask({
          replace: false,
          text: newBotMessage("discord", target?.name ?? null),
        });
      },
    },
    close: () => {
      if (open) setOpen(false);
    },
  };
}

/** The person's own Discord account, which only a server's row offers to unlink. */
function useOwnAccount(
  { environmentId, onIssue }: ConnectorListPage,
  shown: boolean,
): Pick<DiscordListing, "account" | "unlink"> & { readonly busy: boolean } {
  const { data } = useDiscordAccountQuery(environmentId, shown);
  const unlinking = useDiscordAccountUnlink();
  return {
    account: data?.linked === true ? (data.name ?? "your account") : null,
    unlink: async () => {
      if (environmentId === null) return;
      onIssue(null);
      await unlinking
        .mutateAsync(environmentId)
        .catch(() =>
          onIssue({ kind: "refused", line: "Couldn't unlink. Try again." }),
        );
    },
    busy: unlinking.isPending,
  };
}

function useTripServers(
  environmentId: string | null,
  { attempt, clear }: DiscordConnect,
) {
  const choosing =
    attempt !== null &&
    attempt.discordInstall === null &&
    (attempt.discord === null || attempt.discord.serverId === null);
  const query = useDiscordServersQuery(
    environmentId,
    choosing && attempt.state.kind === "waiting",
  );
  // A failed trip stops polling. Ask once more even when focus never moved.
  const failedPhase =
    choosing && attempt.state.kind === "failed" ? attempt.phase : null;
  const { refetch } = query;
  useEffect(() => {
    if (failedPhase !== null) void refetch();
  }, [failedPhase, refetch]);
  const arrived =
    choosing &&
    !attempt.ownReturn &&
    !attempt.busy &&
    !attempt.cancelling &&
    failedPhase !== null &&
    arrivedDuringTrip(attempt.discord, query.data?.servers ?? []);
  useEffect(() => {
    if (!arrived) return;
    returnActions(attempt).discordArrived();
    clear();
  }, [arrived, attempt, clear]);
  return { query, arrived };
}

/** Discord's part of the Connectors list. */
export function useDiscordListing(
  page: ConnectorListPage,
  services: ConnectorServicesResult,
): DiscordShown {
  const { environmentId, onIssue } = page;
  const discordPage = useDiscordPage(environmentId, services);
  const connect = useDiscordConnect(environmentId, discordPage);
  const { query, arrived } = useTripServers(environmentId, connect);
  const disconnecting = useDiscordDisconnect(environmentId);
  const [last, setLast] = useState<LastAdd | null>(null);
  /** The last one for a server that the person picks on Discord's page. */
  const [lastNew, setLastNew] = useState<LastAdd | null>(null);
  /** The server whose page is open to let Traycer in again, for no one bot. */
  const [again, setAgain] = useState<DiscordServer | null>(null);
  /** The installs that a disconnect still waits for Discord on. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const { servers, waiting } = query.data ?? NOTHING_READ;
  const own = useOwnAccount(page, servers.length > 0);
  const { addBot, close, picker } = useBotPicker({
    page,
    servers: query.data?.servers ?? null,
    onPick: (bot, server) => {
      setAgain(null);
      const add: LastAdd = { bot, ended: null };
      setLast(add);
      if (server === null) setLastNew(add);
      const { taskId, botOwnerKey, botChatId, title } = bot;
      connect.add({
        bot: { taskId, botOwnerKey, botChatId },
        priorServers: new Map(
          servers
            .filter(discordStandsConnected)
            .map((entry) => [entry.serverId, answersIn(entry, bot)]),
        ),
        botName: title,
        listed: bot.appearance ?? null,
        server,
        rowId: null,
        name: null,
        onAnswered: (ended) => {
          // A later pick keeps its own.
          const answered = (now: LastAdd | null): LastAdd | null =>
            now === add ? { bot, ended } : now;
          setLast(answered);
          setLastNew(answered);
        },
      });
    },
  });
  const read = discordRowsRead(query);
  // Without a sign-in nobody is asked, so no answer comes.
  const unasked = read.kind === "loading" && query.fetchStatus === "idle";
  if (read.kind === "absent" || unasked) return { kind: "ordinary" };
  if (read.kind === "failed") {
    close();
    return { kind: "unread", fetching: read.fetching, retry: read.retry };
  }
  // Discord has let go of it. A server that comes back keeps its install.
  const listedInstalls = new Set(
    servers.map(({ install }) => install.installKey),
  );
  if ([...leaving].some((key) => !listedInstalls.has(key)))
    setLeaving(new Set([...leaving].filter((key) => listedInstalls.has(key))));

  const refuse = (line: string): void => onIssue({ kind: "refused", line });
  const allowAgain = (server: DiscordServer): void => {
    onIssue(null);
    setLast(null);
    const lost = server.bots.filter(
      (bot) => bot.canEdit && bot.state === "lost",
    );
    const first = lost.at(0);
    if (server.state === "removed" && first !== undefined) {
      setAgain(null);
      connect.addBack(server, [first, ...lost.slice(1)]);
      return;
    }
    setAgain(server);
    void discordPage.open({
      server,
      trip: null,
      onEnd: (end) => {
        if (end === "attempt_failed") return;
        setAgain(null);
        if (end === "failed") refuse("Couldn't open Discord. Try again.");
        else void query.refetch();
      },
    });
  };
  const listing: DiscordListing = {
    servers,
    answered: query.data !== undefined,
    waits: waiting.filter((wait) => wait.for === "admin"),
    ...openWork({
      arrived,
      connect,
      again,
      servers,
      allowAgain,
      startedOver: () => setAgain(null),
    }),
    joined: joinedServer(servers, last),
    arrived: joinedServer(servers, lastNew)?.serverId ?? null,
    busy: connect.busy || disconnecting.isPending || own.busy,
    addBot,
    allowAgain,
    removeBot: connect.remove,
    cancelWait: (wait) => void connect.remove(wait, wait.id),
    leaving,
    disconnect: async ({ install }) => {
      if (environmentId === null) return;
      onIssue(null);
      const state = await disconnecting
        .mutateAsync({ environmentId, installs: [install] })
        .catch(() => refuse("Couldn't disconnect. Try again."));
      if (state === "ending")
        setLeaving((now) => new Set([...now, install.installKey]));
    },
    account: own.account,
    unlink: own.unlink,
    picker,
  };
  return { kind: "servers", listing };
}

/** A live add must finish through its own return. Once it fails, clear
 * its line only if this particular bot is now answering on a new server. */
function arrivedDuringTrip(
  trip: ReturnView["discord"],
  servers: readonly DiscordServer[],
) {
  // Restored trips and Channels presses have no baseline. The bot may
  // already have answered on this server before the failed request.
  if (!trip?.priorServers) return false;
  const { priorServers, bot: chosen } = trip;
  return servers.some(
    (server) =>
      discordStandsConnected(server) &&
      !priorServers.get(server.serverId) &&
      server.bots.some(
        (bot) => usageBotKey(bot) === usageBotKey(chosen) && botAnswersIn(bot),
      ),
  );
}

interface WorkFacts {
  readonly arrived: boolean;
  readonly connect: DiscordConnect;
  readonly again: DiscordServer | null;
  readonly servers: readonly DiscordServer[];
  readonly allowAgain: (server: DiscordServer) => void;
  /** Forgets the server whose page was open. */
  readonly startedOver: () => void;
}

type DiscordWorkShown = Pick<
  DiscordListing,
  "adding" | "cancelFailed" | "failed" | "trip"
>;

/** What is under way or did not go through, on the server's row or a new one. */
function openWork(args: WorkFacts): DiscordWorkShown {
  const { connect, again } = args;
  const { attempt, work } = connect;
  const cancelFailed =
    work?.kind === "remove" && work.state === "failed" ? work.rowId : null;
  const shown = { adding: null, cancelFailed, failed: null, trip: null };
  if (args.arrived) return shown;
  const add = work?.kind === "add" ? work : null;
  const serverId = (add?.request.server ?? again)?.serverId ?? null;
  if (attempt !== null)
    return { ...shown, trip: trip(args, attempt, serverId) };
  if (add === null) return shown;
  // `page` without a trip: Discord's page is about to open.
  if (add.state !== "failed") return { ...shown, adding: { serverId } };
  return {
    ...shown,
    failed: {
      serverId,
      line: ADD_FAILED,
      tryAgain: () => retry(args, null, serverId),
      dismiss: connect.clear,
    },
  };
}

/** The open trip, which may have begun at a bot's own row. */
function trip(
  args: WorkFacts,
  view: ReturnView,
  begun: string | null,
): DiscordListing["trip"] {
  const there = args.servers.find(
    ({ install }) => install.installKey === view.discordInstall,
  );
  const serverId = view.discord?.serverId ?? there?.serverId ?? begun;
  return {
    view,
    serverId,
    leave: () => {
      args.startedOver();
      void args.connect.endTrip();
    },
    tryAgain: () => retry(args, view, serverId),
  };
}

function retry(
  { connect, again, allowAgain, servers }: WorkFacts,
  view: ReturnView | null,
  serverId: string | null,
): void {
  const { work } = connect;
  const server = servers.find((entry) => entry.serverId === serverId) ?? null;
  // Traycer comes back with every bot it had there, not only the first.
  if (server?.state === "removed") allowAgain(server);
  else if (work?.kind === "add") connect.add(work.request);
  else if (again !== null) allowAgain(again);
  else if (view !== null && view.discord !== null) {
    const { bot, botName, waitingId } = view.discord;
    connect.add({
      bot,
      botName,
      listed: undefined,
      server,
      rowId: waitingId,
      name: null,
      onAnswered: null,
    });
  } else if (view !== null) returnActions(view).again();
}
