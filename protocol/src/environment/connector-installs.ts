import { z } from "zod";

/** Interactive install starts carry no client-selected credential or target. */
export const connectorInstallStartBodySchema = z.strictObject({});
export type ConnectorInstallStartBody = z.infer<
  typeof connectorInstallStartBodySchema
>;

const authorizationUrl = z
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
  });
export const connectorInstallStartResponseSchema = z.strictObject({
  url: authorizationUrl,
});
export const connectorInstallStartResponseReaderSchema =
  connectorInstallStartResponseSchema.strip();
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

export const slackConnectorInstallStartResponseSchema = z.strictObject({
  url: authorizationUrl.refine((value) =>
    hasOrigin(value, "https://slack.com"),
  ),
});
export const slackConnectorInstallStartResponseReaderSchema =
  slackConnectorInstallStartResponseSchema.strip();
export const sentryConnectorInstallStartResponseSchema = z.strictObject({
  url: authorizationUrl.refine((value) =>
    hasOrigin(value, "https://sentry.io"),
  ),
});
export const sentryConnectorInstallStartResponseReaderSchema =
  sentryConnectorInstallStartResponseSchema.strip();

const installState = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const slackConnectorInstallCallbackBodySchema = z.strictObject({
  state: installState,
  code: z.string().min(1).max(4_096),
});
export type SlackConnectorInstallCallbackBody = z.infer<
  typeof slackConnectorInstallCallbackBodySchema
>;
export const sentryConnectorInstallCallbackBodySchema = z.strictObject({
  state: installState,
  code: z.string().regex(/^[A-Za-z0-9]{8,256}$/),
  installationId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  orgSlug: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
});
export type SentryConnectorInstallCallbackBody = z.infer<
  typeof sentryConnectorInstallCallbackBodySchema
>;

const personalTarget = z.strictObject({ kind: z.literal("personal") });
const teamTarget = z.strictObject({
  kind: z.literal("team"),
  teamSlug: z.string().min(1).max(255),
});
export const connectorInstallCallbackTargetSchema = z.discriminatedUnion(
  "kind",
  [personalTarget, teamTarget],
);
export const connectorInstallCallbackResponseSchema = z.strictObject({
  installKey: z.string().min(1).max(255),
  credentialRevision: z.number().int().positive(),
  target: connectorInstallCallbackTargetSchema,
});
export const connectorInstallCallbackResponseReaderSchema =
  connectorInstallCallbackResponseSchema.strip().extend({
    target: z.discriminatedUnion("kind", [
      personalTarget.strip(),
      teamTarget.strip(),
    ]),
  });
export type ConnectorInstallCallbackResponse = z.infer<
  typeof connectorInstallCallbackResponseSchema
>;

export const connectorServiceDisconnectBodySchema = z.strictObject({});
export const connectorServiceDisconnectResponseSchema = z.strictObject({
  status: z.literal("disconnected"),
});
export const connectorServiceDisconnectResponseReaderSchema =
  connectorServiceDisconnectResponseSchema.strip();
export type ConnectorServiceDisconnectResponse = z.infer<
  typeof connectorServiceDisconnectResponseSchema
>;

export const connectorInstallStatusSchema = z.enum([
  "connected",
  "awaiting_approval",
  "disconnected",
]);

/** Credential-free environment install, separate from the MCP server list. */
export const connectorInstallSummarySchema = z.strictObject({
  id: z.string().min(1),
  environmentId: z.string().min(1),
  provider: z.string().min(1),
  vendorAccountId: z.string().nullable(),
  vendorAccountLabel: z.string().nullable(),
  botAddress: z.string().min(1).nullable(),
  status: connectorInstallStatusSchema,
  statusReason: z.string().nullable(),
});
export type ConnectorInstallSummary = z.infer<
  typeof connectorInstallSummarySchema
>;

/** Server serializers reject unknown fields; readers project only the known fields. */
export const connectorInstallListResponseSchema = z.strictObject({
  installs: z.array(connectorInstallSummarySchema),
});
export const connectorInstallListResponseReaderSchema =
  connectorInstallListResponseSchema.strip().extend({
    installs: z.array(connectorInstallSummarySchema.strip()),
  });
