import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  TEAMS_OWN_APPS_USAGE_KEY,
  type TeamsConnection,
  type TeamsRequest,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  teamsUsage,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import {
  botCount,
  type ConnectorBots,
  type ConnectorListing,
} from "./connector-list-model";
import type { ConnectorTone } from "./connector-list-row";

/** A connection that has a row. Without one, Teams is a tile. */
export type TeamsRowConnection = Exclude<
  TeamsConnection,
  { state: "unavailable" | "not_connected" }
>;

/** How the connection stands, and what the person can do about it. */
export interface TeamsStanding {
  readonly tone: ConnectorTone;
  readonly line: string;
  /** What Copy request copies, for somebody else who has to act. */
  readonly request: {
    readonly request: TeamsRequest;
    readonly approved: boolean;
  } | null;
  /** Names the button, where the viewer's own sign-in is missing. */
  readonly signIn: string | null;
}

function teamsRowConnection(
  connection: TeamsConnection,
): TeamsRowConnection | null {
  return connection.state === "unavailable" ||
    connection.state === "not_connected"
    ? null
    : connection;
}

/** What decides this service's row. Null where the shared app or nothing does. */
export function ownTeamsConnection(
  teams: { readonly connection: TeamsConnection } | null,
  service: string | null,
): TeamsRowConnection | null {
  return teams === null || service !== "teams"
    ? null
    : teamsRowConnection(teams.connection);
}

/** The shared app works. A bot with an app of its own needs a new Connect. */
export function onlySharedTeams(
  teams: { readonly connection: TeamsConnection } | null,
  { key, standing }: ConnectorListing,
): boolean {
  return (
    key === "teams" &&
    standing === "connected" &&
    teams?.connection.state === "not_connected"
  );
}

/**
 * The list where bots' own apps decide how Teams stands. Nothing offers Teams
 * before its connection is read: a press would connect the shared app.
 */
export function ownAppsListings(
  listings: readonly ConnectorListing[],
  /** Null where Teams is the shared app's. */
  connection: TeamsConnection | "unread" | null,
): readonly ConnectorListing[] {
  return connection === "unread"
    ? listings.filter(({ key }) => key !== "teams")
    : listings;
}

/** Teams is left out of the list until its connection is read or has failed. */
export function teamsAwaited(read: {
  readonly connection: TeamsConnection | "unread" | null;
  readonly failed: boolean;
}): boolean {
  return read.connection === "unread" && !read.failed;
}

export interface TeamsBots {
  readonly bots: readonly ConnectorUsageBot[] | "unread";
  /** Bots that `bots` doesn't name. Null where the server doesn't count them. */
  readonly more: number | null;
}

const UNREAD: TeamsBots = { bots: "unread", more: null };

/** The bots in Teams, through the shared app or one of their own. Null while they are read. */
export function teamsBots(usage: ConnectorUsageRead): TeamsBots | null {
  if (usage === "loading") return null;
  return (usage && teamsUsage(usage)) ?? UNREAD;
}

/** What the bots' button of a Teams row counts and lists. */
export function teamsUse(
  environmentId: string | null,
  read: TeamsBots | null,
): ConnectorBots {
  if (environmentId === null || read === null) return null;
  return read.bots === "unread"
    ? "unread"
    : {
        environmentId,
        installKey: null,
        connectedBy: null,
        // Only a paused trigger waits for this, and Teams has none.
        connected: false,
        bots: read.bots,
        more: read.more ?? 0,
      };
}

/**
 * The shared app's bots while bots' own apps have no connection yet. Null
 * where no shared app is known.
 */
export function sharedTeamsBots(usage: ConnectorUsageRead): TeamsBots | null {
  if (usage === "loading") return null;
  const shared = usage?.installs.find(
    ({ provider, installKey }) =>
      provider === "teams" && installKey !== TEAMS_OWN_APPS_USAGE_KEY,
  );
  if (shared === undefined) return null;
  return shared.complete
    ? { bots: shared.bots, more: usage?.unnamedBots?.teams ?? null }
    : UNREAD;
}

export function noTeamsBots(read: TeamsBots | null): boolean {
  return read?.bots.length === 0 && read.more === 0;
}

type SignInMissing = Pick<
  Extract<TeamsConnection, { state: "sign_in" }>,
  "reason" | "name" | "request"
