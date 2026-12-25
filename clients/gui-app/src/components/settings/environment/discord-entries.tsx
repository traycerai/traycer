import type { ReactNode } from "react";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import {
  DiscordComing,
  DiscordFailed,
  DiscordRowPart,
  DiscordServerRow,
  DiscordTrip,
  DiscordWaitRow,
} from "./discord-connection-row";
import {
  DISCORD,
  discordStandsConnected,
  type DiscordListing,
} from "./discord-connection-model";
import type { ConnectorListPage } from "./connector-settled-row";

interface DiscordEntryRow {
  readonly key: string;
  readonly needsThePerson: boolean;
  readonly connecting: boolean;
  readonly connected: boolean;
  readonly attempted: boolean;
  readonly content: ReactNode;
}

/** Discord's rows, the server that is being added first. */
export function discordEntryRows(
  discord: DiscordListing,
  page: ConnectorListPage,
): readonly DiscordEntryRow[] {
  const { adding, failed, joined, trip } = discord;
  const coming = (trip ?? adding ?? failed)?.serverId === null;
  const servers = discord.servers.toSorted(
    (first, second) =>
      Number(second.serverId === joined?.serverId) -
      Number(first.serverId === joined?.serverId),
  );
  return [
    ...(coming ? [comingRow(discord)] : []),
    ...discord.waits.map((wait) => ({
      key: `${DISCORD}:${wait.id}`,
      needsThePerson: true,
      connecting: false,
      connected: false,
      attempted: false,
      content: (
        <DiscordRowPart id={wait.id}>
          <DiscordWaitRow wait={wait} discord={discord} page={page} />
        </DiscordRowPart>
      ),
    })),
    ...servers.map((server) => serverRow(server, discord, page, coming)),
  ];
}

/** What an add or a trip shows in its row, or null once that is over. */
function workIn({ failed, trip }: DiscordListing, serverId: string | null) {
  if (trip?.serverId === serverId) return <DiscordTrip trip={trip} />;
  if (failed?.serverId === serverId) return <DiscordFailed {...failed} />;
  return null;
}

/** Whether an add or a trip of this row's is still open. */
function connecting(discord: DiscordListing, serverId: string | null): boolean {
  const { adding, trip } = discord;
  return trip === null
    ? adding?.serverId === serverId
    : trip.serverId === serverId && trip.view.state.kind !== "failed";
}

function comingRow(discord: DiscordListing): DiscordEntryRow {
  return {
    key: DISCORD,
    needsThePerson: true,
    connecting: connecting(discord, null),
    connected: false,
    attempted: true,
    content: workIn(discord, null) ?? <DiscordComing />,
  };
}

function serverRow(
  server: DiscordServer,
  discord: DiscordListing,
  page: ConnectorListPage,
  coming: boolean,
): DiscordEntryRow {
  const { serverId } = server;
  const work = workIn(discord, serverId);
  const inTouch = connecting(discord, serverId);
  const refused =
    discord.joined?.serverId === serverId && discord.joined.refused !== null;
  const arrived = !coming && discord.arrived === serverId;
  return {
    key: arrived ? DISCORD : `${DISCORD}:${serverId}`,
    needsThePerson:
      work !== null || server.state === "removed" || server.answersAsTraycer,
    connecting: inTouch,
    // Green says that an add just went through.
    connected: work === null && !refused && discordStandsConnected(server),
    attempted: inTouch,
    content: (
      <DiscordRowPart id={serverId}>
        {work ?? (
          <DiscordServerRow server={server} discord={discord} page={page} />
        )}
      </DiscordRowPart>
    ),
  };
}
