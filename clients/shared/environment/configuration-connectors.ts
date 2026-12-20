import {
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStartBodySchema,
  connectorInstallStartResponseReaderSchema,
  connectorServiceDisconnectBodySchema,
  connectorServiceDisconnectResponseReaderSchema,
  environmentConnectorsResponseReaderSchema,
  GITHUB_CONNECT_CAPABILITY,
  githubAppStartResponseReaderSchema,
  githubConnectorAccountSchema,
  githubConnectorInstallStartBodySchema,
  githubPersonLinkStartBodySchema,
  githubPersonUnlinkBodySchema,
  githubPersonUnlinkResponseReaderSchema,
  githubPressCancelBodySchema,
  githubPressIdSchema,
  githubPressRefusalBodyReaderSchema,
  githubPressResponseReaderSchema,
  githubPressStatusBodySchema,
  githubConnectorDisconnectBodySchema,
  githubConnectorDisconnectResponseReaderSchema,
  slackConnectorInstallStartResponseReaderSchema,
  type ConnectorInstallListResponse,
  type ConnectorInstallProvidersResponse,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorsResponse,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
  type GithubAppStartResponse,
  type GithubPressResponse,
} from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  isSuccess,
  parseSettings,
  postSettingsWithCapabilities,
  readSettings,
  sendSettings,
  SETTINGS_REFUSED_MESSAGE,
  settingsRefusal,
  type EnvironmentAnswer,
  type EnvironmentCloud,
  type EnvironmentErrorKind,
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
 * is no longer current. Callers can refresh the read or explain the refusal.
 */
export class ConnectorRevisionConflictError extends EnvironmentCloudError {
  constructor(message: string) {
    super("invalid", message);
    this.name = "ConnectorRevisionConflictError";
  }
}

/** Carries a stable start refusal to the caller's Connect surface. */
export class ConnectorStartRefusal extends EnvironmentCloudError {
  constructor(
    kind: EnvironmentErrorKind,
    readonly code: string,
    message: string,
  ) {
    super(kind, message);
    this.name = "ConnectorStartRefusal";
  }
}

