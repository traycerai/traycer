import {
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStartBodySchema,
  environmentConnectorsResponseReaderSchema,
  sentryConnectorInstallStartResponseReaderSchema,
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

const CONNECT_FAILED = "Couldn't connect. Try again.";

/** Slack or Sentry start, fenced to the snapshot from the combined read. */
export async function startConfigurationConnectorInstall(
  cloud: EnvironmentCloud,
  environmentId: string,
  provider: "slack" | "sentry",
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
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  return parseSettings(
    answer,
    provider === "slack"
      ? slackConnectorInstallStartResponseReaderSchema
      : sentryConnectorInstallStartResponseReaderSchema,
  );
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
