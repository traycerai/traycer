import { useState } from "react";
import type {
  DiscordBot,
  DiscordServer,
} from "@traycer/protocol/environment/connector-discord-bots";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import {
  botInServer,
  discordRowState,
} from "@/components/task-bots/bot-channels/discord/discord-row-model";
import { useDiscordServersQuery } from "@/hooks/bot-connectors/use-bot-discord";
import {
  useDiscordConnect,
  type DiscordConnect,
} from "@/hooks/bot-connectors/use-discord-connect";
import { useDiscordDisconnect } from "@/hooks/bot-connectors/use-discord-disconnect";
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import { openNewEpic } from "@/lib/commands/actions/new-epic";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { returnActions, type ReturnView } from "./connector-return-broker";
import type { ConnectorListPage } from "./connector-settled-row";
import {
  botAnswersIn,
  type DiscordListing,
  type DiscordPickedBot,
} from "./discord-connection-model";

const ADD_FAILED = "Couldn't add it. Try again.";

/** The bot this visit added last, and the servers that already had it. */
interface LastAdd {
  readonly bot: DiscordPickedBot;
  readonly before: readonly string[];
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
  }).status.text;
}

/** The server that the last add ended in, whether or not Discord took the bot. */
function joinedServer(
  servers: readonly DiscordServer[],
  last: LastAdd | null,
): DiscordListing["joined"] {
  if (last === null) return null;
  const { bot, before } = last;
  for (const server of servers) {
    const { serverId } = server;
    const entry = entryOf(server, bot);
    if (entry === undefined || before.includes(serverId)) continue;
    if (entry.state === "adding" && entry.refusal !== null)
      return { serverId, bot, refused: discordRefusal(server, entry) };
    if (botAnswersIn(entry)) return { serverId, bot, refused: null };
  }
  return null;
}

/**
 * Discord's part of the Connectors list. Null until its servers are read, and
 * on a server that puts no bots into Discord servers.
 */
export function useDiscordListing(
  page: ConnectorListPage,
  services: ConnectorServicesResult,
): DiscordListing | null {
  const { environmentId, canEdit, onIssue } = page;
  const read = useDiscordServersQuery(environmentId);
  const discordPage = useDiscordPage(environmentId, services);
  const connect = useDiscordConnect(environmentId, discordPage);
  const disconnecting = useDiscordDisconnect(environmentId);
  const list = read.data ?? null;
  const bots = useEditableBots(environmentId ?? "", canEdit && list !== null);
  const [picking, setPicking] = useState<{
    readonly serverId: string | null;
  } | null>(null);
  const [last, setLast] = useState<LastAdd | null>(null);
  /** The server whose page is open to let Traycer in again, for no one bot. */
  const [again, setAgain] = useState<DiscordServer | null>(null);
  /** The install that a disconnect still waits for Discord on. */
  const [leaving, setLeaving] = useState<string | null>(null);
  if (list === null || environmentId === null) return null;
  const { servers } = list;
  // Discord has let go of it. A server that comes back keeps its install.
  if (
    leaving !== null &&
    !servers.some(({ install }) => install.installKey === leaving)
  )
    setLeaving(null);

  const refuse = (line: string): void => onIssue({ kind: "refused", line });
  const addBot = (serverId: string | null): void => {
    onIssue(null);
    if (bots.isError) {
      refuse("Couldn't load bots. Try again.");
      void bots.refetch();
      return;
    }
    setPicking({ serverId });
  };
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
        else void read.refetch();
      },
    });
  };
  const target = servers.find(({ serverId }) => serverId === picking?.serverId);
  return {
    servers,
    waits: list.waiting.filter((wait) => wait.for === "admin"),
    ...openWork({
      connect,
      again,
      servers,
      allowAgain,
      startedOver: () => setAgain(null),
    }),
    joined: joinedServer(servers, last),
    busy: connect.busy || disconnecting.isPending,
    addBot,
    allowAgain,
    cancelWait: (wait) => void connect.remove(wait, wait.id),
    leaving,
    disconnect: async ({ install }) => {
      onIssue(null);
      const state = await disconnecting
        .mutateAsync({ environmentId, installs: [install] })
        .catch(() => refuse("Couldn't disconnect. Try again."));
      if (state === "ending") setLeaving(install.installKey);
    },
    picker: {
      open: picking !== null && bots.data !== undefined,
      onOpenChange: (open) => {
        if (!open) setPicking(null);
      },
      bots: (bots.data ?? []).filter(
        (bot) => target === undefined || !answersIn(target, bot),
      ),
      onPick: (bot) => {
        setAgain(null);
        setLast({
          bot,
          before: servers
            .filter((server) => answersIn(server, bot))
            .map(({ serverId }) => serverId),
        });
        const { taskId, botOwnerKey, botChatId, title } = bot;
        connect.add({
          bot: { taskId, botOwnerKey, botChatId },
          botName: title,
          server: target ?? null,
          rowId: null,
          name: null,
        });
      },
      onNewBot: () => {
        closeSystemOverlay();
        openNewEpic();
      },
    },
  };
}

interface WorkFacts {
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
  const serverId = view.discord?.serverId ?? begun;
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
    connect.add({ bot, botName, server, rowId: waitingId, name: null });
  } else if (view !== null) returnActions(view).again();
}
