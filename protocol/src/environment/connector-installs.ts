import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const connectorActionToolsSchema = lazySchema(() =>
  z.strictObject({
    serverId: z.string().uuid(),
    updatedAt: z.string().datetime(),
  }),
);
const connectorActionInstallSchema = lazySchema(() =>
  z.strictObject({
    installKey: z.string().uuid(),
    ownershipGeneration: z.string().uuid(),
    credentialRevision: z.number().int().positive(),
  }),
);
/** Identifies the selected records against which an action must be checked. */
export const connectorServiceActionSnapshotSchema = lazySchema(() =>
  z.strictObject({
    tools: connectorActionToolsSchema.nullable(),
    install: connectorActionInstallSchema.nullable(),
  }),
);
const connectorServiceActionSnapshotReaderSchema = lazySchema(() =>
  connectorServiceActionSnapshotSchema.strip().extend({
    tools: connectorActionToolsSchema.strip().nullable(),
    install: connectorActionInstallSchema.strip().nullable(),
  }),
);
export type ConnectorServiceActionSnapshot = z.infer<
  typeof connectorServiceActionSnapshotSchema
>;
/** Starts are fenced to the records observed in the combined read. */
export const connectorInstallStartBodySchema = lazySchema(() =>
  z.strictObject({
    actionSnapshot: connectorServiceActionSnapshotSchema,
  }),
);
export type ConnectorInstallStartBody = z.infer<
  typeof connectorInstallStartBodySchema
>;

const authorizationUrl = lazySchema(() =>
  z
    .string()
    .url()
    .max(8_192)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          url.username.length === 0 &&
          url.password.length === 0 &&
          new TextEncoder().encode(value).byteLength <= 8_192
        );
      } catch {
        return false;
      }
    }),
);
export const connectorInstallStartResponseSchema = lazySchema(() =>
  z.strictObject({
    url: authorizationUrl,
  }),
);
export const connectorInstallStartResponseReaderSchema = lazySchema(() =>
  connectorInstallStartResponseSchema.strip(),
);
export type ConnectorInstallStartResponse = z.infer<
  typeof connectorInstallStartResponseSchema
>;

function hasOrigin(value: string, origin: string): boolean {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

export const slackConnectorInstallStartResponseSchema = lazySchema(() =>
  z.strictObject({
    url: authorizationUrl.refine((value) =>
      hasOrigin(value, "https://slack.com"),
    ),
  }),
);
export const slackConnectorInstallStartResponseReaderSchema = lazySchema(() =>
  slackConnectorInstallStartResponseSchema.strip(),
);
export const slackPersonLinkStartBodySchema = lazySchema(() =>
  z.strictObject({}),
);
export type SlackPersonLinkStartBody = z.infer<
  typeof slackPersonLinkStartBodySchema
>;
export const slackPersonLinkStartResponseSchema =
  slackConnectorInstallStartResponseSchema;
export const slackPersonLinkStartResponseReaderSchema =
  slackConnectorInstallStartResponseReaderSchema;
export type SlackPersonLinkStartResponse = z.infer<
  typeof slackPersonLinkStartResponseSchema
>;
const sentryAuthorizationRequiredSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("authorization_required"),
    url: authorizationUrl.refine((value) =>
      hasOrigin(value, "https://sentry.io"),
    ),
  }),
);
const sentryAlreadyConnectedSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("connected"),
  }),
);
export const sentryConnectorInstallStartResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sentryAuthorizationRequiredSchema,
    sentryAlreadyConnectedSchema,
  ]),
);
export const sentryConnectorInstallStartResponseReaderSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    sentryAuthorizationRequiredSchema.strip(),
    sentryAlreadyConnectedSchema.strip(),
  ]),
);
export type SentryConnectorInstallStartResponse = z.infer<
  typeof sentryConnectorInstallStartResponseSchema
>;

const installState = lazySchema(() => z.string().regex(/^[A-Za-z0-9_-]{43}$/));
export const slackConnectorInstallCallbackBodySchema = lazySchema(() =>
  z.strictObject({
    state: installState,
    code: z.string().min(1).max(4_096),
  }),
);
export type SlackConnectorInstallCallbackBody = z.infer<
  typeof slackConnectorInstallCallbackBodySchema
>;
export const slackPersonLinkCallbackBodySchema =
  slackConnectorInstallCallbackBodySchema;
export type SlackPersonLinkCallbackBody = z.infer<
  typeof slackPersonLinkCallbackBodySchema
>;
export const sentryConnectorInstallCallbackBodySchema = lazySchema(() =>
  z.strictObject({
    state: installState,
    code: z.string().regex(/^[A-Za-z0-9]{8,256}$/),
    installationId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
    orgSlug: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  }),
);
export type SentryConnectorInstallCallbackBody = z.infer<
  typeof sentryConnectorInstallCallbackBodySchema
