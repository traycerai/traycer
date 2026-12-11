import { z } from "zod";

export const connectorBotAudienceSchema = z.enum(["bot_access", "environment"]);
export type ConnectorBotAudience = z.infer<typeof connectorBotAudienceSchema>;

const identifier = z.string().min(1).max(255);
const version = z.string().datetime({ offset: true }).nullable();

export const connectorBotAudienceQuerySchema = z.strictObject({
  taskId: identifier,
  botOwnerKey: identifier,
  botChatId: identifier,
  environmentId: identifier,
});
export type ConnectorBotAudienceQuery = z.infer<
  typeof connectorBotAudienceQuerySchema
>;

export const connectorBotAudienceResponseSchema = z.strictObject({
  audience: connectorBotAudienceSchema,
  updatedAt: version,
});
/** Strip additive fields when reading the unversioned session response. */
export const connectorBotAudienceResponseReaderSchema = z.object({
  audience: connectorBotAudienceSchema,
  updatedAt: version,
});
export type ConnectorBotAudienceResponse = z.infer<
  typeof connectorBotAudienceResponseSchema
>;

export const connectorBotAudienceWriteSchema =
  connectorBotAudienceQuerySchema.extend({
    audience: connectorBotAudienceSchema,
    updatedAt: version,
  });
export type ConnectorBotAudienceWrite = z.infer<
  typeof connectorBotAudienceWriteSchema
>;