export type ConnectorInstallListResponse = z.infer<
  typeof connectorInstallListResponseSchema
>;

/** Only providers the server can install in this environment are advertised. */
const connectorInstallProviderSchema = z.strictObject({
  id: z.string().min(1),
});
export const connectorInstallProvidersResponseSchema = z.strictObject({
  providers: z.array(connectorInstallProviderSchema),
});
export const connectorInstallProvidersResponseReaderSchema =
  connectorInstallProvidersResponseSchema.strip().extend({
    providers: z.array(connectorInstallProviderSchema.strip()),
  });
export type ConnectorInstallProvidersResponse = z.infer<
  typeof connectorInstallProvidersResponseSchema
>;

const connectedToolsSchema = z.strictObject({
  status: z.literal("connected"),
  serverId: z.string().uuid(),
});
const disconnectedToolsSchema = z.strictObject({
  status: z.literal("disconnected"),
  serverId: z.string().uuid().nullable(),
});
const toolsSchema = z.discriminatedUnion("status", [
  connectedToolsSchema,
  disconnectedToolsSchema,
]);
const toolsReaderSchema = z.discriminatedUnion("status", [
  connectedToolsSchema.strip(),
  disconnectedToolsSchema.strip(),
]);
const environmentInstallSchema = connectorInstallSummarySchema.extend({
  botAddress: z.null(),
});
const eventsBaseSchema = z.strictObject({
  status: connectorInstallStatusSchema,
  installs: z.array(environmentInstallSchema).max(1),
});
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
const managedEventsSchema = z.strictObject({
  kind: z.literal("managed_elsewhere"),
  status: z.enum(["connected", "disconnected"]),
  installs: z.array(environmentInstallSchema).length(0),
});
const eventsSchema = z.union([
  managedEventsSchema,
  eventsBaseSchema.refine(hasConsistentEvents),
]);
const regularEventsReaderSchema = eventsBaseSchema
  .strip()
  .extend({
    kind: z.never().optional(),
    installs: z.array(environmentInstallSchema.strip()).max(1),
  })
  .refine(hasConsistentEvents);
const eventsReaderSchema = z.union([
  managedEventsSchema.strip().extend({
    installs: z.array(environmentInstallSchema.strip()).length(0),
  }),
  regularEventsReaderSchema,
]);
const connectorBaseSchema = z.strictObject({
  catalogueId: z.string().min(1),
  tools: toolsSchema.nullable(),
  events: eventsSchema.nullable(),
});
function hasOfferedPart(connector: {
  readonly catalogueId: string;
  readonly tools: unknown;
  readonly events: {
    readonly status: string;
    readonly kind?: string | undefined;
  } | null;
}): boolean {
  return (
    (connector.tools !== null || connector.events !== null) &&
    (connector.events?.kind !== "managed_elsewhere" ||
      connector.catalogueId === "github")
  );
}

/** Credential-free combined status; existing MCP server reads remain unchanged. */
export const environmentConnectorSummarySchema =
  connectorBaseSchema.refine(hasOfferedPart);
const environmentConnectorSummaryReaderSchema = connectorBaseSchema
  .strip()
  .extend({
    tools: toolsReaderSchema.nullable(),
    events: eventsReaderSchema.nullable(),
  })
  .refine(hasOfferedPart);
export type EnvironmentConnectorSummary = z.infer<
  typeof environmentConnectorSummarySchema
>;

export const environmentConnectorsResponseSchema = z.strictObject({
  connectors: z.array(environmentConnectorSummarySchema),
});
export const environmentConnectorsResponseReaderSchema =
  environmentConnectorsResponseSchema.strip().extend({
    connectors: z.array(environmentConnectorSummaryReaderSchema),
  });
export type EnvironmentConnectorsResponse = z.infer<
  typeof environmentConnectorsResponseSchema
>;