/** The unified connector status is scoped to the viewer's environment. */
export async function listConfigurationConnectors(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentConnectorsResponse> {
  const answer = await readSettings(
    cloud,
    `${environmentPath(environmentId)}/connector-services`,
    [GITHUB_CONNECT_CAPABILITY],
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
  checkStartAnswer(cloud, answer, provider);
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

function requireOriginSignIn(cloud: EnvironmentCloud): void {
  if (!cloud.onOriginSignIn()) {
    throw new EnvironmentCloudError(
      "no_response",
      "Could not connect this connector.",
    );
  }
}

function checkStartAnswer(
  cloud: EnvironmentCloud,
  answer: EnvironmentAnswer,
  provider: DirectStartProvider | "github",
): void {
  requireOriginSignIn(cloud);
  if (!isSuccess(answer)) {
    const code = errorBodyCode(answer.body);
    if (answer.status === 409 && code === "revision_conflict")
      throw new ConnectorRevisionConflictError(CONNECT_FAILED);
    if (answer.status === 409 && code === "github_connect_required")
      throw new ConnectorStartRefusal(
        "refused",
        code,
        SETTINGS_REFUSED_MESSAGE,
      );
    const refusal = settingsRefusal(answer);
    if (provider === "github" && answer.status >= 500) throw refusal;
    if (code === "connector_app_update_required" && answer.status !== 409)
      throw refusal;
    if (code !== null)
      throw new ConnectorStartRefusal(refusal.kind, code, CONNECT_FAILED);
    throw refusal;
  }
}

export interface GithubPress {
  readonly pressId: string;
  readonly purpose: GithubPressResponse["purpose"];
}

export async function startConfigurationGithubConnect(
  cloud: EnvironmentCloud,
  environmentId: string,
  press: GithubPress,
  row: GithubConnectorSummary,
): Promise<GithubAppStartResponse> {
  const common = {
    origin: "app",
    selectionVersion: row.github.selectionVersion,
    pressId: press.pressId,
  };
  const install = press.purpose === "install";
  const body = install
    ? githubConnectorInstallStartBodySchema.safeParse({
        ...common,
        actionSnapshot: row.actionSnapshot,
      })
    : githubPersonLinkStartBodySchema.safeParse(common);
  if (!body.success) throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  const route = install ? "start" : "person-link/start";
  const answer = await postSettingsWithCapabilities(
    cloud,
    `${environmentPath(environmentId)}/connector-installs/github/${route}`,
    body.data,
    [GITHUB_CONNECT_CAPABILITY],
  );
  checkStartAnswer(cloud, answer, "github");
  const result = parseSettings(answer, githubAppStartResponseReaderSchema);
  if (
    result.pressId !== press.pressId ||
    new URL(result.url).origin !== "https://github.com"
  ) {
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  return result;
}

export async function configurationGithubPressResult(
  cloud: EnvironmentCloud,
  environmentId: string,
  press: GithubPress,
  operation: "status" | "cancel",
): Promise<GithubPressResponse["result"]> {
  const id = githubPressIdSchema.safeParse(press.pressId);
  const body =
    operation === "cancel"
      ? githubPressCancelBodySchema.safeParse({ purpose: press.purpose })
      : githubPressStatusBodySchema.safeParse({});
  if (!id.success || !body.success)
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-installs/github/presses/${id.data}/${operation}`,
    body.data,
  );
  requireOriginSignIn(cloud);
  // A coded refusal settles this press. A server failure can still hide
  // a successful commit, even when its body contains a code.
  if (answer.status >= 400 && answer.status < 500) {
    const code = errorBodyCode(answer.body);
    if (code !== null) {
      const detail = githubPressRefusalBodyReaderSchema.safeParse(answer.body);
      return detail.success
        ? { ...detail.data, kind: "refused" }
        : { kind: "refused", code };
    }
  }
  const result = parseSettings(answer, githubPressResponseReaderSchema);
  if (result.pressId !== press.pressId || result.purpose !== press.purpose) {
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  }
  return result.result;
}

export async function unlinkConfigurationGithubPerson(
  cloud: EnvironmentCloud,
  environmentId: string,
  selectionVersion: string,
): Promise<void> {
  const body = githubPersonUnlinkBodySchema.safeParse({ selectionVersion });
  if (!body.success)
    throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
  const answer = await sendRemoval(
    cloud,
    `${environmentPath(environmentId)}/connector-installs/github/person-link/unlink`,
    body.data,
    "unlink",
  );
  parseSettings(answer, githubPersonUnlinkResponseReaderSchema);
}

/**
 * One authn transaction removes every part this row owns.
 * On the released GitHub row this removes tools only.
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
  const answer = await sendRemoval(
    cloud,
    `${environmentPath(environmentId)}/connector-services/${encodeURIComponent(catalogueId)}/disconnect`,
    body.data,
    "disconnect",
  );
  parseSettings(answer, connectorServiceDisconnectResponseReaderSchema);
}

export async function disconnectConfigurationGithubAccount(
  cloud: EnvironmentCloud,
  environmentId: string,
  account: Pick<
    GithubConnectorAccount,
    "linkId" | "ownershipGeneration" | "revision"
  >,
): Promise<void> {
  const link = githubConnectorAccountSchema.shape.linkId.safeParse(
    account.linkId,
  );
  const body = githubConnectorDisconnectBodySchema.safeParse({
    ownershipGeneration: account.ownershipGeneration,
    revision: account.revision,
  });
  if (!link.success || !body.success) {
    throw new EnvironmentCloudError("invalid", DISCONNECT_FAILED);
  }
  const answer = await sendRemoval(
    cloud,
    `${environmentPath(environmentId)}/connector-installs/github/links/${link.data}/disconnect`,
    body.data,
    "disconnect",
  );
  parseSettings(answer, githubConnectorDisconnectResponseReaderSchema);
}

async function sendRemoval(
  cloud: EnvironmentCloud,
  path: string,
  body: object,
  action: "disconnect" | "unlink",
): Promise<EnvironmentAnswer> {
  const answer = await sendSettings(cloud, "POST", path, body);
  if (!cloud.onOriginSignIn()) {
    throw new EnvironmentCloudError(
      "no_response",
      action === "unlink"
        ? SETTINGS_REFUSED_MESSAGE
        : "Could not disconnect this connector.",
    );
  }
  if (
    answer.status === 409 &&
    errorBodyCode(answer.body) === "revision_conflict"
  ) {
    throw new ConnectorRevisionConflictError(
      action === "unlink" ? SETTINGS_REFUSED_MESSAGE : DISCONNECT_FAILED,
    );
  }
  return answer;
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
