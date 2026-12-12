import {
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStartBodySchema,
  connectorInstallStartResponseReaderSchema,
  connectorServiceDisconnectBodySchema,
  connectorServiceDisconnectResponseReaderSchema,
  environmentConnectorsResponseReaderSchema,
  slackConnectorInstallStartResponseReaderSchema,
  type ConnectorInstallListResponse,
  type ConnectorInstallProvidersResponse,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorsResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

const DIRECT_AUTHORIZATION_ORIGINS = {
  slack: "https://slack.com",
  linear: "https://linear.app",
  gitlab: "https://gitlab.com",
  jira: "https://auth.atlassian.com",
  pagerduty: "https://identity.pagerduty.com",
  discord: "https://discord.com",
  teams: "https://login.microsoftonline.com",
} as const;

export type DirectStartProvider = keyof typeof DIRECT_AUTHORIZATION_ORIGINS;
export type DirectDisconnectCatalogue =
  | "slack"
  | "sentry"
  | "github"
  | "linear"
  | "gitlab"
  | "atlassian"
  | "pagerduty"
  | "discord"
  | "teams";

export function isDirectStartProvider(
  provider: string,
): provider is DirectStartProvider {
  return Object.hasOwn(DIRECT_AUTHORIZATION_ORIGINS, provider);
}

/**
 * A guarded service write the server refused because the snapshot it carried
 * is no longer the current one. Its kind and message are the generic refusal
 * every caller already shows; only a caller that must refresh the read it
 * fenced against tells this apart.
 */
export class ConnectorRevisionConflictError extends EnvironmentCloudError {
  constructor(message: string) {
    super("invalid", message);
    this.name = "ConnectorRevisionConflictError";
  }
}

/** The unified connector status is scoped to the viewer's environment. */
export async function listConfigurationConnectors(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentConnectorsResponse> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/connector-services`,
    null,
  );
  if (
    answer.status === 404 &&
    errorBodyCode(answer.body) === "environment_not_found"
  ) {
    throw new EnvironmentCloudError(
      "not_readable",
      "Could not read connectors.",
    );
  }
  const response = parseSettings(
    answer,
    environmentConnectorsResponseReaderSchema,
  );
  if (
    response.connectors.some((connector) =>
      connector.events?.installs.some(
        (install) => install.environmentId !== environmentId,
      ),
    )
  ) {
    throw new EnvironmentCloudError("invalid", "Could not read connectors.");
  }
  return response;
}

/** Start an enabled direct install and validate its authorization destination. */
export async function startConfigurationConnectorInstall(
  cloud: EnvironmentCloud,
  environmentId: string,
  provider: DirectStartProvider,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<{ readonly url: string }> {
  const body = connectorInstallStartBodySchema.safeParse({ actionSnapshot });
  if (!body.success) {
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-installs/${provider}/start`,
    body.data,
  );
  if (!cloud.onOriginSignIn()) {
    throw new EnvironmentCloudError(
      "no_response",
      "Could not connect this connector.",
    );
  }
  if (
    answer.status === 409 &&
    errorBodyCode(answer.body) === "revision_conflict"
  ) {
    throw new ConnectorRevisionConflictError(CONNECT_FAILED);
  }
  if (provider === "slack") {
    return parseSettings(
      answer,
      slackConnectorInstallStartResponseReaderSchema,
    );
  }
  const parsed = parseSettings(
    answer,
    connectorInstallStartResponseReaderSchema,
  );
  if (new URL(parsed.url).origin !== DIRECT_AUTHORIZATION_ORIGINS[provider]) {
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  return parsed;
}

/**
 * One authn transaction removes every part this row owns.
 * GitHub's action removes tools only.
 */
export async function disconnectConfigurationConnectorService(
  cloud: EnvironmentCloud,
  environmentId: string,
  catalogueId: DirectDisconnectCatalogue,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<void> {
  const body = connectorServiceDisconnectBodySchema.safeParse({
    actionSnapshot,
  });
  if (!body.success) {
    throw new EnvironmentCloudError("invalid", DISCONNECT_FAILED);
  }
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-services/${encodeURIComponent(catalogueId)}/disconnect`,
    body.data,
  );
  if (!cloud.onOriginSignIn()) {
    throw new EnvironmentCloudError(
      "no_response",
      "Could not disconnect this connector.",
    );
  }
  if (
    answer.status === 409 &&
    errorBodyCode(answer.body) === "revision_conflict"
  ) {
    throw new ConnectorRevisionConflictError(DISCONNECT_FAILED);
  }
  parseSettings(answer, connectorServiceDisconnectResponseReaderSchema);
}

/** Direct installs are scoped to the environment and do not change the MCP list. */
export async function listConfigurationConnectorInstalls(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ConnectorInstallListResponse> {
  const response = parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/connector-installs`,
      null,
    ),
    connectorInstallListResponseReaderSchema,
  );
  if (
    response.installs.some((install) => install.environmentId !== environmentId)
  ) {
    throw new EnvironmentCloudError("invalid", "Could not read connectors.");
  }
  return response;
}

export async function listConfigurationConnectorProviders(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ConnectorInstallProvidersResponse> {
  return parseSettings(
    await sendSettings(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/connector-install-providers`,
      null,
    ),
    connectorInstallProvidersResponseReaderSchema,
  );
}
