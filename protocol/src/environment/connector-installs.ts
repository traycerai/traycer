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

export const connectorInstallListResponseSchema = z.strictObject({
  installs: z.array(connectorInstallSummarySchema),
});
export type ConnectorInstallListResponse = z.infer<
  typeof connectorInstallListResponseSchema
>;

/** Only providers the server can install in this environment are advertised. */
export const connectorInstallProvidersResponseSchema = z.strictObject({
  providers: z.array(z.strictObject({ id: z.string().min(1) })),
});
export type ConnectorInstallProvidersResponse = z.infer<
  typeof connectorInstallProvidersResponseSchema
>;

/** Credential-free combined status; existing MCP server reads remain unchanged. */
export const environmentConnectorSummarySchema = z
  .strictObject({
    catalogueId: z.string().min(1),
    tools: z
      .discriminatedUnion("status", [
        z.strictObject({
          status: z.literal("connected"),
          serverId: z.string().min(1),
        }),
        z.strictObject({
          status: z.literal("disconnected"),
          serverId: z.string().min(1).nullable(),
        }),
      ])
      .nullable(),
    events: z
      .strictObject({
        status: connectorInstallStatusSchema,
        installs: z.array(connectorInstallSummarySchema),
      })
      .nullable(),
  })
  .refine((connector) => connector.tools !== null || connector.events !== null);
export type EnvironmentConnectorSummary = z.infer<
  typeof environmentConnectorSummarySchema
>;

export const environmentConnectorsResponseSchema = z.strictObject({
  connectors: z.array(environmentConnectorSummarySchema),
});
export type EnvironmentConnectorsResponse = z.infer<
  typeof environmentConnectorsResponseSchema
>;