>;

const personalTarget = lazySchema(() =>
  z.strictObject({ kind: z.literal("personal") }),
);
const teamTarget = lazySchema(() =>
  z.strictObject({
    kind: z.literal("team"),
    teamSlug: z.string().min(1).max(255),
  }),
);
export const connectorInstallCallbackTargetSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [personalTarget, teamTarget]),
);
export const slackPersonLinkCallbackResponseSchema = lazySchema(() =>
  z.strictObject({
    target: connectorInstallCallbackTargetSchema,
  }),
);
export const slackPersonLinkCallbackResponseReaderSchema = lazySchema(() =>
  slackPersonLinkCallbackResponseSchema.strip().extend({
    target: z.discriminatedUnion("kind", [
      personalTarget.strip(),
      teamTarget.strip(),
    ]),
  }),
);
export type SlackPersonLinkCallbackResponse = z.infer<
  typeof slackPersonLinkCallbackResponseSchema
>;
export const connectorInstallCallbackResponseSchema = lazySchema(() =>
  z.strictObject({
    installKey: z.string().min(1).max(255),
    credentialRevision: z.number().int().positive(),
    target: connectorInstallCallbackTargetSchema,
  }),
);
export const connectorInstallCallbackResponseReaderSchema = lazySchema(() =>
  connectorInstallCallbackResponseSchema.strip().extend({
    target: z.discriminatedUnion("kind", [
      personalTarget.strip(),
      teamTarget.strip(),
    ]),
  }),
);
export type ConnectorInstallCallbackResponse = z.infer<
  typeof connectorInstallCallbackResponseSchema
>;

export const connectorServiceDisconnectBodySchema = lazySchema(() =>
  z.strictObject({
    actionSnapshot: connectorServiceActionSnapshotSchema,
  }),
);
export type ConnectorServiceDisconnectBody = z.infer<
  typeof connectorServiceDisconnectBodySchema
>;
const sentryUninstallUrl = lazySchema(() =>
  z
    .string()
    .regex(
      /^https:\/\/sentry\.io\/settings\/[a-z0-9][a-z0-9_-]{0,49}\/sentry-apps\/[a-z0-9][a-z0-9_-]{0,63}\/$/,
    ),
);
export const connectorServiceDisconnectResponseSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("disconnected"),
    sentryUninstallUrl: sentryUninstallUrl.optional(),
  }),
);
export const connectorServiceDisconnectResponseReaderSchema = lazySchema(() =>
  connectorServiceDisconnectResponseSchema
    .strip()
    .extend({
      sentryUninstallUrl: sentryUninstallUrl.optional().catch(undefined),
    })
    .transform(({ status, sentryUninstallUrl }) =>
      sentryUninstallUrl === undefined
        ? { status }
        : { status, sentryUninstallUrl },
    ),
);
export type ConnectorServiceDisconnectResponse = z.infer<
  typeof connectorServiceDisconnectResponseSchema
>;

export const connectorInstallStatusSchema = lazySchema(() =>
  z.enum(["connected", "awaiting_approval", "disconnected"]),
);

/** Credential-free environment install, separate from the MCP server list. */
export const connectorInstallSummarySchema = lazySchema(() =>
  z.strictObject({
    id: z.string().min(1),
    environmentId: z.string().min(1),
    provider: z.string().min(1),
    vendorAccountId: z.string().nullable(),
    vendorAccountLabel: z.string().nullable(),
    botAddress: z.string().min(1).nullable(),
    status: connectorInstallStatusSchema,
    statusReason: z.string().nullable(),
  }),
);
export type ConnectorInstallSummary = z.infer<
  typeof connectorInstallSummarySchema
>;

/** Server serializers reject unknown fields; readers project only the known fields. */
export const connectorInstallListResponseSchema = lazySchema(() =>
  z.strictObject({
    installs: z.array(connectorInstallSummarySchema),
  }),
);
export const connectorInstallListResponseReaderSchema = lazySchema(() =>
  connectorInstallListResponseSchema.strip().extend({
    installs: z.array(connectorInstallSummarySchema.strip()),
  }),
);
export type ConnectorInstallListResponse = z.infer<
  typeof connectorInstallListResponseSchema
>;

/** Only providers the server can install in this environment are advertised. */
const connectorInstallProviderSchema = lazySchema(() =>
  z.strictObject({
    id: z.string().min(1),
  }),
);
export const connectorInstallProvidersResponseSchema = lazySchema(() =>
  z.strictObject({
    providers: z.array(connectorInstallProviderSchema),
  }),
);
export const connectorInstallProvidersResponseReaderSchema = lazySchema(() =>
  connectorInstallProvidersResponseSchema.strip().extend({
    providers: z.array(connectorInstallProviderSchema.strip()),
  }),
);
export type ConnectorInstallProvidersResponse = z.infer<
  typeof connectorInstallProvidersResponseSchema
