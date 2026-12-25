import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import {
  useBotDiscordQuery,
  type DiscordRead,
} from "@/hooks/bot-connectors/use-bot-discord";
import {
  useDiscordConnect,
  type DiscordWork,
} from "@/hooks/bot-connectors/use-discord-connect";
import { useOpenLink } from "@/lib/links/open-link";
import {
  botInServer,
  discordRowState,
  waitingBot,
  type BotInDiscord,
  type DiscordPress,
  type DiscordRowFacts,
} from "./discord-row-model";
import type { DiscordRow } from "./discord-row";

/** The row of an add that the server has not answered yet. */
const NEW_ROW = "new";

/**
 * `absent`: a server that puts no bots into Discord servers. The older reads
 * then know the bot's one.
 */
type DiscordRowsRead =
  | { readonly kind: "loading" | "absent" | "answered" }
  | {
      readonly kind: "failed";
      readonly fetching: boolean;
      readonly retry: () => void;
    };

function rowsRead(query: UseQueryResult<DiscordRead>): DiscordRowsRead {
  const { data, isError, isFetching, refetch } = query;
  if (data === null) return { kind: "absent" };
  if (data !== undefined) return { kind: "answered" };
  return isError
    ? { kind: "failed", fetching: isFetching, retry: () => void refetch() }
    : { kind: "loading" };
}

export interface DiscordRows {
  readonly read: DiscordRowsRead;
  readonly rows: readonly DiscordRow[];
  /** The first add: asks which server only where there is one to choose. */
  readonly tile: { readonly busy: boolean; readonly onPress: () => void };
  /** "Which server?" */
  readonly picker: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    /** The connected servers that the bot has no row for. */
    readonly servers: readonly DiscordServer[];
    /** Null for a server that nobody has connected yet. */
    readonly onPick: (server: DiscordServer | null) => void;
  };
}

/** What a press or a trip is about: a row by its id, or the bot in a server. */
interface RowRef {
  readonly id: string;
  readonly serverId: string | null;
}

interface DiscordOwnTrip extends RowRef {
  readonly botName: string;
}

function refOf(work: DiscordWork): RowRef {
  if (work.kind === "remove") return { id: work.rowId, serverId: null };
  const { rowId, server } = work.request;
  return { id: rowId ?? NEW_ROW, serverId: server?.serverId ?? null };
}

function isRowOf(entry: BotInDiscord, { id, serverId }: RowRef): boolean {
  return (
    entry.id === id ||
    (serverId !== null && entry.server?.serverId === serverId)
  );
}

/** The bot's own trip to Discord's page, if the open one is. */
function tripOf(
  attempt: ReturnView | null,
  { taskId, botOwnerKey, botChatId }: ConnectorBotKey,
): DiscordOwnTrip | null {
  const trip = attempt?.discord ?? null;
  return trip !== null &&
    trip.bot.taskId === taskId &&
    trip.bot.botOwnerKey === botOwnerKey &&
    trip.bot.botChatId === botChatId
    ? { id: trip.waitingId, serverId: trip.serverId, botName: trip.botName }
    : null;
}

/** What the server's list has: it leaves out who is still at Discord's page. */
function listedIn(read: DiscordRead): readonly BotInDiscord[] {
  if (read === null) return [];
  return [
    ...read.servers.flatMap((server) =>
      server.bots.map((bot) => botInServer(server, bot)),
    ),
    ...read.waiting.filter((wait) => wait.for === "admin").map(waitingBot),
  ];
}

/** The row of a press or a trip that the list doesn't have. */
function draftOf(
  work: DiscordWork | null,
  trip: DiscordOwnTrip | null,
): BotInDiscord | null {
  if (work?.kind === "add") {
    const { botName, name, rowId, server } = work.request;
    return {
      id: rowId ?? NEW_ROW,
      server,
      name: name ?? botName,
      state:
        server === null
          ? { kind: "waiting", for: "person" }
          : { kind: "adding" },
    };
  }
  return trip === null
    ? null
    : {
        id: trip.id,
        server: null,
        name: trip.botName,
        state: { kind: "waiting", for: "person" },
      };
}

