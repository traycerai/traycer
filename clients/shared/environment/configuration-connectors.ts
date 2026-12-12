import {
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStartBodySchema,
  connectorServiceDisconnectBodySchema,
  connectorServiceDisconnectResponseReaderSchema,
  environmentConnectorsResponseReaderSchema,
  sentryConnectorInstallStartResponseReaderSchema,
  slackConnectorInstallStartResponseReaderSchema,
  type ConnectorInstallListResponse,
  type ConnectorInstallProvidersResponse,
  type ConnectorServiceActionSnapshot,
  type ConnectorServiceDisconnectResponse,
  type EnvironmentConnectorsResponse,
  type SentryConnectorInstallStartResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  parseSettings,
  sendSettings,
  type EnvironmentAnswer,
  type EnvironmentCloud,
} from "./environment-cloud";

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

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

async function postInstallStart(
  cloud: EnvironmentCloud,
  environmentId: string,
  provider: "slack" | "sentry",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<EnvironmentAnswer> {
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
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  return answer;
}

/** Slack start. The answer is the https page to open. */
export async function startConfigurationConnectorInstall(
  cloud: EnvironmentCloud,
  environmentId: string,
  provider: "slack",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<{ readonly url: string }> {
  return parseSettings(
    await postInstallStart(cloud, environmentId, provider, actionSnapshot),
    slackConnectorInstallStartResponseReaderSchema,
  );
}

/** Sentry start: the consent page to open, or already connected with nothing to open. */
export async function startSentryConnectorInstall(
  cloud: EnvironmentCloud,
  environmentId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<SentryConnectorInstallStartResponse> {
  return parseSettings(
    await postInstallStart(cloud, environmentId, "sentry", actionSnapshot),
    sentryConnectorInstallStartResponseReaderSchema,
  );
}

/**
 * One authn transaction removes every part this row owns.
 * GitHub's action removes tools only.
 */
export async function disconnectConfigurationConnectorService(
  cloud: EnvironmentCloud,
  environmentId: string,
  catalogueId: "slack" | "sentry" | "github",
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<ConnectorServiceDisconnectResponse> {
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
    throw new EnvironmentCloudError("invalid", DISCONNECT_FAILED);
  }
  return parseSettings(answer, connectorServiceDisconnectResponseReaderSchema);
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
