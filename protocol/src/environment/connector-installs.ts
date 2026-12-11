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
