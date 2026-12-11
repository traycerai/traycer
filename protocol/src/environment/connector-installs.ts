import { z } from "zod";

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
const eventsSchema = eventsBaseSchema.refine(hasConsistentEvents);
const eventsReaderSchema = eventsBaseSchema
  .strip()
  .extend({ installs: z.array(environmentInstallSchema.strip()).max(1) })
  .refine(hasConsistentEvents);
const connectorBaseSchema = z.strictObject({
  catalogueId: z.string().min(1),
  tools: toolsSchema.nullable(),
  events: eventsSchema.nullable(),
});
function hasOfferedPart(connector: {
  readonly tools: unknown;
  readonly events: unknown;
}): boolean {
  return connector.tools !== null || connector.events !== null;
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
