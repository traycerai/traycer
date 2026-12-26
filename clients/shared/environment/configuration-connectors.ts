import {
  connectorUnnamedBotSavedReaderSchema,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISCORD_ACCOUNT_USER_PATH,
  DISCORD_ADMIN_LINK_USER_PATH,
  discordAccountReaderSchema,
  discordAdminLinkSchema,
  type DiscordAccount,
  type DiscordAdminLinkCreate,
} from "@traycer/protocol/environment/connector-discord-pages";
import {
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStartBodySchema,
  connectorInstallStartResponseReaderSchema,
  connectorServiceDisconnectBodySchema,
  connectorServiceDisconnectResponseReaderSchema,
  CONNECTOR_RETURN_CAPABILITY,
  environmentConnectorsResponseReaderSchema,
  GITHUB_CONNECT_CAPABILITY,
  githubConnectorAccountSchema,
  githubPersonLinkDeleteResponseReaderSchema,
  githubPersonLinkResponseReaderSchema,
  githubConnectorDisconnectBodySchema,
  githubConnectorDisconnectResponseReaderSchema,
  linearAdminLinkEndResponseReaderSchema,
  linearAdminLinkResponseReaderSchema,
  sentryRequestRenewResponseReaderSchema,
  slackConnectorInstallStartResponseReaderSchema,
  type ConnectorApproval,
  type ConnectorInstallListResponse,
  type ConnectorInstallProvidersResponse,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorsResponse,
  type GithubConnectorAccount,
  type GithubPersonLink,
} from "@traycer/protocol/environment/connector-installs";
import { telegramPersonLinkAnswerReaderSchema } from "@traycer/protocol/environment/connector-telegram";
import {
  slackServiceResponseReaderSchema,
  type SlackServiceResponse,
} from "@traycer/protocol/environment/slack-service";
import {
  EnvironmentCloudError,
  environmentPath,
  errorBodyCode,
  errorBodyReason,
  isSuccess,
  parseSettings,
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
const CANCEL_FAILED = "Couldn't cancel. Try again.";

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

/** PagerDuty itself said no. Trying again changes nothing until `reason` does. */
export class PagerDutyWebhookRefusal extends EnvironmentCloudError {
  constructor(readonly reason: string) {
    super("refused", SETTINGS_REFUSED_MESSAGE);
    this.name = "PagerDutyWebhookRefusal";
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
    [GITHUB_CONNECT_CAPABILITY, CONNECTOR_RETURN_CAPABILITY],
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

/** What Slack's row adds to the list. Null from a server that has no such read. */
export async function readConfigurationSlackService(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<SlackServiceResponse | null> {
  const answer = await readSettings(
    cloud,
    `${environmentPath(environmentId)}/connector-services/slack`,
    [],
    null,
  );
  if (answer.status === 404) return null;
  return parseSettings(answer, slackServiceResponseReaderSchema);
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
  checkStartAnswer(cloud, answer);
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

/** A new link for the Sentry admin. The one before it stops working. */
export async function renewSentryAdminRequest(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<ConnectorApproval> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-installs/sentry/request/renew`,
    {},
  );
  requireOriginSignIn(cloud);
  return parseSettings(answer, sentryRequestRenewResponseReaderSchema).approval;
}

/**
 * Ends the open request to a Sentry admin, and only that: a connection stays
 * as it is. No open request is a success. An older server answers 404, which
 * is a cancel that failed; the caller must not disconnect in its place.
 */
export async function cancelSentryAdminRequest(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<void> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-installs/sentry/request/cancel`,
    {},
  );
  if (!cloud.onOriginSignIn())
    throw new EnvironmentCloudError("no_response", CANCEL_FAILED);
  if (isSuccess(answer)) return;
  const refusal = settingsRefusal(answer);
  throw refusal.kind === "invalid"
    ? new EnvironmentCloudError("invalid", CANCEL_FAILED)
    : refusal;
}

/** Has PagerDuty send its events again, for the connection the row showed. */
export async function switchOnPagerDutyWebhook(
  cloud: EnvironmentCloud,
  environmentId: string,
  {
    installKey,
    ownershipGeneration,
  }: Pick<
    NonNullable<ConnectorServiceActionSnapshot["install"]>,
    "installKey" | "ownershipGeneration"
  >,
): Promise<void> {
  const answer = await sendSettings(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-services/pagerduty/webhook/switch-on`,
    { installKey, ownershipGeneration },
  );
  requireOriginSignIn(cloud);
  if (isSuccess(answer)) return;
  const code = errorBodyCode(answer.body);
  if (code === "connector_install_changed")
    throw new ConnectorRevisionConflictError(SETTINGS_REFUSED_MESSAGE);
  const reason = errorBodyReason(answer.body);
  throw code === "connector_provider_refused" && reason !== null
    ? new PagerDutyWebhookRefusal(reason)
    : settingsRefusal(answer);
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
    if (code === "connector_app_update_required" && answer.status !== 409)
      throw refusal;
    if (code !== null)
      throw new ConnectorStartRefusal(refusal.kind, code, CONNECT_FAILED);
    throw refusal;
  }
}

const GITHUB_PERSON_LINK_PATH = "/api/v3/user/github/link";

/** The person's own GitHub link, in no environment. Null when there is none. */
export async function readGithubPersonLink(
  cloud: EnvironmentCloud,
  signal: AbortSignal,
): Promise<GithubPersonLink | null> {
  const answer = await readSettings(cloud, GITHUB_PERSON_LINK_PATH, [], signal);
  // An older server has no such read.
  if (answer.status === 404) return null;
  return parseSettings(answer, githubPersonLinkResponseReaderSchema).link;
}

/** Ends the link `version` names; a link changed since is a revision conflict. */
export async function unlinkGithubPerson(
  cloud: EnvironmentCloud,
  version: string,
): Promise<void> {
  const answer = await sendRemoval(
    cloud,
    "DELETE",
    GITHUB_PERSON_LINK_PATH,
    { version },
    "unlink",
  );
  parseSettings(answer, githubPersonLinkDeleteResponseReaderSchema);
}

/**
 * What a person sends to a Discord server's admin, for a bot that waits there.
 * It has a link in it that works for days, so it belongs in no log.
 */
export async function readDiscordAdminMessage(
  cloud: EnvironmentCloud,
  waiting: DiscordAdminLinkCreate,
): Promise<string> {
  const answer = await sendSettings(
    cloud,
    "POST",
    DISCORD_ADMIN_LINK_USER_PATH,
    waiting,
  );
  return parseSettings(answer, discordAdminLinkSchema.strip()).message;
}

function discordAccountPath(environmentId: string): string {
  const query = new URLSearchParams({ environmentId });
  return `${DISCORD_ACCOUNT_USER_PATH}?${query.toString()}`;
}

/** The person's own Discord account in one environment. */
export async function readDiscordAccount(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal,
): Promise<DiscordAccount> {
  const answer = await readSettings(
    cloud,
    discordAccountPath(environmentId),
    [],
    signal,
  );
  // An older server links no Discord accounts.
  if (answer.status === 404) return { linked: false, name: null };
  return parseSettings(answer, discordAccountReaderSchema);
}

/** Unlinks the person's own Discord account. None linked is a success. */
export async function unlinkDiscordAccount(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<DiscordAccount> {
  const answer = await sendSettings(
    cloud,
    "DELETE",
    discordAccountPath(environmentId),
    null,
  );
  return parseSettings(answer, discordAccountReaderSchema);
}

/**
 * One authn transaction removes every part this row owns.
 * On the released GitHub row this removes tools only.
 * Resolves to the page where the person uninstalls our app from their Sentry
 * organization, when this was the last environment connected to it.
 */
export async function disconnectConfigurationConnectorService(
  cloud: EnvironmentCloud,
  environmentId: string,
  catalogueId: DirectDisconnectCatalogue,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<string | null> {
  const body = connectorServiceDisconnectBodySchema.safeParse({
    actionSnapshot,
  });
  if (!body.success) {
    throw new EnvironmentCloudError("invalid", DISCONNECT_FAILED);
  }
  const answer = await sendRemoval(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/connector-services/${encodeURIComponent(catalogueId)}/disconnect`,
    body.data,
    "disconnect",
  );
  const { sentryUninstallUrl } = parseSettings(
    answer,
    connectorServiceDisconnectResponseReaderSchema,
  );
  return sentryUninstallUrl ?? null;
}

function linearPath(environmentId: string, part: string): string {
  return `${environmentPath(environmentId)}/connectors/linear/${part}`;
}

/** A link for an admin of the Linear workspace. Links made before it stay good. */
export async function createLinearAdminLink(
  cloud: EnvironmentCloud,
  environmentId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<string> {
  const answer = await sendSettings(
    cloud,
    "POST",
    linearPath(environmentId, "admin-link"),
    { actionSnapshot },
  );
  return parseSettings(answer, linearAdminLinkResponseReaderSchema).url;
}

/** Ends the wait for a Linear admin, and every link that was made for it. */
export async function endLinearAdminWait(
  cloud: EnvironmentCloud,
  environmentId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
): Promise<void> {
  const answer = await sendSettings(
    cloud,
    "DELETE",
    linearPath(environmentId, "admin-link"),
    { actionSnapshot },
  );
  parseSettings(answer, linearAdminLinkEndResponseReaderSchema);
}

/** Chooses the bot that gets a message in Linear that names none. */
export async function saveLinearUnnamedBot(
  cloud: EnvironmentCloud,
  environmentId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
  { taskId, botOwnerKey, botChatId }: ConnectorBotKey,
): Promise<void> {
  const answer = await sendSettings(
    cloud,
    "PUT",
    linearPath(environmentId, "unnamed-bot"),
    { bot: { taskId, botOwnerKey, botChatId }, actionSnapshot },
  );
  parseSettings(answer, connectorUnnamedBotSavedReaderSchema);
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
    "POST",
    `${environmentPath(environmentId)}/connector-installs/github/links/${link.data}/disconnect`,
    body.data,
    "disconnect",
  );
  parseSettings(answer, githubConnectorDisconnectResponseReaderSchema);
}

async function sendRemoval(
  cloud: EnvironmentCloud,
  method: "POST" | "DELETE",
  path: string,
  body: object,
  action: "disconnect" | "unlink",
): Promise<EnvironmentAnswer> {
  const answer = await sendSettings(cloud, method, path, body);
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

/**
 * The link into a bot's Telegram chat for the signed-in person, whose Start
 * there tells the bot who they are.
 */
export async function startTelegramPersonLink(
  cloud: EnvironmentCloud,
  installKey: string,
): Promise<string> {
  return parseSettings(
    await sendSettings(
      cloud,
      "POST",
      "/api/connector-installs/telegram/person-link/start",
      { installKey },
    ),
    telegramPersonLinkAnswerReaderSchema,
  ).url;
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