>;

/** `connected` is null until bots can be added at all. */
function signInStanding(
  missing: SignInMissing,
  connected: string | null,
): TeamsStanding {
  const { request } = missing;
  const ended = missing.reason === "ended";
  const line = ended
    ? signInEndedLine(missing.name)
    : approvedLine(missing, connected !== null);
  return {
    tone: ended ? "attention" : "asked",
    line: connected === null ? line : `${connected} · ${line}`,
    request: request === null ? null : { request, approved: !ended },
    signIn: request === null ? signInLabel(ended) : null,
  };
}

function signInLabel(ended: boolean): string {
  return ended ? "Sign in again" : "Sign in";
}

function signInEndedLine(name: string | null): string {
  return name === null ? "Sign-in ended" : `${name}'s sign-in ended`;
}

/** An administrator approved, and the sign-in after it is missing. */
function approvedLine({ name, request }: SignInMissing, full: boolean): string {
  const approved = full ? "Full access approved" : "Approved";
  return request === null && name === null
    ? approved
    : `${approved} · ${name ?? "An admin"} still has to sign in`;
}

export function teamsStanding(
  connection: TeamsRowConnection,
  bots: TeamsBots | null,
): TeamsStanding {
  switch (connection.state) {
    case "asked": {
      const { answer, request } = connection;
      const waiting =
        request === null || request.ask === "submit"
          ? "Waiting for approval"
          : "Waiting for a Global admin";
      return {
        tone: "asked",
        line: answer === "refused" ? "Request turned down" : waiting,
        request: request === null ? null : { request, approved: false },
        signIn: null,
      };
    }
    case "sign_in":
      return signInStanding(connection, null);
    case "connected": {
      const { organization, signIn, fullAsked } = connection;
      const connected = COPY.connected(organization);
      if (signIn !== null) return signInStanding(signIn, connected);
      if (fullAsked !== null)
        return {
          tone: "done",
          line: `${connected} · ${
            fullAsked.answer === "refused"
              ? "Full access turned down"
              : "Full access asked for"
          }`,
          request:
            fullAsked.request === null
              ? null
              : { request: fullAsked.request, approved: false },
          signIn: null,
        };
      return {
        tone: "done",
        line: noTeamsBots(bots) ? `${connected} · No bots yet` : connected,
        request: null,
        signIn: null,
      };
    }
  }
}

/** Whether Traycer can take its bots' apps out of Teams itself. */
function removesApps(connection: TeamsRowConnection): boolean {
  return (
    connection.state === "connected" &&
    connection.access === "full" &&
    connection.signIn === null
  );
}

/** What Disconnect does to the bots there. */
export function teamsDisconnectReach(
  connection: TeamsRowConnection | null,
  read: TeamsBots | null,
  /** The sentence of a service that has no words of its own. */
  everyBot: string | null,
): string | null {
  // Until bots can have apps of their own, only the shared app's bots stop.
  if (connection?.state !== "connected") return everyBot;
  const removes = removesApps(connection);
  if (read === null || read.bots === "unread")
    return whatEnds("Its bots", false, removes);
  const { bots, more } = read;
  const total = bots.length + (more ?? 0);
  if (total === 0) return everyBot;
  const names = namesInSentence(
    bots.map(({ title }) => title),
    more ?? 0,
  );
  return more === null
    ? [everyBot, `Among them: ${names}.`].filter(Boolean).join(" ")
    : whatEnds(names, total === 1, removes);
}

function whatEnds(who: string, one: boolean, removes: boolean): string {
  if (one)
    return removes
      ? `${who} leaves Teams. Added again, it starts with no teams.`
      : `${who} stops answering in Teams. Its app stays there until an admin deletes it.`;
  return removes
    ? `${who} leave Teams. Added again, they start with no teams.`
    : `${who} stop answering in Teams. Their apps stay there until an admin deletes them.`;
}

const NAMED_BOTS = 3;
// "Reviewer, Support and Release notes", without a comma before "and".
const botNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

function namesInSentence(names: readonly string[], more: number): string {
  const named = names.slice(0, NAMED_BOTS);
  const rest = names.length - named.length + more;
  return botNames.format([
    ...named,
    ...(rest > 0 ? [botCount(rest, named.length > 0)] : []),
  ]);
}
