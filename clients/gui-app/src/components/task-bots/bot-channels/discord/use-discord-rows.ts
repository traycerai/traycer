import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import { attemptPhase } from "@/components/settings/environment/connector-attempt-status";
import {
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import {
  useBotDiscordQuery,
  useMayRemoveDiscordBot,
  type DiscordRead,
} from "@/hooks/bot-connectors/use-bot-discord";
import {
  useDiscordConnect,
  type DiscordWork,
} from "@/hooks/bot-connectors/use-discord-connect";
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useOpenLink } from "@/lib/links/open-link";
import {
  useBotRenameStore,
  useRecentBotRename,
} from "@/stores/task-bots/bot-rename-store";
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

/** A read that failed stays so while it is tried again. */
export function discordRowsRead(
  query: UseQueryResult<DiscordRead>,
): DiscordRowsRead {
  const { data, isFetched, isFetching, refetch } = query;
  if (data === null) return { kind: "absent" };
  if (data !== undefined) return { kind: "answered" };
  return isFetched
    ? { kind: "failed", fetching: isFetching, retry: () => void refetch() }
    : { kind: "loading" };
}

export interface DiscordRows {
  readonly reading: boolean;
  readonly read: DiscordRowsRead;
  readonly rows: readonly DiscordRow[];
  /** The first add: asks which server only where there is one to choose. */
  readonly tile: { readonly busy: boolean; readonly onPress: () => void };
  /** "Which server?" */
  readonly picker: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    /** What it was opened from, where that goes away with the press. */
    readonly returnFocusTo: HTMLElement | null;
    /** The connected servers that the bot has no row for. */
    readonly servers: readonly DiscordServer[];
    /** Null where the person picks the server on Discord's page. */
    readonly onPick: (
      server: Pick<DiscordServer, "serverId" | "name"> | null,
    ) => void;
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
      canEdit: true,
      installKey: null,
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
        canEdit: true,
        installKey: null,
        id: trip.id,
        server: null,
        name: trip.botName,
        state: { kind: "waiting", for: "person" },
      };
}