>;

const connectedToolsSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("connected"),
    serverId: z.string().uuid(),
  }),
);
const disconnectedToolsSchema = lazySchema(() =>
  z.strictObject({
    status: z.literal("disconnected"),
    serverId: z.string().uuid().nullable(),
  }),
);
const toolsSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    connectedToolsSchema,
    disconnectedToolsSchema,
  ]),
);
const toolsReaderSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    connectedToolsSchema.strip(),
    disconnectedToolsSchema.strip(),
  ]),
);
const environmentInstallSchema = lazySchema(() =>
  connectorInstallSummarySchema.extend({
    botAddress: z.null(),
  }),
);
const eventsBaseSchema = lazySchema(() =>
  z.strictObject({
    status: connectorInstallStatusSchema,
    installs: z.array(environmentInstallSchema).max(1),
  }),
);
function hasConsistentEvents(events: {
  readonly status: z.infer<typeof connectorInstallStatusSchema>;
  readonly installs: readonly {
    readonly status: z.infer<typeof connectorInstallStatusSchema>;
  }[];
}): boolean {
  const install = events.installs[0];
  return install === undefined
    ? events.status === "disconnected"
    : events.status === install.status;
}
const managedEventsSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("managed_elsewhere"),
    status: z.enum(["connected", "disconnected"]),
    installs: z.array(environmentInstallSchema).length(0),
  }),
);
const eventsSchema = lazySchema(() =>
  z.union([managedEventsSchema, eventsBaseSchema.refine(hasConsistentEvents)]),
);
const regularEventsReaderSchema = lazySchema(() =>
  eventsBaseSchema
    .strip()
    .extend({
      kind: z.never().optional(),
      installs: z.array(environmentInstallSchema.strip()).max(1),
    })
    .refine(hasConsistentEvents),
);
const eventsReaderSchema = lazySchema(() =>
  z.union([
    managedEventsSchema.strip().extend({
      installs: z.array(environmentInstallSchema.strip()).length(0),
    }),
    regularEventsReaderSchema,
  ]),
);
const connectorBaseSchema = lazySchema(() =>
  z.strictObject({
    catalogueId: z.string().min(1),
    tools: toolsSchema.nullable(),
    events: eventsSchema.nullable(),
    actionSnapshot: connectorServiceActionSnapshotSchema,
  }),
);
function hasConsistentConnector(connector: {
  readonly catalogueId: string;
  readonly tools: { readonly serverId: string | null } | null;
  readonly events: {
    readonly status: string;
    readonly kind?: string | undefined;
    readonly installs: readonly { readonly id: string }[];
  } | null;
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
}): boolean {
  const events = connector.events;
  const selectedInstall = events?.installs[0];
  return (
    (connector.tools !== null || events !== null) &&
    (events?.kind !== "managed_elsewhere" ||
      connector.catalogueId === "github") &&
    (connector.catalogueId !== "github" ||
      connector.actionSnapshot.install === null) &&
    // A hidden tools part may retain its snapshot for fenced disconnects.
    (connector.tools === null ||
      connector.tools.serverId ===
        (connector.actionSnapshot.tools?.serverId ?? null)) &&
    (events === null ||
      (selectedInstall === undefined
        ? connector.actionSnapshot.install === null
        : selectedInstall.id === connector.actionSnapshot.install?.installKey))
  );
}

/** Credential-free combined status; existing MCP server reads remain unchanged. */
export const environmentConnectorSummarySchema = lazySchema(() =>
  connectorBaseSchema.refine(hasConsistentConnector),
);
const environmentConnectorSummaryReaderSchema = lazySchema(() =>
  connectorBaseSchema
    .strip()
    .extend({
      tools: toolsReaderSchema.nullable(),
      events: eventsReaderSchema.nullable(),
      actionSnapshot: connectorServiceActionSnapshotReaderSchema,
    })
    .refine(hasConsistentConnector),
);
export type EnvironmentConnectorSummary = z.infer<
  typeof environmentConnectorSummarySchema
>;

export const environmentConnectorsResponseSchema = lazySchema(() =>
  z.strictObject({
    connectors: z.array(environmentConnectorSummarySchema),
  }),
);
export const environmentConnectorsResponseReaderSchema = lazySchema(() =>
  environmentConnectorsResponseSchema.strip().extend({
    connectors: z.array(environmentConnectorSummaryReaderSchema),
  }),
);
export type EnvironmentConnectorsResponse = z.infer<
  typeof environmentConnectorsResponseSchema
>;
