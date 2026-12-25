import { useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import {
  useBotDiscordQuery,
  type DiscordRead,
} from "@/hooks/bot-connectors/use-bot-discord";
import {
  useDiscordConnect,
  type DiscordConnect,
  type DiscordWork,
} from "@/hooks/bot-connectors/use-discord-connect";
import { useOpenLink } from "@/lib/links/open-link";
import {
  botInServer,
  discordRowState,
  waitingBot,
  type BotInDiscord,
  type DiscordPress,
} from "./discord-row-model";
import type { DiscordRow } from "./discord-row";

/** The row of an add that the server has not answered yet. */
const NEW_ROW = "new";

export interface DiscordRows {
  /** False on a server that puts no bots into Discord servers. */
  readonly known: boolean;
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

function isWorkOn(work: DiscordWork | null, entry: BotInDiscord): boolean {
  if (work === null) return false;
  if (work.kind === "remove") return work.rowId === entry.id;
  const { rowId, server } = work.request;
  if (rowId !== null) return rowId === entry.id;
  return server === null
    ? entry.state.kind === "waiting" && entry.state.for === "person"
    : server.serverId === entry.server?.serverId;
}

/** The row of a press that the list does not show yet. */
function draftOf(work: DiscordWork | null): BotInDiscord | null {
  if (work?.kind !== "add") return null;
  const { botName, name, rowId, server } = work.request;
  // The list has a row that is tried again, and says itself where it went.
  if (work.state === "sending" && rowId !== null) return null;
  return {
    id: rowId ?? NEW_ROW,
    server,
    name: name ?? botName,
    state:
      server === null ? { kind: "waiting", for: "person" } : { kind: "adding" },
  };
}

function entriesOf(
  read: DiscordRead,
  { givenUp, work }: DiscordConnect,
): readonly BotInDiscord[] {
  if (read === null) return [];
  const listed = [
    ...read.servers.flatMap((server) =>
      server.bots.map((bot) => botInServer(server, bot)),
    ),
    ...read.waiting
      .filter((wait) => wait.for === "admin" || !givenUp.has(wait.id))
      .map(waitingBot),
  ];
  const draft = draftOf(work);
  return draft === null || listed.some((entry) => isWorkOn(work, entry))
    ? listed
    : [...listed, draft];
}

/** Which row the open trip belongs to, also after the app was started again. */
function tripRow(
  entries: readonly BotInDiscord[],
  attempt: ReturnView | null,
): string | null {
  if (attempt === null) return null;
  if (attempt.discordWaitingId !== null) return attempt.discordWaitingId;
  const waits = entries.filter(
    ({ state }) => state.kind === "waiting" && state.for === "person",
  );
  return waits.length === 1 ? waits[0].id : null;
}

/** One bot in Discord: a row for each server, and what its controls do. */
export function useDiscordRows(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly canEdit: boolean;
}): DiscordRows {
  const { bot, botName, canEdit } = args;
  const read = useBotDiscordQuery(bot).data ?? null;
  const connect = useDiscordConnect(read?.environmentId ?? null);
  const openLink = useOpenLink();
  const [picking, setPicking] = useState(false);
  const { attempt, busy, work } = connect;
  const entries = entriesOf(read, connect);
  const trip = tripRow(entries, attempt);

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
      state.kind === "refused" &&
      state.refusal.kind === "needs_permission"
    ) {
      const { install } = state.refusal;
      connect.allow({ ...request(entry, null), rowId: entry.id, install });
      return;
    }
    connect.add(request(entry, null));
  };
  const leave = async (entry: BotInDiscord): Promise<void> => {
    if (entry.id === trip && !(await connect.endTrip())) return;
    const { kind } = entry.state;
    if (entry.id !== NEW_ROW && (kind === "waiting" || kind === "refused"))
      await connect.remove(bot, entry.id);
    else connect.clear();
  };

  const held = new Set(entries.map(({ server }) => server?.serverId));
  const servers = (read?.servers ?? []).filter(
    ({ serverId, state }) => state === "connected" && !held.has(serverId),
  );
  return {
    known: read !== null,
    rows: entries.map((entry) => {
      const mine = isWorkOn(work, entry) || entry.id === NEW_ROW ? work : null;
      return {
        id: entry.id,
        state: discordRowState({
          entry,
          canEdit,
          pending: mine?.state === "sending" ? mine.kind : null,
          failed: mine?.state === "failed" ? mine.kind : null,
          attempt: entry.id === trip ? attempt : null,
        }),
        name: entry.name,
        server: entry.server?.name ?? null,
        live: entry.state.kind === "live",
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
