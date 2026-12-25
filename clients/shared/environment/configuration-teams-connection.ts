import {
  teamsConnectionResponseReaderSchema,
  type TeamsConnection,
  type TeamsConnectionAction,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  EnvironmentCloudError,
  environmentPath,
  parseSettings,
  sendSettings,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "./environment-cloud";

function connectionPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/connector-installs/teams/connection`;
}

/** Where bots' own Teams apps live. A server without them has no such read. */
export async function readTeamsConnection(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<TeamsConnection> {
  const answer = await sendSettings(
    cloud,
    "GET",
    connectionPath(environmentId),
    null,
  );
  if (answer.status === 404) return { state: "unavailable" };
  return parseSettings(answer, teamsConnectionResponseReaderSchema).teams;
}

/** Answers the connection as the change leaves it. */
export async function changeTeamsConnection(
  cloud: EnvironmentCloud,
  environmentId: string,
  change: TeamsConnectionAction,
): Promise<TeamsConnection> {
  const answer = await sendSettings(
    cloud,
    "POST",
    connectionPath(environmentId),
    change,
  );
  if (!cloud.onOriginSignIn())
    throw new EnvironmentCloudError("no_response", SETTINGS_REFUSED_MESSAGE);
  return parseSettings(answer, teamsConnectionResponseReaderSchema).teams;
}
