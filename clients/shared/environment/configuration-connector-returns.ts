import type { z } from "zod";
import {
  CONNECTOR_RETRY_LINK_CAPABILITY,
  TEAMS_SIGN_IN_FIRST_CAPABILITY,
} from "@traycer/protocol/environment/connector-installs";
import {
  connectorReturnAttemptIdSchema,
  connectorReturnCancelBodySchema,
  connectorReturnCapabilitiesReaderSchema,
  connectorReturnChooseBodySchema,
  connectorReturnEnvelopeReaderSchema,
  connectorReturnErrorReaderSchema,
  connectorReturnPrepareBodySchema,
  connectorReturnPrepareResponseReaderSchema,
  connectorReturnPreviewBodySchema,
  connectorReturnProviderSchema,
  connectorReturnRedeemBodySchema,
  connectorReturnRelaunchBodySchema,
  connectorReturnStartBodySchema,
  connectorReturnStatusBodySchema,
  continuesToEventsProvider,
  isFixedMcpCatalogueId,
  matchesConnectorReturnAuthorization,
  type ConnectorReturnCancelBody,
  type ConnectorReturnChooseBody,
  type ConnectorReturnEnvelope,
  type ConnectorReturnPrepareBody,
  type ConnectorReturnPrepareResponse,
  type ConnectorReturnPreviewBody,
  type ConnectorReturnProvider,
  type ConnectorReturnRedeemBody,
  type ConnectorReturnRelaunchBody,
  type ConnectorReturnStartBody,
  type ConnectorReturnStatusBody,
} from "@traycer/protocol/environment/connector-returns";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  environmentPath,
  isSuccess,
  postSettingsWithCapabilities,
  sendSettings,
  settingsRefusal,
  type EnvironmentAnswer,
  type EnvironmentCloud,
  type EnvironmentErrorKind,
} from "./environment-cloud";
import { GITHUB_CAPABILITIES } from "./configuration-github-accounts";

const CONNECT_FAILED = "Couldn't connect. Try again.";

export class ConnectorReturnRefusal extends EnvironmentCloudError {
  constructor(
    kind: EnvironmentErrorKind,
    readonly code: string,
    readonly reason: string | null,
  ) {
    super(kind, CONNECT_FAILED);
    this.name = "ConnectorReturnRefusal";
  }
}

interface ConnectorReturnTarget {
  readonly environmentId: string;
  readonly provider: ConnectorReturnProvider;
  readonly attemptId: string;
}

const admittedCatalogueId = Symbol("admittedCatalogueId");
export interface ConnectorReturnAdmission {
  readonly [admittedCatalogueId]: string | null;
  readonly cloud: EnvironmentCloud;
  readonly environmentId: string;
  readonly provider: ConnectorReturnProvider;
  /** The server can collect this service's tools and events approvals in one trip. */
  readonly continuesToEvents: boolean;
  /** The start may name the bot that goes on the service once it ends. */
  readonly startsForBot: boolean;
  /** The service connects one Discord server beside another, for a named bot. */
  readonly discordBots: boolean;
  /** A Teams trip can connect bots' own apps. */
  readonly teamsOwnApps: boolean;
}

function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  return parsed.data;
}

function basePath(environmentId: string): string {
  if (!environmentId || environmentId === "." || environmentId === "..")
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  return `${environmentPath(environmentId)}/connector-returns`;
}

/** What this app says it can do when it prepares and starts a Connect. */
const CAPABILITIES: readonly string[] = [CONNECTOR_RETRY_LINK_CAPABILITY];
const PROVIDER_CAPABILITIES: Partial<
  Record<ConnectorReturnProvider, readonly string[]>
> = {
  github: [...GITHUB_CAPABILITIES, ...CAPABILITIES],
  teams: [TEAMS_SIGN_IN_FIRST_CAPABILITY, ...CAPABILITIES],
};