function pendingOf(
  work: DiscordWork | null,
  onTrip: boolean,
): DiscordRowFacts["pending"] {
  if (work === null || work.state === "failed") return null;
  if (work.kind === "remove") return "remove";
  if (work.state === "page") return onTrip ? null : "page";
  // Without a server, Discord's page is about to ask for one.
  return work.request.server === null ? "page" : "add";
}

/** One bot in Discord: a row for each server, and what its controls do. */
export function useDiscordRows(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly canEdit: boolean;
}): DiscordRows {
  const { bot, botName, canEdit } = args;
  const query = useBotDiscordQuery(bot);
  const read = query.data ?? null;
  const connect = useDiscordConnect(read?.environmentId ?? null);
  const openLink = useOpenLink();
  const [picking, setPicking] = useState(false);
  const { attempt, busy, work } = connect;
  const trip = tripOf(attempt, bot);
  const listed = listedIn(read);
  const unlisted = read === null ? null : draftOf(work, trip);
  const draft =
    unlisted === null ||
    listed.some((entry) =>
      isRowOf(entry, {
        id: unlisted.id,
        serverId: unlisted.server?.serverId ?? null,
      }),
    )
      ? null
      : unlisted;
  const entries = draft === null ? listed : [...listed, draft];

  const request = (entry: BotInDiscord, name: string | null) => ({
    bot,
    botName,
    server: entry.server,
    rowId: entry.id === NEW_ROW ? null : entry.id,
    name,
  });
  const addTo = (server: DiscordServer | null): void =>
    connect.add({ bot, botName, server, rowId: null, name: null });
  const press = (entry: BotInDiscord, pressed: DiscordPress): void => {
    const { state } = entry;
    if (pressed === "open") {
      if (state.kind === "live") void openLink(state.openUrl, "app", null);
      return;
    }
    if (
      pressed === "allow" &&
      entry.server !== null &&
      state.kind === "refused" &&
      state.refusal.kind === "needs_permission"
    ) {
      const { install } = state.refusal;
      const { id: rowId, server } = entry;
      connect.allow({ ...request(entry, null), server, rowId, install });
      return;
    }
    connect.add(request(entry, null));
  };
  const leave = async (entry: BotInDiscord): Promise<void> => {
    if (trip !== null && isRowOf(entry, trip)) await connect.endTrip();
    else if (entry === draft) connect.clear();
    else await connect.remove(bot, entry.id);
  };

  const firstLive = entries.find(({ state }) => state.kind === "live");
  const held = new Set(entries.map(({ server }) => server?.serverId));
  const servers = (read?.servers ?? []).filter(
    ({ serverId, state }) => state === "connected" && !held.has(serverId),
  );
  return {
    read: rowsRead(query),
    rows: entries.map((entry) => {
      const mine = work !== null && isRowOf(entry, refOf(work)) ? work : null;
      const onTrip = trip !== null && isRowOf(entry, trip);
      return {
        id: entry.id,
        state: discordRowState({
          entry,
          canEdit,
          pending: pendingOf(mine, onTrip),
          failed: mine?.state === "failed" ? mine.kind : null,
          attempt: onTrip ? attempt : null,
        }),
        name: entry.name,
        server: entry.server?.name ?? null,
        hears:
          entry.state.kind === "live"
            ? {
                installKey: entry.state.installKey,
                mentionsOnly: read?.readsAllMessages === false,
                first: entry === firstLive,
              }
            : null,
        busy,
        press: (pressed) => press(entry, pressed),
        addAs: (name) => connect.add(request(entry, name)),
        leave: () => void leave(entry),
        anotherServer: () => {
          if (servers.length === 0) addTo(null);
          else setPicking(true);
        },
        remove: () => connect.remove(bot, entry.id),
      };
    }),
    tile: {
      busy,
      onPress: () => {
        if (servers.length > 1) setPicking(true);
        else addTo(servers.at(0) ?? null);
      },
    },
    picker: {
      open: picking,
      onOpenChange: setPicking,
      servers,
      onPick: addTo,
    },
  };
}
