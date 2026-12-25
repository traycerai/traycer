import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type {
  TeamsConnection,
  TeamsRequest,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  teamsUsageBots,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import type { ConnectorListing } from "./connector-list-model";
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

/**
 * The list where bots' own apps decide how Teams stands. Nothing offers Teams
 * before its connection is read: a press would connect the shared app.
 */
export function ownAppsListings(
  listings: readonly ConnectorListing[],
  /** Null where Teams is the shared app's. */
  connection: TeamsConnection | "unread" | null,
): readonly ConnectorListing[] {
  if (connection === null) return listings;
  return listings.flatMap((listing) => {
    if (listing.key !== "teams") return [listing];
    if (connection === "unread") return [];
    // The shared app keeps its bots, and new ones still need this connection.
    return connection.state === "not_connected" &&
      listing.standing === "connected"
      ? [{ ...listing, standing: "unfinished" }]
      : [listing];
  });
}

/** "unread" when they couldn't be read. Null while they are. */
type TeamsBots = readonly ConnectorUsageBot[] | "unread" | null;

/** The bots in Teams, through the shared app or one of their own. */
export function teamsBots(usage: ConnectorUsageRead): TeamsBots {
  if (usage === "loading") return null;
  return (usage && teamsUsageBots(usage)) ?? "unread";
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
  bots: TeamsBots,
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
        line:
          Array.isArray(bots) && bots.length === 0
            ? `${connected} · No bots yet`
            : connected,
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

/** What Disconnect does to the bots there. Null where there are none. */
export function teamsDisconnectReach(
  connection: TeamsRowConnection | null,
  bots: TeamsBots,
): string | null {
  if (connection === null) return null;
  const names =
    bots === null || bots === "unread" ? null : bots.map(({ title }) => title);
  if (names?.length === 0) return null;
  const who = names === null ? "Its bots" : namesInSentence(names);
  if (names?.length === 1)
    return removesApps(connection)
      ? `${who} leaves Teams. Added again, it starts with no teams.`
      : `${who} stops answering in Teams. Its app stays there until an admin deletes it.`;
  return removesApps(connection)
    ? `${who} leave Teams. Added again, they start with no teams.`
    : `${who} stop answering in Teams. Their apps stay there until an admin deletes them.`;
}

const NAMED_BOTS = 3;
// "Reviewer, Support and Release notes", without a comma before "and".
const botNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

function namesInSentence(names: readonly string[]): string {
  const more = names.length - NAMED_BOTS;
  return botNames.format([
    ...names.slice(0, NAMED_BOTS),
    ...(more > 0 ? [`${more} more ${more === 1 ? "bot" : "bots"}`] : []),
  ]);
}
