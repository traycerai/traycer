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
import { attemptPhase } from "./connector-attempt-status";
import type { ListAttempt } from "./connector-list-parts";
import type { ConnectorListPage } from "./connector-settled-row";

interface DiscordEntryRow {
  readonly key: string;
  /** The server it is the row of, which a search finds it by. */
  readonly serverName: string | null;
  readonly needsThePerson: boolean;
  /** Null while no add or trip of this row's is under way or has failed. */
  readonly attempt: ListAttempt | null;
  readonly awaitsAdmin: boolean;
  readonly connected: boolean;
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
    ...(coming ? [comingRow(discord, page)] : []),
    ...discord.waits.map((wait) => ({
      key: `${DISCORD}:${wait.id}`,
      serverName: null,
      needsThePerson: true,
      attempt: null,
      awaitsAdmin: false,
      connected: false,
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
function workIn(
  { failed, trip }: DiscordListing,
  serverId: string | null,
  held: boolean,
) {
  if (trip?.serverId === serverId)
    return <DiscordTrip trip={trip} held={held} />;
  if (failed?.serverId === serverId)
    return <DiscordFailed {...failed} held={held} />;
  return null;
}

/** How the add or the trip of this row's stands. */
function attemptIn(
  { adding, failed, trip }: DiscordListing,
  serverId: string | null,
): ListAttempt | null {
  if (trip?.serverId === serverId) return attemptPhase(trip.view);
  if (failed?.serverId === serverId) return "failed";
  // An open trip says itself how its row stands.
  return trip === null && adding?.serverId === serverId ? "adding" : null;
}

function comingRow(
  discord: DiscordListing,
  page: ConnectorListPage,
): DiscordEntryRow {
  return {
    key: DISCORD,
    serverName: null,
    needsThePerson: true,
    attempt: attemptIn(discord, null),
    awaitsAdmin: false,
    connected: false,
    content: workIn(discord, null, page.held) ?? <DiscordComing />,
  };
}

function serverRow(
  server: DiscordServer,
  discord: DiscordListing,
  page: ConnectorListPage,
  coming: boolean,
): DiscordEntryRow {
  const { serverId } = server;
  const work = workIn(discord, serverId, page.held);
  const refused =
    discord.joined?.serverId === serverId && discord.joined.refused !== null;
  const arrived = !coming && discord.arrived === serverId;
  return {
    key: arrived ? DISCORD : `${DISCORD}:${serverId}`,
    serverName: server.name,
    needsThePerson:
      work !== null || server.state === "removed" || server.answersAsTraycer,
    attempt: attemptIn(discord, serverId),
    awaitsAdmin: false,
    // Green says that an add just went through.
    connected: work === null && !refused && discordStandsConnected(server),
    content: (
      <DiscordRowPart id={serverId}>
        {work ?? (
          <DiscordServerRow server={server} discord={discord} page={page} />
        )}
      </DiscordRowPart>
    ),
  };
}