// One call even on a 401 or lost response. Never carry a transport exception,
// validation details or a remote message out of this boundary.
async function request<T>(
  cloud: EnvironmentCloud,
  path: string,
  body: unknown,
  reader: z.ZodType<T>,
  /** Set on prepare and start. */
  admitted: ConnectorReturnProvider | null,
): Promise<T> {
  let answer: EnvironmentAnswer;
  try {
    answer =
      admitted === null
        ? await sendSettings(cloud, body === null ? "GET" : "POST", path, body)
        : await postSettingsWithCapabilities(
            cloud,
            path,
            body,
            PROVIDER_CAPABILITIES[admitted] ?? CAPABILITIES,
          );
  } catch {
    throw new EnvironmentCloudError("no_response", CONNECT_FAILED);
  }
  if (!cloud.onOriginSignIn())
    throw new EnvironmentCloudError("no_response", CONNECT_FAILED);
  if (!isSuccess(answer)) {
    const refusal = settingsRefusal(answer);
    // A server failure can hide a committed start even when it carries a code.
    if (admitted === "github" && answer.status >= 500) throw refusal;
    const parsed = connectorReturnErrorReaderSchema.safeParse(answer.body);
    if (parsed.success && parsed.data.statusCode === answer.status)
      throw new ConnectorReturnRefusal(
        refusal.kind,
        parsed.data.code,
        parsed.data.reason ?? null,
      );
    throw refusal;
  }
  const parsed = reader.safeParse(answer.body);
  if (!parsed.success)
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  return parsed.data;
}

/** Read for each deliberate press, before even setting up an MCP server.
 * GitHub additionally requires the independent github-connect list capability.
 * Restoring an existing attempt needs neither a new start nor this gate. */
export async function requireConnectorReturnCapability(
  cloud: EnvironmentCloud,
  environmentId: string,
  provider: ConnectorReturnProvider,
  githubConnectAvailable: boolean,
  catalogueId: string | null,
): Promise<ConnectorReturnAdmission> {
  checked(connectorReturnProviderSchema, provider);
  if (provider === "mcp" && catalogueId === "github")
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  const capabilities = await request(
    cloud,
    `${basePath(environmentId)}/capabilities`,
    null,
    connectorReturnCapabilitiesReaderSchema,
    null,
  );
  if (
    !capabilities.providers.includes(provider) ||
    (provider === "github" && !githubConnectAvailable)
  )
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  if (
    provider === "mcp" &&
    catalogueId !== null &&
    isFixedMcpCatalogueId(catalogueId) &&
    !capabilities.fixedMcpCatalogueIds.includes(catalogueId)
  )
    throw new ConnectorReturnRefusal(
      "unavailable",
      "oauth_client_unconfigured",
      null,
    );
  const eventsProvider = continuesToEventsProvider(catalogueId);
  return {
    [admittedCatalogueId]: catalogueId,
    cloud,
    environmentId,
    provider,
    continuesToEvents:
      capabilities.continuesToEvents === true &&
      eventsProvider !== null &&
      capabilities.providers.includes(eventsProvider),
    startsForBot: capabilities.startsForBot === true,
    discordBots: capabilities.discordBots === true,
    teamsOwnApps: provider === "teams" && capabilities.teamsOwnApps === true,
  };
}

export async function prepareConnectorReturn(
  admission: ConnectorReturnAdmission,
  body: ConnectorReturnPrepareBody,
): Promise<ConnectorReturnPrepareResponse> {
  const { cloud, environmentId, provider } = admission;
  const input = checked(connectorReturnPrepareBodySchema, body);
  if (
    provider === "mcp"
      ? input.purpose !== "tools" ||
        input.selection.catalogueId !== admission[admittedCatalogueId]
      : input.purpose === "tools" ||
        input.selection.catalogueId !==
          (provider === "jira" ? "atlassian" : provider)
  )
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  const response = await request(
    cloud,
    `${basePath(environmentId)}/${provider}/prepare`,
    input,
    connectorReturnPrepareResponseReaderSchema,
    provider,
  );
  if (response.attemptId !== input.attemptId)
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  return response;
}