/** A gateway reconnect alone must not take over another server's chat line. */
function skipChatLine({ state }: BotInDiscord, active: boolean): boolean {
  if (state.kind === "lost") return true;
  return state.kind === "live" && state.reconnectingSince !== null && !active;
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
  const mayRemove = useMayRemoveDiscordBot(bot);
  const rename = useRecentBotRename(bot.taskId, bot.botChatId);
  const namedSince = useBotRenameStore((state) => state.namedSince);
  const noteRowName = useBotRenameStore((state) => state.noteRowName);
  const read = query.data ?? null;
  const environmentId = read?.environmentId ?? null;
  const services = useConnectorServices(environmentId);
  const page = useDiscordPage(environmentId, services);
  const connect = useDiscordConnect(environmentId, page);
  const openLink = useOpenLink();
  const [picking, setPicking] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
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

  const editable = (entry: BotInDiscord) =>
    canEdit && entry.canEdit && !query.isError;
  const workOn = (entry: BotInDiscord): DiscordWork | null =>
    work !== null && isRowOf(entry, refOf(work)) ? work : null;
  /** The name that the row's last add asked for. */
  const askedName = (entry: BotInDiscord): string | null => {
    const mine = workOn(entry);
    return mine?.kind === "add" ? mine.request.name : null;
  };
  const request = (entry: BotInDiscord, name: string | null) => ({
    bot,
    botName,
    listed: undefined,
    server: entry.server,
    rowId: entry.id === NEW_ROW ? null : entry.id,
    name,
    onAnswered: null,
  });
  const newName = (entry: BotInDiscord): string | null =>
    rename === null || namedSince.get(entry.id) === rename
      ? null
      : normalizeConnectorMentionName(rename.title);
  /** A bot keeps the name it was given in a server. */
  const again = (entry: BotInDiscord) =>
    request(
      entry,
      askedName(entry) ?? (entry.name === botName ? null : entry.name),
    );
  const addTo = (
    server: Pick<DiscordServer, "serverId" | "name"> | null,
  ): void =>
    connect.add({
      bot,
      botName,
      listed: undefined,
      server,
      rowId: null,
      name: null,
      onAnswered: null,
    });
  const press = (entry: BotInDiscord, pressed: DiscordPress): void => {
    const { state } = entry;
    if (pressed === "open") {
      if (state.kind === "live") void openLink(state.openUrl, "service", null);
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
      connect.allow({ ...again(entry), server, rowId, install });
      return;
    }
    // A trip that another surface began has its server's id and no name, so it
    // starts again as it was.
    if (
      entry.server === null &&
      attempt !== null &&
      attemptPhase(attempt) === "failed" &&
      trip !== null &&
      trip.serverId !== null &&
      isRowOf(entry, trip)
    ) {
      returnActions(attempt).again();
      return;
    }
    connect.add(again(entry));
  };
  const leave = async (entry: BotInDiscord): Promise<boolean> => {
    if (trip !== null && isRowOf(entry, trip)) return connect.endTrip();
    if (entry !== draft) return connect.remove(bot, entry.id);
    connect.clear();
    return true;
  };

  // Traycer hears nothing of a server that it has lost the connection to.
  const hearing = entries.flatMap(({ id, state }) =>
    state.kind === "live" && state.reconnectingSince === null
      ? [{ id, installKey: state.installKey }]
      : [],
  );
  const held = new Set(entries.map(({ server }) => server?.serverId));
  const servers = (read?.servers ?? []).filter(
    ({ serverId, state }) => state === "connected" && !held.has(serverId),
  );
  return {
    reading: query.isFetching || query.isPending,
    read: discordRowsRead(query),
    rows: entries.map((entry) => {
      const mine = workOn(entry);
      const onTrip = trip !== null && isRowOf(entry, trip);
      const pending = pendingOf(mine, onTrip);
      const state = discordRowState({
        entry,
        canEdit: editable(entry),
        pending,
        failed: mine?.state === "failed" ? mine.kind : null,
        askedName: askedName(entry),
        newName: newName(entry),
        attempt: onTrip ? attempt : null,
      });
      const heard = hearing.find(({ id }) => id === entry.id);
      return {
        id: entry.id,
        state,
        skipChatLine: skipChatLine(entry, mine !== null || onTrip),
        name: entry.name,
        server: entry.server?.name ?? null,
        serverId: entry.server?.serverId ?? null,
        installKey: entry.installKey,
        hears:
          heard === undefined || pending === "remove"
            ? null
            : {
                installKey: heard.installKey,
                mentionsOnly: read?.readsAllMessages === false,
                first: heard === hearing[0],
              },
        asksAdmin:
          state.asksAdmin && read !== null
            ? {
                environmentId: read.environmentId,
                waitingId: entry.id,
                botName: entry.name,
              }
            : null,
        busy,
        press: (pressed) => press(entry, pressed),
        addAs: (name) => {
          if (rename !== null) noteRowName(entry.id, rename);
          connect.add(request(entry, name));
        },
        leave: () => leave(entry),
        anotherServer: (menu) => {
          if (servers.length === 0) {
            addTo(null);
            return;
          }
          setOpener(menu);
          setPicking(true);
        },
        remove: () =>
          editable(entry) && mayRemove(entry.id)
            ? connect.remove(bot, entry.id)
            : Promise.resolve(false),
      };
    }),
    tile: {
      busy,
      onPress: () => {
        if (servers.length <= 1) {
          addTo(servers.at(0) ?? null);
          return;
        }
        setOpener(null);
        setPicking(true);
      },
    },
    picker: {
      open: picking,
      onOpenChange: setPicking,
      returnFocusTo: opener,
      servers,
      onPick: addTo,
    },
  };
}