async function readEnvelope(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  operation:
    | "start"
    | "redeem"
    | "choose"
    | "status"
    | "cancel"
    | "preview"
    | "relaunch",
  body: unknown,
): Promise<ConnectorReturnEnvelope> {
  const { environmentId, provider, attemptId } = target;
  checked(connectorReturnAttemptIdSchema, attemptId);
  checked(connectorReturnProviderSchema, provider);
  const key = operation === "start" ? provider : attemptId;
  const envelope = await request(
    cloud,
    `${basePath(environmentId)}/${key}/${operation}`,
    body,
    connectorReturnEnvelopeReaderSchema,
    operation === "start" ? provider : null,
  );
  const { result } = envelope;
  if (
    envelope.attemptId !== attemptId ||
    (result.kind === "preview" && operation !== "preview") ||
    (result.kind === "authorize" &&
      (operation === "status" ||
        operation === "cancel" ||
        operation === "preview" ||
        !matchesConnectorReturnAuthorization(provider, result))) ||
    (result.kind === "choose-site" && provider !== "jira") ||
    ((result.kind === "github-accounts" ||
      result.kind === "github-switch" ||
      result.kind === "linked") &&
      provider !== "github") ||
    (result.kind === "connected" &&
      ((provider === "github") !== (result.githubLink !== null) ||
        (provider === "mcp" && result.actionSnapshot.tools === null) ||
        (provider !== "mcp" &&
          provider !== "github" &&
          // Bots' own Teams apps connect without the shared app's install.
          provider !== "teams" &&
          result.actionSnapshot.install === null)))
  )
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  if (
    result.kind === "refused" &&
    (provider !== "github" ||
      (operation !== "redeem" && operation !== "choose"))
  ) {
    // Without the GitHub logins, which only those two answers may name.
    const { kind, code, reason, workspaceLabel, approvalUrl, accounts } =
      result;
    return {
      ...envelope,
      result: { kind, code, reason, workspaceLabel, approvalUrl, accounts },
    };
  }
  return envelope;
}

export async function startConnectorReturn(
  admission: ConnectorReturnAdmission,
  body: ConnectorReturnStartBody,
): Promise<ConnectorReturnEnvelope> {
  const input = checked(connectorReturnStartBodySchema, body);
  return readEnvelope(
    admission.cloud,
    { ...admission, attemptId: input.attemptId },
    "start",
    input,
  );
}

export async function relaunchConnectorReturn(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnRelaunchBody,
): Promise<ConnectorReturnEnvelope> {
  const input = checked(connectorReturnRelaunchBodySchema, body);
  const envelope = await readEnvelope(cloud, target, "relaunch", input);
  if (
    envelope.result.kind !== "authorize" ||
    envelope.phaseId === input.phaseId
  )
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  return envelope;
}

export function normalizeConnectorReturnCode(raw: string): string | null {
  // Unicode case expansion must not turn malformed input into a guess.
  if (!/^[a-zA-Z0-9 -]+$/.test(raw)) return null;
  const parsed = connectorReturnPreviewBodySchema.shape.code.safeParse(
    raw.replace(/[ -]/g, "").toUpperCase(),
  );
  return parsed.success ? parsed.data : null;
}

export async function previewConnectorReturn(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnPreviewBody,
): Promise<ConnectorReturnEnvelope> {
  const input = checked(connectorReturnPreviewBodySchema, {
    ...body,
    code: normalizeConnectorReturnCode(body.code),
  });
  const envelope = await readEnvelope(cloud, target, "preview", input);
  if (envelope.result.kind === "preview" && envelope.phaseId !== input.phaseId)
    throw new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE);
  return envelope;
}

export async function redeemConnectorReturn(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnRedeemBody,
): Promise<ConnectorReturnEnvelope> {
  const proof = body.proof;
  const input =
    proof.kind === "code"
      ? {
          ...body,
          proof: { ...proof, code: normalizeConnectorReturnCode(proof.code) },
        }
      : body;
  return readEnvelope(
    cloud,
    target,
    "redeem",
    checked(connectorReturnRedeemBodySchema, input),
  );
}

export async function chooseConnectorReturn(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnChooseBody,
): Promise<ConnectorReturnEnvelope> {
  const input = checked(connectorReturnChooseBodySchema, body);
  if (target.provider !== (input.choice.kind === "jira" ? "jira" : "github"))
    throw new EnvironmentCloudError("invalid", CONNECT_FAILED);
  return readEnvelope(cloud, target, "choose", input);
}

export async function readConnectorReturnStatus(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnStatusBody,
): Promise<ConnectorReturnEnvelope> {
  return readEnvelope(
    cloud,
    target,
    "status",
    checked(connectorReturnStatusBodySchema, body),
  );
}

export async function cancelConnectorReturn(
  cloud: EnvironmentCloud,
  target: ConnectorReturnTarget,
  body: ConnectorReturnCancelBody,
): Promise<ConnectorReturnEnvelope> {
  return readEnvelope(
    cloud,
    target,
    "cancel",
    checked(connectorReturnCancelBodySchema, body),
  );
}
